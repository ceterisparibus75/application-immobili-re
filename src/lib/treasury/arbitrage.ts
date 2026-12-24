import type { Policy } from "./index-policy";
import {
  savedTermsSchema,
  type Fixing,
  advanceReport,
  linksSchema,
  termsSchema,
  sameTerms,
  type Terms,
} from "./advance";
import type { Row } from "./model";
import { randomUUID } from "node:crypto";
import type { Prisma, TreasuryArbitrage } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { toParisDayKey } from "@/lib/paris-date";
import { ForbiddenError } from "@/lib/permissions";
import { authorize } from "./access";
import { pending } from "./legs";
import { treasurySource } from "./source";
import { optionsFor, watchCompany, type Watch } from "./watch";

type DB = Prisma.TransactionClient;
const active = { isActive: true, isDemo: false };
const both = { source: active, target: active };
export async function managed(userId: string, ids: string[]) {
  const memberships = await prisma.userSociety.findMany({
    where: {
      userId,
      societyId: { in: ids },
      role: "GESTIONNAIRE",
      user: { isActive: true },
      society: active,
    },
    select: { societyId: true },
  });
  return memberships.map((m) => m.societyId);
}
async function audit(db: DB, a: TreasuryArbitrage, state: string, userId?: string) {
  await db.auditLog.createMany({
    data: [a.sourceId, a.targetId].map((societyId) => ({
      societyId,
      userId,
      entity: "TreasuryArbitrage",
      entityId: a.id,
      action: "UPDATE" as const,
      details: { state },
    })),
  });
}

export async function propose(reports: Map<string, Watch>, now: Date) {
  const all = [...reports.values()];
  const memberships = await prisma.userSociety.findMany({
    where: {
      societyId: { in: [...reports.keys()] },
      role: "GESTIONNAIRE",
      user: { isActive: true },
      society: active,
    },
    select: { societyId: true, userId: true },
  });
  const managers = new Map<string, Set<string>>();
  for (const m of memberships) {
    try {
      await authorize(m.userId, m.societyId);
    } catch (err) {
      if (err instanceof ForbiddenError) continue;
      throw err;
    }
    const set = managers.get(m.societyId) ?? new Set<string>();
    set.add(m.userId);
    managers.set(m.societyId, set);
  }
  const choices = all.flatMap((t) => {
    const scenario = t.base.first ? "base" : "stress";
    return optionsFor(t, all, scenario)
      .filter((o) => [...(managers.get(o.targetId) ?? [])].some((u) => managers.get(o.sourceId)?.has(u)))
      .map((o) => ({ ...o, scenario, due: t[scenario].first!.day }));
  });
  const old = await prisma.treasuryArbitrage.findMany({
    where: {
      ...both,
      OR: [
        { state: "PROPOSED" },
        { state: { in: ["REFUSED", "CANCELLED"] }, decidedAt: { gte: new Date(+now - 7 * 86400000) } },
      ],
    },
  });
  for (const a of old) {
    if (!reports.has(a.sourceId) || !reports.has(a.targetId)) continue;

    const i = choices.findIndex(
      (o) =>
        o.sourceId === a.sourceId &&
        o.targetId === a.targetId &&
        o.convention === a.convention &&
        o.amount === Number(a.amount) &&
        o.scenario === a.scenario,
    );
    if (i >= 0) {
      const [option] = choices.splice(i, 1);
      if (a.state === "PROPOSED" && a.due !== option.due)
        await prisma.treasuryArbitrage.updateMany({
          where: { id: a.id, state: "PROPOSED" },
          data: { due: option.due },
        });
    } else if (a.state === "PROPOSED") {
      await prisma.treasuryArbitrage.updateMany({
        where: { id: a.id, state: "PROPOSED" },
        data: { state: "EXPIRED" },
      });
    }
  }
  if (choices.length)
    await prisma.treasuryArbitrage.createMany({
      skipDuplicates: true,
      data: choices.map((o) => ({
        id: "MG" + randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase(),
        createdAt: now,
        sourceId: o.sourceId,
        targetId: o.targetId,
        amount: BigInt(o.amount),
        scenario: o.scenario,
        due: o.due,
        convention: o.convention,
      })),
    });
}

async function check(db: DB, a: TreasuryArbitrage, now: Date, cancel = false, userId?: string) {
  const sides = await Promise.all([a.sourceId, a.targetId].map((id) => treasurySource(id, now, false, db)));
  const [d, c] = sides.map((e) => e.rows.find((r) => !r.actual && r.pair === a.id));
  const conflict =
    !d ||
    !c ||
    d.conflict ||
    c.conflict ||
    !sides[0].accounts.some((x) => x.id === a.sourceAccount) ||
    !sides[1].accounts.some((x) => x.id === a.targetAccount);
  const debit = d?.linked ?? a.debit,
    credit = c?.linked ?? a.credit;
  const state = conflict
    ? "REVIEW"
    : debit && credit
      ? "DONE"
      : debit || credit
        ? "PARTIAL"
        : cancel
          ? "CANCELLED"
          : "APPROVED";
  if (cancel && state !== "CANCELLED") throw Error("bank");
  const result = await db.treasuryArbitrage.updateMany({
    where: { id: a.id, state: a.state, checkedAt: a.checkedAt },
    data: {
      state,
      debit,
      credit,
      checkedAt: now,
      completedAt: state === "DONE" ? now : null,
    },
  });
  if (!result.count) throw Error("changed");
  if (state !== a.state) await audit(db, a, state, userId);
  return state;
}
export async function reconcile(now: Date) {
  const open = await prisma.treasuryArbitrage.findMany({ where: { ...both, state: { in: pending } } });
  let failed = 0;
  for (const a of open) {
    try {
      await prisma.$transaction((tx) => check(tx, a, now), {
        isolationLevel: "Serializable",
        timeout: 20000,
      });
    } catch {
      failed++;
    }
  }
  return failed;
}

export type Decision = {
  id: string;
  action:
    "APPROVE" | "REFUSE" | "CANCEL" | "CHECK" | "LINK" | "TERMS" | "REPAY" | "FIXING" | "NOTICE" | "AUTOMATE";
  policy?: Policy;
  fixing?: Fixing;
  notice?: string;
  repayment?: { debit: string; credit: string };
  terms?: Terms;
  leg?: "credit" | "debit";
  transactionId?: string;
  sourceAccount?: string;
  targetAccount?: string;
};
export async function decide(userId: string, input: Decision, now = new Date()) {
  const a = await prisma.treasuryArbitrage.findFirstOrThrow({ where: { id: input.id, ...both } });
  const ids = [a.sourceId, a.targetId];
  if ((await managed(userId, ids)).length !== 2) throw Error("access");
  for (const id of ids) await authorize(userId, id);
  return prisma.$transaction(
    async (db) => {
      const current = await db.treasuryArbitrage.findFirstOrThrow({ where: { id: a.id, ...both } });
      if (input.action === "AUTOMATE" || input.action === "FIXING" || input.action === "NOTICE") {
        if (current.state !== "DONE") throw Error("advance");
        const saved = savedTermsSchema.parse(current.terms);
        if (input.action === "AUTOMATE") {
          if (!saved.variable || saved.variable.policy || !input.policy) throw Error("policy");
          saved.variable.policy = input.policy;
        } else if (input.action === "FIXING") {
          if (!saved.variable || !input.fixing) throw Error("index");
          saved.variable.fixings.push(input.fixing);
          saved.variable.fixings.sort((a, b) => a.from.localeCompare(b.from));
        } else {
          if (
            saved.late?.trigger !== "notice" ||
            saved.notice ||
            !input.notice ||
            input.notice > toParisDayKey(now)
          )
            throw Error("notice");
          const borrower = await treasurySource(current.targetId, now, false, db);
          const funding = borrower.rows.find((r) => r.id === current.credit && r.linked === current.id);
          if (!funding || input.notice < funding.day) throw Error("date");
          saved.notice = input.notice;
        }
        await db.treasuryArbitrage.update({
          where: { id: current.id },
          data: { terms: savedTermsSchema.parse(saved) },
        });
        await audit(db, current, input.action, userId);
        return "DONE";
      }
      if (input.action === "REPAY") {
        if (current.state !== "DONE" || !current.terms || !input.repayment) throw Error("advance");
        const terms = savedTermsSchema.parse(current.terms);
        const { debit, credit } = input.repayment;
        const read = async () =>
          Promise.all(ids.map(async (id) => (await treasurySource(id, now, false, db)).rows));
        const [lender, borrower] = await read();
        const today = toParisDayKey(now);
        const before = advanceReport(current, terms, lender, borrower, today);
        const d = borrower.find((r) => r.actual && r.id === debit),
          c = lender.find((r) => r.actual && r.id === credit);
        if (
          !d ||
          !c ||
          d.conflict ||
          c.conflict ||
          before.settled ||
          !before.balance ||
          (d.linked && d.linked !== a.id) ||
          (c.linked && c.linked !== a.id) ||
          (d.repayment && c.repayment)
        )
          throw Error("pair");
        const code = d.repayment ?? c.repayment ?? before.next;
        const links = linksSchema.parse(current.repaymentLinks ?? []);
        if (links.some((l) => l.code === code || l.debit === debit || l.credit === credit))
          throw Error("used");
        await db.treasuryArbitrage.update({
          where: { id: current.id },
          data: { repaymentLinks: [...links, { debit, credit, code }] },
        });
        const [left, right] = await read();
        const after = advanceReport(current, terms, left, right, today);
        if (!after.balance?.history.some((p) => p.code === code) || after.balance.excess)
          throw Error("mismatch");
        await audit(db, current, "REPAYMENT_LINKED", userId);
        return "DONE";
      }
      if (input.action === "TERMS") {
        if (current.state !== "DONE" || current.terms) throw Error("terms");
        await db.treasuryArbitrage.update({
          where: { id: current.id },
          data: { terms: termsSchema.parse(input.terms) },
        });
        await audit(db, current, "TERMS_CONFIRMED", userId);
        return "DONE";
      }
      if (pending.includes(current.state) && input.action === "LINK") {
        const { leg, transactionId } = input;
        if (!leg || !transactionId || current[leg]) throw Error("link");
        const linked = await db.treasuryArbitrage.update({
          where: { id: current.id },
          data: { [leg]: transactionId },
        });
        const state = await check(db, linked, now, false, userId);
        if (state === "REVIEW") throw Error("conflict");
        await audit(db, current, leg === "debit" ? "LINK_DEBIT" : "LINK_CREDIT", userId);
        return state;
      }
      if (pending.includes(current.state) && (input.action === "CANCEL" || input.action === "CHECK"))
        return check(db, current, now, input.action === "CANCEL", userId);
      if (current.state !== "PROPOSED" || !["APPROVE", "REFUSE"].includes(input.action)) throw Error("state");
      const state = input.action === "APPROVE" ? "APPROVED" : "REFUSED";
      let terms: Terms | undefined;
      if (state === "APPROVED") {
        const today = toParisDayKey(now);
        const entities = await Promise.all(ids.map((id) => treasurySource(id, now, false, db)));
        const [left, right] = entities.map((e) => e.plan.terms);
        if ((left || right) && !sameTerms(left, right)) throw Error("terms");
        terms = left;
        const [from, to] = entities.map((e) => watchCompany(e, today));
        const scenario = current.scenario === "base" ? "base" : "stress";
        const choice = optionsFor(to, [from], scenario)[0];
        if (
          !choice ||
          choice.amount !== Number(current.amount) ||
          choice.convention !== current.convention ||
          to[scenario].first?.day !== current.due ||
          current.due !== a.due ||
          (scenario === "stress" && to.base.first)
        )
          throw Error("stale");
        for (const report of [from.base, from.stress]) {
          const account = report.accounts.find((x) => x.id === input.sourceAccount);
          if ((account?.margin ?? 0) < choice.amount) throw Error("margin");
        }
        if (!to.base.accounts.some((x) => x.id === input.targetAccount)) throw Error("account");
        if (
          await db.treasuryArbitrage.count({
            where: { state: { in: pending }, OR: [{ sourceId: { in: ids } }, { targetId: { in: ids } }] },
          })
        )
          throw Error("busy");
        await db.treasuryArbitrage.updateMany({
          where: {
            state: "PROPOSED",
            id: { not: a.id },
            OR: [{ sourceId: { in: ids } }, { targetId: { in: ids } }],
          },
          data: { state: "EXPIRED" },
        });
      }
      await db.treasuryArbitrage.update({
        where: { id: a.id },
        data: {
          state,
          decidedBy: userId,
          decidedAt: now,
          ...(state === "APPROVED" && {
            terms,
            sourceAccount: input.sourceAccount,
            targetAccount: input.targetAccount,
          }),
        },
      });
      await audit(db, a, state, userId);
      return state;
    },
    { isolationLevel: "Serializable", timeout: 20000 },
  );
}

export async function listDeals(userId: string, ids: string[], evidence: Map<string, Row[]>, today: string) {
  const permitted = await managed(userId, ids);
  const rows = await prisma.treasuryArbitrage.findMany({
    where: { ...both, sourceId: { in: ids }, targetId: { in: ids }, state: { not: "EXPIRED" } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(
    ({
      id,
      sourceId,
      targetId,
      scenario,
      due,
      convention,
      amount,
      state,
      sourceAccount,
      targetAccount,
      debit,
      credit,
      decidedAt,
      checkedAt,
      completedAt,
      terms,
    }) => ({
      ...(state === "DONE" && {
        advance: advanceReport(
          { id, amount, credit, debit, sourceAccount, targetAccount },
          savedTermsSchema.safeParse(terms).data,
          evidence.get(sourceId) ?? [],
          evidence.get(targetId) ?? [],
          today,
        ),
      }),
      id,
      sourceId,
      targetId,
      scenario,
      due,
      convention,
      amount: Number(amount),
      state,
      sourceAccount,
      targetAccount,
      debit,
      credit,
      decidedAt: decidedAt?.toISOString(),
      checkedAt: checkedAt?.toISOString(),
      completedAt: completedAt?.toISOString(),
      manage: permitted.includes(sourceId) && permitted.includes(targetId),
    }),
  );
}
