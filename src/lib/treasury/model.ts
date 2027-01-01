import type { History } from "./forecast";
import { termsSchema } from "./advance";
import { z } from "zod";

export const types = {
  rent: "Loyers",
  arrears: "Impayés",
  charge: "Charges",
  works: "Travaux",
  vat: "TVA",
  tax: "Taxe foncière",
  principal: "Capital",
  interest: "Intérêts",
  insurance: "Assurance",
  advance: "Avance",
  debt: "Dette",
  withdrawal: "Retrait / cession",
  distribution: "Distribution",
  refund: "Remboursement incertain",
  transfer: "Virement interne",
  exceptional: "Ponctuel",
  other: "Autre banque",
};
export type Kind = keyof typeof types;
const cents = z.number().int().min(0).max(1e13);
const id = z.string().max(128);
const day = z.string().date();
const scenario = z
  .object({
    vacancy: z.number().min(0).max(100),
    delay: z.number().int().min(0).max(365),
    shock: cents,
    excludeRefunds: z.boolean(),
  })
  .strict();
export const planSchema = z
  .object({
    months: z.number().int().min(1).max(6),
    convention: z.string().trim().max(120),
    ceiling: cents,
    terms: termsSchema.optional(),
    base: scenario,
    stress: scenario,
    accounts: z
      .array(
        z
          .object({
            id,
            netOfHolds: z.boolean().optional(),
            blocked: cents,
            fixed: cents,
            default: z.boolean(),
          })
          .strict(),
      )
      .max(300),
    events: z
      .array(
        z
          .object({
            id: id.min(1),
            kind: z.enum([
              "withdrawal",
              "distribution",
              "transfer",
              "refund",
              "advance",
              "debt",
              "exceptional",
              "tax",
              "vat",
              "charge",
              "works",
            ]),
            day,
            account: id.min(1),
            building: id,
            amount: z
              .number()
              .int()
              .min(-1e13)
              .max(1e13)
              .refine((n) => n !== 0),
            fees: cents,
            reserved: z.boolean(),
            match: id,
            covers: id.min(1).optional(),
            pair: id,
            proof: id,
            label: z.string().trim().min(1).max(100),
          })
          .strict(),
      )
      .max(500),
  })
  .strict()
  .refine(
    (p) =>
      p.accounts.filter((a) => a.default).length <= 1 &&
      new Set(p.accounts.map((a) => a.id)).size === p.accounts.length &&
      new Set(p.events.map((e) => e.id)).size === p.events.length &&
      new Set(p.events.filter((e) => e.match).map((e) => e.account + "|" + e.match)).size ===
        p.events.filter((e) => e.match).length &&
      new Set(p.events.filter((e) => e.covers).map((e) => e.covers)).size ===
        p.events.filter((e) => e.covers).length &&
      p.events.every(
        (e) =>
          (e.kind === "withdrawal" ? e.amount > e.fees && !!e.proof : !e.fees) &&
          (!(e.kind === "refund" || e.kind === "distribution") || e.amount > 0) &&
          (!e.reserved || e.amount < 0) &&
          (!e.covers || (e.amount < 0 && !e.pair && e.kind !== "transfer")),
      ),
  );
export type Plan = z.infer<typeof planSchema>;
export type Scenario = Plan["base"];
export const defaults: Plan = {
  months: 3,
  convention: "",
  ceiling: 0,
  accounts: [],
  events: [],
  base: { vacancy: 0, delay: 0, shock: 0, excludeRefunds: false },
  stress: { vacancy: 10, delay: 30, shock: 0, excludeRefunds: true },
};
export type Account = {
  id: string;
  bank: string;
  name: string;
  booked: number | null;
  reported?: number | null;
  historyComplete?: boolean;
  sync: string | null;
  imported: string | null;
  gap: number;
  warning: boolean;
};
export type Row = {
  id: string;
  day: string;
  kind: Kind;
  label: string;
  amount: number;
  account?: string;
  building?: string;
  open?: number;
  actual?: boolean;
  repayment?: string;
  booking?: string;
  paid?: string;
  external?: string;
  linked?: string;
  pair?: string;
  reserved?: boolean;
  covers?: string;
  fees?: number;
  proof?: string;
  gross?: number;
  mandatory?: boolean;
  conflict?: boolean;
  settled?: boolean;
};
export type Entity = {
  id: string;
  name: string;
  accounts: Account[];
  buildings: { id: string; name: string }[];
  rows: Row[];
  debt: number;
  advances: number;
  version: number;
  plan: Plan;
  edit: boolean;
  busy?: boolean;
  checkedAt?: string;
  history?: History;
  warnings: string[];
  scheduleIssues?: { loanId: string; label: string; lender: string; message: string }[];
};
export type Scope = { entity?: string; account?: string; bank?: string; building?: string };

export function shift(day: string, days: number) {
  const d = new Date(day);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function month(day: string, offset: number) {
  const d = new Date(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset + 1, 0));
  target.setUTCDate(Math.min(target.getUTCDate(), d.getUTCDate()));
  return target.toISOString().slice(0, 10);
}
export function windows(start: string, weekly: boolean) {
  const at = (i: number) => (weekly ? shift(start, i * 7) : month(start, i));
  return Array.from({ length: weekly ? 13 : 12 }, (_, i) => ({ start: at(i), end: at(i + 1) }));
}

// Only stable, individual outflows may be covered. Never link an aggregate (e.g. VAT).
export function canCover(r: Row, e: { amount: number; account: string; building: string }) {
  return (
    !r.actual &&
    ["principal", "interest", "insurance", "charge", "tax", "works"].includes(r.kind) &&
    e.amount < 0 &&
    r.amount === e.amount &&
    (!r.open || r.open === e.amount) &&
    (!r.account || r.account === e.account) &&
    (!r.building || !e.building || r.building === e.building)
  );
}
export function prepare(entity: Entity, today: string) {
  const { plan } = entity;
  const defaultId =
    plan.accounts.find((a) => a.default)?.id ??
    (entity.accounts.length === 1 ? entity.accounts[0].id : undefined);
  const rows: Row[] = entity.rows.map((r) => ({ ...r, account: r.account || defaultId }));
  // Index both identifiers within their own account, before applying any matches.
  const bank = new Map<string, Map<string, Row[]>>();
  const dues = new Map<string, Row[]>();
  for (const [i, row] of rows.entries()) {
    if (row.actual && row.account) {
      const refs = bank.get(row.account) ?? new Map<string, Row[]>();
      bank.set(row.account, refs);
      for (const id of new Set([row.id, row.external])) if (id) refs.set(id, [...(refs.get(id) ?? []), row]);
    } else if (!row.actual) {
      const original = entity.rows[i];
      dues.set(original.id, [...(dues.get(original.id) ?? []), original]);
    }
  }
  const claims = new Map<Row, number>();
  const pending = plan.events.map((e) => {
    const candidates = bank.get(e.account)?.get(e.match) ?? [];
    const sources = e.covers ? dues.get(e.covers) : undefined;
    const due = sources?.length === 1 && canCover(sources[0], e) ? sources[0] : undefined;
    const linked = due?.linked
      ? bank
          .get(e.account)
          ?.get(due.linked)
          ?.find((r) => r.id === due.linked)
      : undefined;
    const tx = candidates.length === 1 ? candidates[0] : undefined;
    for (const hit of candidates) claims.set(hit, (claims.get(hit) ?? 0) + 1);
    const inconsistent = !!(
      due?.linked &&
      (!linked || (e.match && tx !== linked) || linked.amount !== e.amount)
    );
    return { e, due, tx, ambiguous: candidates.length > 1 || inconsistent };
  });
  const replaced = new Set<Row>();
  for (const { e, due, tx, ambiguous } of pending) {
    const net = e.amount - e.fees;
    const bankConflict = !!tx && claims.get(tx)! > 1;
    const invalid = !!(
      ambiguous ||
      (e.covers && !due) ||
      (due && !due.open && !due.linked && !tx) ||
      (tx &&
        (bankConflict ||
          tx.amount !== net ||
          tx.day > today ||
          (tx.linked && !(due?.linked === tx.id && tx.linked === due.id)) ||
          (due?.linked && due.linked !== tx.id)))
    );
    const settled = !invalid && !!(tx || due?.linked);
    if (due) replaced.add(due);
    const meta = {
      kind: due?.kind ?? e.kind,
      building: due?.building || e.building || undefined,
      proof: e.proof,
      gross: e.amount,
      fees: e.fees,
      mandatory: due?.mandatory ?? ["tax", "vat", "charge", "debt"].includes(e.kind),
      pair: e.pair,
      account: e.account,
    };
    if (tx && settled && !tx.linked) Object.assign(tx, meta, { linked: e.id });
    rows.push({
      ...meta,
      id: e.id,
      label: e.label,
      amount: net,
      day: e.day,
      covers: e.covers,
      external: e.match || undefined,
      paid: due?.paid,
      open:
        settled ||
        e.kind === "withdrawal" ||
        (invalid && (!!e.covers || e.reserved || ambiguous || bankConflict))
          ? 0
          : net,
      reserved: e.reserved && !settled && !invalid,
      conflict: invalid,
      settled,
      linked: settled ? (tx?.id ?? due?.linked) : undefined,
    });
  }
  return rows
    .filter((_, i) => i >= entity.rows.length || !replaced.has(entity.rows[i]))
    .map((r) => ({ ...r, company: entity.id }));
}

type Flow = ReturnType<typeof prepare>[number];
function paired<
  T extends Pick<Flow, "pair" | "amount" | "kind" | "company" | "actual" | "open" | "reserved">,
>(rows: T[]) {
  const pairs = new Map<string, T[]>();
  for (const r of rows)
    if (r.kind === "transfer" && r.pair) {
      const key = String(!!r.actual) + ":" + r.pair;
      const list = pairs.get(key) ?? [];
      list.push(r);
      pairs.set(key, list);
    }
  const removed = new Set<T>();
  for (const list of pairs.values()) {
    const [a, b] = list;
    if (
      list.length === 2 &&
      a.company !== b.company &&
      a.amount === -b.amount &&
      (a.actual || ((a.open ?? 0) === -(b.open ?? 0) && !a.reserved && !b.reserved))
    ) {
      removed.add(a);
      removed.add(b);
    }
  }
  return removed;
}

// Count backwards from midnight Paris. A common anchor avoids drift on 29–31.
export function elapsed(today: string, weekly: boolean) {
  const count = weekly ? 13 : 12;
  const boundary = (n: number) => (weekly ? shift(today, 7 * n) : month(today, n));
  return Array.from({ length: count }, (_, i) => ({
    start: boundary(i - count),
    end: boundary(i - count + 1),
  }));
}

export function calculate(entities: Entity[], today: string, scope: Scope, stress: boolean, weekly: boolean) {
  const selected = entities.filter((e) => !scope.entity || e.id === scope.entity);
  const all = selected.flatMap((e) => prepare(e, today));
  const accounts = selected.flatMap((e) =>
    e.accounts
      .filter((a) => (!scope.account || a.id === scope.account) && (!scope.bank || a.bank === scope.bank))
      .map((a) => {
        const cfg = e.plan.accounts.find((x) => x.id === a.id);
        const local = all.filter((r) => r.company === e.id && r.account === a.id);
        const holds = local.filter((r) => r.reserved && r.open && r.open < 0);
        const reserved = holds.reduce((n, r) => n - r.open!, 0);
        const blocked = cfg?.blocked ?? 0;
        const netOfHolds = !!cfg?.netOfHolds;
        const reported = a.reported ?? a.booked;
        // Normalize the reported balance only on explicit instruction. The entire
        // difference must reconcile to the independently reconstructed ledger.
        const gap = a.gap + (netOfHolds ? reserved : 0);
        const conflict = local.some((r) => r.conflict && !r.actual);
        const complete = a.historyComplete ?? a.booked !== null;
        const reason =
          !complete || reported === null
            ? "Historique incomplet"
            : conflict
              ? "Rapprochement à vérifier"
              : gap
                ? "Écart inexpliqué"
                : "";
        const booked = reason || reported === null ? null : reported + (netOfHolds ? reserved : 0);
        return {
          ...a,
          company: e.id,
          reported,
          booked,
          reason,
          netOfHolds,
          blocked,
          reserved,
          holdCount: holds.length,
          gap,
          untracked: holds.filter((r) => !r.external && !r.covers).length,
          warning: a.warning || !!reason || holds.some((r) => !r.external && !r.covers),
          locked: blocked + reserved,
          fixed: cfg?.fixed ?? 0,
          available: booked === null ? null : booked - blocked - reserved,
        };
      }),
  );
  const filterAccount = !!(scope.account || scope.bank);
  const inScope = (r: Flow) =>
    (!filterAccount || accounts.some((a) => a.id === r.account && a.company === r.company)) &&
    (!scope.building || r.building === scope.building);
  const group = !scope.entity && !filterAccount && !scope.building;
  const excluded = group ? paired(all) : new Set<Flow>();
  const visible = all.filter(inScope);
  const entries = visible.filter((r) => !excluded.has(r));
  const orphaned = all.filter(
    (r) =>
      r.reserved && !selected.some((e) => e.id === r.company && e.accounts.some((a) => a.id === r.account)),
  ).length;
  const unknown =
    !!scope.building ||
    !accounts.length ||
    accounts.some((a) => a.available === null) ||
    (!filterAccount && (orphaned > 0 || selected.some((e) => !e.accounts.length)));
  const initial = unknown ? null : accounts.reduce((s, a) => s + (a.available ?? 0), 0);
  const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
  const config = new Map(selected.map((e) => [e.id, e.plan]));
  const future = entries
    .filter((r) => !r.actual && r.open && !r.reserved)
    .map((r) => {
      const settings = config.get(r.company)!;
      const sc = stress ? settings.stress : settings.base;
      const rent = r.kind === "rent" || r.kind === "arrears";
      const expected = shift(r.day, rent ? sc.delay : 0);
      const day = expected < today ? today : expected;
      const amount =
        (r.kind === "refund" || r.kind === "arrears") && sc.excludeRefunds
          ? 0
          : r.kind === "rent" && !r.linked
            ? Math.round((r.open! * (100 - sc.vacancy)) / 100)
            : r.open!;
      return { ...r, day, amount };
    })
    .filter((r) => r.amount);
  for (const e of selected) {
    const shock = (stress ? e.plan.stress : e.plan.base).shock;
    const account =
      e.plan.accounts.find((a) => a.default)?.id ?? (e.accounts.length === 1 ? e.accounts[0].id : undefined);
    const row = {
      id: "shock",
      account,
      company: e.id,
      label: "Imprévu",
      day: today,
      amount: -shock,
      kind: "exceptional" as const,
    };
    if (shock && inScope(row)) future.push(row);
  }
  future.sort((a, b) => a.day.localeCompare(b.day));
  const mandatory = future.filter((r) => r.mandatory && r.amount < 0);
  const reserve = (date: string) => {
    if (scope.building) return 0;
    const ends = new Map(selected.map((e) => [e.id, month(date, e.plan.months)]));
    return (
      accounts.reduce((s, a) => s + a.fixed * config.get(a.company)!.months, 0) -
      sum(mandatory.filter((r) => r.day >= date && r.day < ends.get(r.company)!))
    );
  };
  const periods = windows(today, weekly);
  let balance = initial;
  // Le solde de fin de semaine peut masquer un découvert entre deux flux.
  type Point = { day: string; balance: number };
  const cash: { low: Point | null; firstNegative: Point | null } = {
    low: null,
    firstNegative: null,
  };
  const alerts: { day: string; gap: number; cause: string }[] = [];
  let below = false;
  let minimumSurplus = initial === null ? null : initial - reserve(today);
  const threshold = (day: string, amount: number | null, cause: string, effective = day) => {
    if (amount === null) return;
    const gap = reserve(effective) - amount;
    minimumSurplus = Math.min(minimumSurplus ?? -gap, -gap);
    if (gap > 0 && !below) alerts.push({ day, gap, cause });
    below = gap > 0;
  };
  threshold(today, initial, "Solde disponible initial");
  const projection = periods.map((p) => {
    const flows = future.filter((r) => r.day >= p.start && r.day < p.end);
    const income = sum(flows.filter((r) => r.amount > 0));
    const expense = -sum(flows.filter((r) => r.amount < 0));
    const startBalance = balance;
    for (let day = p.start; day < p.end; day = shift(day, 1)) {
      const daily = flows.filter((r) => r.day === day);
      if (balance !== null) {
        balance += sum(daily);
        if (!cash.low || balance < cash.low.balance) cash.low = { day, balance };
        if (balance < 0 && !cash.firstNegative) cash.firstNegative = { day, balance };
      }
      const cause = daily.filter((r) => r.amount < 0).sort((a, b) => a.amount - b.amount)[0]?.label;
      threshold(cause ? day : shift(day, 1), balance, cause ?? "Évolution de la réserve", shift(day, 1));
    }
    return { ...p, startBalance, income, expense, balance, reserve: reserve(p.end) };
  });
  const deadlines = entries
    .filter((r) => !r.actual && r.open && !r.conflict && r.day < periods.at(-1)!.end)
    .map((r) => ({
      ...r,
      remaining: r.open!,
      status:
        r.day < today
          ? "En retard"
          : r.day === today
            ? "Aujourd’hui"
            : r.day <= shift(today, 7)
              ? "Sous 7 jours"
              : "À venir",
    }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const active = selected.filter((e) => !filterAccount || accounts.some((a) => a.company === e.id));
  const comparison = [...elapsed(today, weekly), { start: shift(today, -1), end: today }].map(
    ({ start, end }) => {
      const refs = active.map((e) => ({ e, s: e.history?.[start + "/" + end] }));
      const ref = refs[0]?.s?.reference;
      const complete =
        !!ref &&
        refs.every(({ e, s }) => {
          if (!s || s.reference !== ref) return false;
          const ids = accounts.filter((a) => a.company === e.id).map((a) => a.id);
          return (
            ids.length > 0 &&
            ids.every((id) => s.accounts.includes(id) && !s.unreliable.includes(id)) &&
            (filterAccount ? !s.unassigned : ids.length === s.accounts.length)
          );
        });
      const from = complete && ref && ref >= start ? shift(ref, 1) : start;
      const actualRows = entries.filter((r) => r.actual && r.day >= from && r.day < end);
      const actual = sum(actualRows);
      const snapshot = complete
        ? refs.flatMap(({ e, s }) =>
            s![stress ? "stress" : "base"].map((r) => ({
              ...r,
              company: e.id,
              kind: r.pair ? ("transfer" as const) : ("other" as const),
              open: r.amount,
            })),
          )
        : [];
      const eliminated = group ? paired(snapshot) : new Set();
      const archived = snapshot.filter(
        (r) =>
          !eliminated.has(r) &&
          r.day >= from &&
          r.day < end &&
          (!filterAccount || accounts.some((a) => a.company === r.company && a.id === r.account)) &&
          (!scope.building || r.building === scope.building),
      );
      const planned = complete ? sum(archived) : null;
      const provisional =
        accounts.some((a) => a.warning) || !accounts.length || active.some((e) => !e.accounts.length);
      const gap = planned === null || initial === null ? null : actual - planned;
      const receipts = sum(actualRows.filter((r) => r.amount > 0));
      const plannedReceipts = complete ? sum(archived.filter((r) => r.amount > 0)) : null;
      return {
        start: from,
        end,
        reference: complete ? ref : null,
        provisional,
        planned,
        actual,
        gap,
        receipts,
        paid: receipts - actual,
        plannedReceipts,
        plannedPaid: plannedReceipts === null || planned === null ? null : plannedReceipts - planned,
      };
    },
  );
  return {
    accounts,
    orphaned,
    initial,
    cash,
    minimumSurplus,
    reserve: reserve(today),
    projection,
    alerts,
    comparison: comparison.slice(0, -1),
    yesterday: comparison.at(-1)!,
    deadlines,
    future,
    details: visible.map((r) => ({ ...r, eliminated: excluded.has(r) })),
    unassigned: all.filter((r) => !r.account && r.open).length,
  };
}
