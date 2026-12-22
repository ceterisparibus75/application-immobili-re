import type { Prisma } from "@/generated/prisma/client";
import { startOfAccountingDay, startOfNextAccountingDay } from "./accounting-dates";
import { toParisDayKey } from "./paris-date";

export type Duplicate = { id: string; message: string; token: string };
export class DuplicateCharge extends Error {
  constructor(readonly duplicate: Duplicate) { super(duplicate.message); }
}

// Verrou partagé par la saisie, les imports et la validation fournisseur.
// Relire les candidats après l'attente, dans la même transaction.
export async function checkChargeDuplicate(tx: Prisma.TransactionClient, input: {
  societyId: string; buildings: string[]; date: Date; amount: number;
  supplier?: string; reference?: string; alternatives?: number[];
}, confirmed?: string) {
  const { societyId, buildings, date, amount, reference, supplier } = input;
  const day = toParisDayKey(date);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"charges:" + societyId + ":" + day}))`;
  const rows = await tx.charge.findMany({
    where: { societyId,
      date: { gte: startOfAccountingDay(date), lt: startOfNextAccountingDay(date) } },
    select: { id: true, buildingId: true, description: true, amount: true, invoiceUrl: true, extraInvoiceUrls: true, supplierName: true, isPaid: true, updatedAt: true },
    orderBy: { id: "asc" },
  });
  const cents = (n: number) => Math.round(n * 100);
  const amounts = new Set([amount,...(input.alternatives??[])].map(cents));
  const totals = new Map<string, number>();
  const gedLinks = (r: typeof rows[number]) => [r.invoiceUrl, ...(r.extraInvoiceUrls ?? [])]
    .filter((u): u is string => !!u?.startsWith("/documents?documentId="));
  for (const row of rows) {
    for (const url of gedLinks(row)) {
      totals.set(url, (totals.get(url) ?? 0) + cents(row.amount));
    }
  }
  const matches = rows.filter(r => buildings.includes(r.buildingId) && (amounts.has(cents(r.amount)) ||
    gedLinks(r).some(url => amounts.has(totals.get(url) ?? -1)) ||
    (reference && supplier === r.supplierName && (r.description.startsWith(reference + " · ") ||
      r.description === `Facture ${supplier} n°${reference}`))));
  const first = matches[0];
  if (!first) return;
  const token = JSON.stringify([societyId, buildings, day, cents(amount), [...amounts], matches.map(m => [m.id, m.updatedAt])]);
  if (confirmed === token) return;
  const details = matches.slice(0, 3).map(r =>
    `${r.description} (${r.amount.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })}, ${r.isPaid ? "réglée" : "non réglée"})`).join(" · ");
  throw new DuplicateCharge({ id: first.id, token,
    message: `Doublon possible · ${day.split("-").reverse().join("/")} · ${details}${matches.length > 3 ? " et " + (matches.length - 3) + " autre(s)" : ""}. Vérifiez la pièce existante avant de poursuivre.` });
}
