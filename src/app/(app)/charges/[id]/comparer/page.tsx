import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { startOfAccountingDay, startOfNextAccountingDay } from "@/lib/accounting-dates";
import { evidence, mergeFields, reviewMerge, sameExpense } from "@/lib/charge-merge";
import { chargeEvidenceHref } from "@/lib/charge-evidence";
import { recoverableRateFor, roundMoney } from "@/actions/charge-shared";
import { formatDateFr } from "@/lib/paris-date";
import { formatCurrency } from "@/lib/utils";
import { MergeForm } from "./merge-form";

export default async function CompareCharges({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ avec?: string }>;
}) {
  const { id } = await params;
  const { avec } = await searchParams;
  const societyId = await requirePageSocietyAccess((await headers()).get("x-society-id"));
  if (!societyId || !await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" })) return notFound();
  const base = await prisma.charge.findFirst({ where: { id, societyId }, select: mergeFields });
  const back = <Link className="text-sm text-primary underline" href="/charges">← Retour aux charges</Link>;
  if (!base) return <div>{back}<p>Cette ligne a été fusionnée ou supprimée.</p></div>;
  const candidates = (await prisma.charge.findMany({
    where: { societyId, buildingId: base.buildingId, amount: base.amount, id: { not: id },
      date: { gte: startOfAccountingDay(base.date), lt: startOfNextAccountingDay(base.date) } },
    orderBy: { id: "asc" }, select: mergeFields,
  })).filter(c => sameExpense(base, c));
  const other = avec ? candidates.find(c => c.id === avec) : candidates[0];
  const plan = other && await reviewMerge(prisma, societyId, [id, other.id]);
  if (!plan) return <div>{back}<p>Cette paire ne correspond plus. Actualisez la liste des charges.</p></div>;
  const cards = plan.rows.map(row => {
    const bill = row.supplierInvoice;
    return {
      invalid: row.category.buildingId !== row.buildingId || row.periodStart > row.periodEnd,
      id: row.id, description: row.description, supplier: row.supplierName, category: row.category.name,
      recoverable: formatCurrency(roundMoney(row.amount * recoverableRateFor(row.category.nature, row.category.recoverableRate))),
      period: formatDateFr(row.periodStart) + " – " + formatDateFr(row.periodEnd),
      paid: row.isPaid, invoiceId: bill?.id, reference: bill?.invoiceNumber,
      payment: [bill?.paymentReference, bill?.paymentExecutedAt && formatDateFr(bill.paymentExecutedAt),
        bill?.bankJournalEntryId && "Écriture bancaire liée"].filter(Boolean).join(" · "),
      files: evidence(row).map(url => chargeEvidenceHref(url, societyId)),
    };
  });
  return <div className="mx-auto max-w-5xl space-y-5">
    {back}
    <div><h1 className="text-2xl font-bold">Comparer les charges</h1>
      <p className="text-muted-foreground">{base.building.name} · {formatDateFr(base.date)} · {formatCurrency(base.amount)} par ligne</p>
    </div>
    {candidates.length > 1 && <div className="space-y-1">
      <p className="font-medium">Comparer « {base.description} » avec</p>
      {candidates.map(c => <Link key={c.id} href={`/charges/${id}/comparer?avec=${c.id}`}
        className={c.id === other?.id ? "block font-semibold text-primary" : "block underline"}>
        {c.description} · {c.isPaid ? "Réglée" : "Non réglée"}</Link>)}
    </div>}
    <MergeForm key={plan.token} societyId={societyId} cards={cards} paid={plan.paid} token={plan.token}
      blocked={plan.blocked} drafts={plan.reports.length} count={plan.urls.length} amount={base.amount} />
  </div>;
}
