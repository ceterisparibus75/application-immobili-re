import type { TreasuryArbitrage } from "@/generated/prisma/client";
import { toParisDayKey } from "@/lib/paris-date";
import type { Row } from "./model";

export const pending = ["APPROVED", "PARTIAL", "REVIEW"];
export type Evidence = {
  id: string;
  bankAccountId: string;
  reference: string | null;
  externalId: string | null;
  label: string;
  isReconciled: boolean;
  importBatch: string | null;
};

export function attachLeg(
  a: TreasuryArbitrage,
  out: boolean,
  rows: Row[],
  evidence: Evidence[],
  claimed: Set<string>,
) {
  const account = out ? a.sourceAccount : a.targetAccount;
  const amount = Number(a.amount) * (out ? -1 : 1);
  const known = out ? a.debit : a.credit;
  const hits = evidence.filter(
    (t) =>
      t.id === known ||
      [t.reference, t.externalId, t.label].some((v) =>
        v
          ?.toUpperCase()
          .split(/[^A-Z0-9]+/)
          .includes(a.id),
      ),
  );
  const hit = hits.length === 1 ? hits[0] : undefined;
  const tx = hit && rows.find((r) => r.actual && r.id === hit.id);
  const otherCode =
    hit &&
    [hit.reference, hit.externalId, hit.label].some((v) =>
      v
        ?.toUpperCase()
        .split(/[^A-Z0-9]+/)
        .some((code) => /^MG[A-F0-9]{20}$/.test(code) && code !== a.id),
    );
  const valid =
    !otherCode &&
    tx &&
    hit &&
    hit.importBatch &&
    (!hit.isReconciled || (a.state === "DONE" && hit.id === known)) &&
    !tx.linked &&
    !claimed.has(tx.id) &&
    tx.account === account &&
    tx.amount === amount &&
    a.decidedAt &&
    tx.day >= toParisDayKey(a.decidedAt) &&
    (!known || known === tx.id);
  const conflict = !valid && (!!known || hits.length > 0);
  if (valid) Object.assign(tx, { kind: "transfer", pair: a.id, linked: a.id });
  rows.push({
    id: a.id + (out ? "-D" : "-C"),
    label: "Arbitrage " + a.id,
    day: a.due,
    account: account ?? undefined,
    amount,
    kind: "transfer",
    pair: a.id,
    settled: !!valid,
    linked: valid ? tx.id : undefined,
    conflict,
    open: valid || conflict ? 0 : amount,
  });
}
