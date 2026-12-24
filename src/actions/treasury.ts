"use server";

import { policySchema } from "@/lib/treasury/index-policy";
import { fixingSchema, termsSchema } from "@/lib/treasury/advance";
import { prisma } from "@/lib/prisma";
import { getFullSession } from "@/lib/auth-session";
import { ForbiddenError, requireSocietyAccess } from "@/lib/permissions";
import { treasurySource } from "@/lib/treasury/source";
import { planSchema, type Entity } from "@/lib/treasury/model";
import { toParisDayKey } from "@/lib/paris-date";
import { z } from "zod";

import { authorize } from "@/lib/treasury/access";
import { decide, listDeals, type Decision } from "@/lib/treasury/arbitrage";

async function writer(userId: string, societyId: string) {
  await requireSocietyAccess(userId, societyId, {
    minRole: "COMPTABLE",
    module: "banque",
    permission: "write",
  });
  await requireSocietyAccess(userId, societyId, {
    minRole: "COMPTABLE",
    module: "comptabilite",
    permission: "write",
  });
}

export async function treasuryDashboard(activeId: string) {
  const userId = (await getFullSession())?.user?.id;
  if (!userId || typeof activeId !== "string" || !activeId) return null;
  try {
    await authorize(userId, activeId);
    const active = await prisma.society.findFirst({
      where: { id: activeId, isActive: true },
      select: { isDemo: true },
    });
    if (!active) return null;
    const societies = await prisma.society.findMany({
      where: {
        isActive: true,
        isDemo: active.isDemo,
        OR: [{ ownerId: userId }, { proprietaire: { userId } }, { userSocieties: { some: { userId } } }],
      },
      orderBy: { name: "asc" },
      select: {
        id: true,
        userSocieties: {
          where: { role: "GESTIONNAIRE", user: { isActive: true } },
          select: { id: true },
          take: 1,
        },
      },
    });
    const entities: Entity[] = [];
    const now = new Date();
    for (const { id, userSocieties } of societies) {
      try {
        await authorize(userId, id);
      } catch (error) {
        if (error instanceof ForbiddenError) continue;
        throw error;
      }
      let edit = true;
      try {
        await writer(userId, id);
      } catch (error) {
        if (!(error instanceof ForbiddenError)) throw error;
        edit = false;
      }
      const entity = await treasurySource(id, now, edit);
      if (!active.isDemo && !userSocieties.length)
        entity.warnings.push(
          "Aucun membre actif au rôle Gestionnaire. Aucune alerte de réserve par courriel.",
        );
      if (active.isDemo) entity.warnings.push("Démonstration exclue du suivi automatique.");
      const last = await prisma.auditLog.findFirst({
        where: { societyId: id, entity: "TreasuryWatch", entityId: id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      entities.push({ ...entity, checkedAt: last?.createdAt.toISOString() });
    }
    if (!entities.some((e) => e.id === activeId)) return null;
    return {
      entities,
      today: toParisDayKey(now),
      deals: await listDeals(
        userId,
        entities.map((e) => e.id),
        new Map(entities.map((e) => [e.id, e.rows])),
        toParisDayKey(now),
      ),
    };
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw new Error("Trésorerie indisponible. Aucun total partiel n’a été publié.");
  }
}

export async function saveTreasuryPlan(societyId: string, version: number, settings: unknown) {
  const invalid = {
    error: "Vérifiez les droits, montants, comptes, références GED et identifiants de règlement.",
  };
  const parsed = planSchema.safeParse(settings);
  const userId = (await getFullSession())?.user?.id;
  if (
    !userId ||
    !parsed.success ||
    typeof societyId !== "string" ||
    !societyId ||
    !z.number().int().nonnegative().safeParse(version).success
  )
    return invalid;
  try {
    await authorize(userId, societyId);
    await writer(userId, societyId);
    const plan = parsed.data;
    const source = await treasurySource(societyId, new Date(), true);
    const proofs = [...new Set(plan.events.map((e) => e.proof).filter(Boolean))];
    if (
      proofs.length &&
      (await prisma.document.count({ where: { id: { in: proofs }, societyId, deletedAt: null } })) !==
        proofs.length
    )
      return invalid;
    if (plan.accounts.some((a) => !source.accounts.some((x) => x.id === a.id))) return invalid;
    const used = new Set<string>();
    for (const row of plan.events) {
      if (
        !source.accounts.some((a) => a.id === row.account) ||
        (row.building && !source.buildings.some((b) => b.id === row.building))
      )
        return invalid;
      if (/^(MG[A-F0-9]{20}|MR[A-F0-9]{20}P[0-9]+)$/i.test(row.pair)) return invalid;
      if (!row.match) continue;
      const matches = source.rows.filter(
        (r) => r.actual && r.account === row.account && (r.id === row.match || r.external === row.match),
      );
      if (matches.length > 1) return invalid;
      const tx = matches[0];
      if (tx && (used.has(tx.id) || tx.linked || tx.amount !== row.amount - row.fees)) return invalid;
      if (tx) used.add(tx.id);
    }
    const saved = await prisma.$transaction(async (tx) => {
      const result =
        version === 0
          ? await tx.treasuryPlan.createMany({ data: [{ societyId, settings: plan }], skipDuplicates: true })
          : await tx.treasuryPlan.updateMany({
              where: { societyId, version },
              data: { settings: plan, version: { increment: 1 } },
            });
      if (result.count)
        await tx.auditLog.create({
          data: {
            societyId,
            userId,
            entity: "TreasuryPlan",
            entityId: societyId,
            action: version ? "UPDATE" : "CREATE",
            details: { version: version + 1, events: plan.events.length },
          },
        });
      return result.count;
    });
    return { error: saved ? "" : "Prévisions modifiées ailleurs. Rechargez la page." };
  } catch {
    return invalid;
  }
}

export async function decideTreasuryArbitrage(input: Decision) {
  const error =
    "Décision impossible. Vérifiez les deux habilitations, les conditions communes, les comptes, la réserve et le rapprochement puis actualisez.";
  const userId = (await getFullSession())?.user?.id;
  const parsed = z
    .object({
      id: z.string().min(1),
      action: z.enum([
        "APPROVE",
        "REFUSE",
        "CHECK",
        "CANCEL",
        "LINK",
        "TERMS",
        "REPAY",
        "FIXING",
        "NOTICE",
        "AUTOMATE",
      ]),
      policy: policySchema.optional(),
      fixing: fixingSchema.optional(),
      notice: z.string().date().optional(),
      repayment: z
        .object({ debit: z.string().trim().min(1).max(128), credit: z.string().trim().min(1).max(128) })
        .strict()
        .optional(),
      terms: termsSchema.optional(),
      leg: z.enum(["debit", "credit"]).optional(),
      transactionId: z.string().min(1).max(128).optional(),
      sourceAccount: z.string().optional(),
      targetAccount: z.string().optional(),
    })
    .strict()
    .safeParse(input);
  if (!parsed.success || !userId) return { error };
  try {
    const state = await decide(userId, parsed.data);
    return { error: "", state };
  } catch {
    return { error };
  }
}
