import { ChargeControlForm } from "./_components/charge-control-form";
import { checkCharges } from "@/lib/charge-preflight";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { allocationLabels, statementChecklist } from "@/lib/charge-statement-rules";
import { isManualReview, reviewBlocked } from "@/lib/charge-year";
import {reportBuildings,syndicFiles} from "@/lib/syndic-links";
import { canShareFullStatement } from "@/lib/regularization-holders";
import { regularizationAmounts } from "@/actions/charge-shared";
import { prisma } from "@/lib/prisma";
import { ChargeSteps } from "../_components/charge-steps";
import { FinalizeButton } from "./_components/finalize-button";
import { getChargeRegularizations } from "@/actions/charge";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle, Clock, ArrowLeft, CalendarDays, ChevronDown } from "lucide-react";
import Link from "next/link";
import { formatCurrency, formatDate } from "@/lib/utils";
import { GenerateReportButton } from "./_components/generate-button";
import { ChargeReportsEmptyState } from "./_components/charge-reports-empty-state";
import { SendStatementButton } from "./_components/send-statement-button";
import { GenerateInvoiceButton } from "./_components/generate-invoice-button";
import { buildChargeReportPresentation } from "./_components/charge-report-presentation";
import { MissingTenantEmailBadge } from "./_components/missing-tenant-email-badge";
import { ChargeStatementPdfButton } from "./_components/charge-statement-pdf-button";
import { DeliveryProofBadge } from "./_components/delivery-proof-badge";
import { DeliveryProofPdfButton } from "./_components/delivery-proof-pdf-button";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Décomptes et facturation" };

const NATURE_LABELS: Record<string, string> = {
  RECUPERABLE: "Récupérable",
  PARTIELLE: "Partielle",
  PROPRIETAIRE: "Propriétaire",
  MIXTE: "Mixte",
};


export default async function ComptesRendusPage({ searchParams }: { searchParams: Promise<{ buildingId?: string; year?: string; q?: string; report?: string }> }) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const params = await searchParams;
  const buildingId = typeof params.buildingId === "string" && params.buildingId || undefined;
  const yearFilter = /^20\d{2}$/.test(params.year ?? "") ? Number(params.year) : undefined;
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const [allReports, buildings] = await Promise.all([
    getChargeRegularizations(societyId, buildingId, yearFilter),
    prisma.building.findMany({ where: { societyId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const reports = allReports.filter(r => {
    if (params.report && r.id !== params.report) return false;
    if (!q) return true;
    const d = r.details;
    const name = d && typeof d === "object" && !Array.isArray(d) ? d.tenantName : "";
    const { tenant, lot, leaseLots } = r.lease;
    return [name, tenant.companyName, tenant.firstName, tenant.lastName, lot.number, ...leaseLots.map(l => l.lot.number)]
      .join(" ").toLocaleLowerCase("fr").includes(q.toLocaleLowerCase("fr"));
  });
  const [controls, canWrite, canReadDocs] = await Promise.all([
    checkCharges(prisma, societyId, reports),
    getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" }),
    getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" }),
  ]);
  const files=reports.length?await syndicFiles(societyId,[...new Set(reports.map(r=>r.fiscalYear))]):[];
  const checks = reports.length ? await prisma.chargeYearReview.findMany({
    where: {lease: {societyId}, leaseId:{in:[...new Set(reports.map(r=>r.leaseId))]}, fiscalYear: yearFilter},
    select:{leaseId:true, fiscalYear:true, status:true,version:true}
  }) : [];
  const holds = new Set(checks.filter(reviewBlocked).map(r=>r.leaseId+"-"+r.fiscalYear));
  for(const report of reports){
    const key=report.leaseId+"-"+report.fiscalYear;
    const review=checks.find(c=>c.leaseId===report.leaseId&&c.fiscalYear===report.fiscalYear);
    if(review && review.version!==(report.details as {reviewVersion?:number}|null)?.reviewVersion)holds.add(key);
  }
  const generate = <GenerateReportButton key={`${buildingId}-${yearFilter}`} societyId={societyId} initialBuilding={buildingId} initialYear={yearFilter} />;

  // Grouper par année
  const byYear = reports.reduce(
    (acc, r) => {
      const y = r.fiscalYear;
      if (!acc[y]) acc[y] = [];
      acc[y]!.push(r);
      return acc;
    },
    {} as Record<number, typeof reports>
  );

  const years = Object.keys(byYear).map(Number).sort((a, b) => b - a);
  const currentYear = new Date().getFullYear();

  return (
    <div className="space-y-6">
      {!params.report && <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <Button asChild aria-label="Retour aux charges" variant="ghost" size="icon">
            <Link href="/charges"><ArrowLeft className="h-4 w-4" /></Link>
          </Button>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Décomptes et facturation</h1>
            <p className="text-muted-foreground">Vérifiez les charges et les provisions, puis finalisez chaque décompte avant de créer une facture ou un avoir.</p>
          </div>
        </div>
        {generate}
      </div>

      <ChargeSteps active={2} year={yearFilter} buildingId={buildingId} />
      <form className="flex flex-wrap items-center gap-2 text-sm">
        <select name="buildingId" aria-label="Immeuble" defaultValue={buildingId} className="h-9 max-w-full rounded-md border bg-background px-2">
          <option value="">Tous les immeubles</option>
          {buildings.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <input aria-label="Exercice" type="number" min="2000" max="2099" name="year" defaultValue={yearFilter} placeholder="Exercice" className="h-9 w-28 rounded-md border bg-background px-3" />
        <input aria-label="Lot ou locataire" name="q" defaultValue={q} placeholder="Lot ou locataire" className="h-9 rounded-md border bg-background px-3" />
        <Button size="sm" type="submit">Filtrer</Button>
        <Link className="text-primary underline" href="/charges/comptes-rendus">Tout afficher</Link>
      </form>
      </>}
      {buildingId && <p className="text-xs text-muted-foreground">Chaque décompte inclut tous les lots du bail, y compris ceux des autres immeubles.</p>}
      {q && reports.length === 0 ? <p>Aucun décompte pour cette recherche.</p> : reports.length === 0 ? (
        <ChargeReportsEmptyState generateAction={null} />
      ) : (
        <div className="space-y-6">
          {years.map((year) => {
            const yearReports = byYear[year]!;
            const supplements = yearReports.reduce((s, r) => s + Math.max(0, r.balance), 0);
            const credits = yearReports.reduce((s, r) => s + Math.max(0, -r.balance), 0);
            return (
              <Card key={year}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <CardTitle className="text-base">
                      Exercice {year}
                      {year === currentYear && (
                        <Badge variant="default" className="ml-2">
                          En cours
                        </Badge>
                      )}
                    </CardTitle>
                    <div className="text-right text-sm">
                      <p>Compléments <strong>{formatCurrency(supplements)}</strong> · Trop-perçus <strong>{formatCurrency(credits)}</strong></p>
                      <p className="text-xs text-muted-foreground">Avant TVA · Décomptes affichés, dont {yearReports.filter(r => !r.isFinalized).length} en brouillon</p>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="divide-y">
                    {yearReports.map((report) => {
                      const details = report.details && typeof report.details === "object" && !Array.isArray(report.details) ? report.details : {};
                      const scope=reportBuildings(details,report.lease.lot.building.id);
                      const evidence=files.filter(f=>f.fiscalYear===year&&scope.has(f.buildingId));
                      const control = controls.get(report.id)!;
                      const blocked = control.errors.length > 0;
                      const mobility = report.lease.leaseType === "MOBILITE";
                      const canShare = canShareFullStatement(report, report.lease.tenantId);
                      const amounts = regularizationAmounts(report.balance, report.lease);
                      const documents = report.lease.invoices.filter(i => i.periodStart?.getTime() === report.periodStart.getTime() && i.periodEnd?.getTime() === report.periodEnd.getTime());
                      const tenantName = typeof details.tenantName === "string" ? details.tenantName :
                        report.lease.tenant.entityType === "PERSONNE_MORALE"
                          ? (report.lease.tenant.companyName ?? "—")
                          : `${report.lease.tenant.firstName ?? ""} ${report.lease.tenant.lastName ?? ""}`.trim();
                      const buildingName = report.lease.lot.building.name;
                      const presentation = buildChargeReportPresentation(report.details, report.periodStart, report.periodEnd);
                      const displayedCharges = presentation.allocatedCharges ?? report.totalCharges;
                      const occupancyLabel = presentation.hasPartialOccupancy && presentation.occupancyStart && presentation.occupancyEnd
                        ? `${formatDate(presentation.occupancyStart)} – ${formatDate(presentation.occupancyEnd)}`
                        : null;
                      const latestDelivery = report.deliveries[0] ?? null;
                      return (
                        <div id={"rapport-"+report.id} key={report.id} className="scroll-mt-32 py-4">
                          {!!evidence.length&&<details className="my-2 rounded-lg bg-muted/40 p-3 text-sm">
                            <summary className="cursor-pointer">Pièces du syndic · {evidence.length} · Contrôle interne de l’immeuble</summary>
                            {evidence.slice(0,5).map(f=><Link className="block text-primary underline" href={"/documents?documentId="+f.documentId} key={f.documentId}>{f.document.fileName}</Link>)}
                            {evidence.length>5&&<Link className="font-medium text-primary underline" href={"/charges/suivi-annuel?year="+year}>Toutes les pièces par immeuble</Link>}
                          </details>}
                          <div className="flex flex-col gap-3 lg:flex-row lg:justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm font-medium">{tenantName}</p>
                                {presentation.hasPartialOccupancy && (
                                  <Badge variant="outline" className="gap-1 text-xs">
                                    <CalendarDays className="h-3 w-3" />
                                    Prorata {presentation.prorataDays ?? "—"} j
                                  </Badge>
                                )}
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {buildingName} · Lot principal {report.lease.lot.number}
                                {report.lease.leaseLots.filter(l => l.lot.id !== report.lease.lot.id).map(l => " · " + l.lot.building.name + " · Lot " + l.lot.number).join("")}
                                {" · "}Exercice {formatDate(report.periodStart)} – {formatDate(report.periodEnd)}
                              </p>
                              {occupancyLabel && (
                                <p className="mt-1 text-xs text-foreground">
                                  Période d’occupation : <span className="font-medium">{occupancyLabel}</span>
                                </p>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-3">
                              <div className="text-right text-sm">
                                <p className="font-medium tabular-nums">
                                  <span
                                    className={
                                      report.balance === 0 ? "text-muted-foreground" : report.balance > 0
                                        ? "text-destructive"
                                        : "text-success"
                                    }
                                  >
                                    {report.balance > 0 ? "+" : ""}
                                    {formatCurrency(report.balance)}{amounts.vatRate > 0 && " HT"}
                                    {amounts.vatRate > 0 && <span className="block text-xs">Estimation TTC · {formatCurrency(amounts.totalTTC)}</span>}
                                  </span>
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {report.balance === 0 ? "Soldé · aucun document à créer" : report.balance > 0 ? "Complément" : "Trop-perçu"}
                                </p>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  Charges : {formatCurrency(displayedCharges)}
                                  {" · "}Provisions appelées : {formatCurrency(report.totalProvisions)} {(report.details as {provisionsSource?:string}|null)?.provisionsSource==="EXTERNES_HT"?" · Reprise externe HT":""}
                                </p>
                              </div>
                              <Badge variant={report.isFinalized ? "success" : "secondary"}>
                                {report.isFinalized ? (
                                  <><CheckCircle className="h-3 w-3" /> Finalisé</>
                                ) : (
                                  <><Clock className="h-3 w-3" /> Brouillon</>
                                )}
                              </Badge>
                              {latestDelivery && <DeliveryProofBadge sentAt={latestDelivery.createdAt} status={latestDelivery.status} errorMessage={latestDelivery.errorMessage} />}
                              {latestDelivery && <DeliveryProofPdfButton deliveryId={latestDelivery.id} />}
                              {!mobility && (!blocked || !report.isFinalized) && <ChargeStatementPdfButton regularizationId={report.id} />}
                              {!mobility && report.isFinalized && canShare && report.lease.tenant.email && (
                                <SendStatementButton disabled={blocked}
                                  societyId={societyId}
                                  regularizationId={report.id}
                                  tenantEmail={report.lease.tenant.email}
                                />
                              )}
                              {!mobility && report.isFinalized && canShare && !report.lease.tenant.email && <MissingTenantEmailBadge />}
                              {!canShare && <p className="text-xs text-warning">Changement de titulaire · portail et envoi désactivés pour ce décompte.</p>}
                              {!mobility && !report.isFinalized && (isManualReview(details) || holds.has(report.leaseId+"-"+year)) ?
                                <Link className="text-sm font-semibold text-primary underline" href={`/charges/suivi-annuel?buildingId=${report.lease.lot.building.id}&year=${year}`}>Contrôle interne · finalisation bloquée</Link> :
                                !blocked && !mobility && !report.isFinalized && <FinalizeButton societyId={societyId} id={report.id}
                                label={`${tenantName} · ${buildingName} · Lot ${report.lease.lot.number} · ${year}`}
                                reviewed={{ details: report.details, totalCharges: report.totalCharges, totalProvisions: report.totalProvisions, balance: report.balance, periodStart: report.periodStart, periodEnd: report.periodEnd }} />}
                              {documents.map((doc, index) => (
                                <Button key={doc.id} asChild size="sm" variant="outline">
                                  <Link href={`/facturation/${doc.id}`}>{doc.invoiceType === "AVOIR" ? "Avoir" : "Facture"}{documents.length > 1 ? " " + (index + 1) : ""}{doc.status === "BROUILLON" ? " · Brouillon" : " · Ouvrir"}</Link>
                                </Button>
                              ))}
                              {!blocked && !control.hold && !mobility && report.isFinalized && !documents.length && Math.abs(report.balance) >= 0.01 && (
                                <GenerateInvoiceButton regularizationId={report.id} balance={report.balance} />
                              )}
                            </div>
                          </div>

                          {!mobility && <div className="mt-3 space-y-1 rounded-lg border bg-muted/30 p-3 text-sm">
                            <p className="font-medium">{blocked ? (report.isFinalized ? "Envoi et facturation bloqués" : "Pièces à vérifier avant finalisation") : "Contrôle des pièces"} · {control.checked} dépense(s) examinée(s)</p>
                            {control.errors.map((error, i) => <p key={i} className="text-destructive">{error}</p>)}
                            {control.alerts.map((alert, i) => <p key={i} className="text-warning">{alert}</p>)}
                            {control.notices.map((notice, i) => <p key={i}>{notice}</p>)}
                            {control.hold && report.balance !== 0 && !documents.some(doc => doc.status !== "BROUILLON") && <p className="font-medium">{control.hold}</p>}
                            {canWrite && canReadDocs && <ChargeControlForm key={control.control?.version ?? 0}
                              id={report.id} societyId={societyId} finalized={report.isFinalized}
                              version={control.control?.version ?? 0} expenses={control.editable}
                              content={control.content} contracts={control.contracts}
                              buildings={report.lease.leaseType === "COMMERCIAL_369" ? control.buildings : []}
                              external={control.control?.external} />}
                          </div>}
                          <p className="mt-2 text-xs text-muted-foreground">{statementChecklist(report.lease.leaseType, report.fiscalYear)}</p>
                          {Array.isArray(details.warnings) && details.warnings.map((w, i) => typeof w === "string" && <p key={i} className="mt-2 text-sm text-warning">{w}</p>)}
                          {presentation.categories.length > 0 && (
                            <details className="group mt-3 rounded-md border bg-muted/20">
                              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-xs font-medium text-muted-foreground">
                                <span>Détail par catégorie ({presentation.categories.length})</span>
                                <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
                              </summary>
                              <div className="overflow-x-auto border-t bg-background">
                                <table className="w-full text-xs">
                                  <thead className="text-muted-foreground">
                                    <tr className="border-b">
                                      <th className="px-3 py-2 text-left font-medium">Catégorie</th>
                                      <th className="px-3 py-2 text-left font-medium">Nature</th>
                                      <th className="px-3 py-2 text-right font-medium">Total</th>
                                      <th className="px-3 py-2 text-right font-medium">Récupérable</th>
                                      <th className="px-3 py-2 text-right font-medium">Clé</th>
                                      <th className="px-3 py-2 text-right font-medium">Part du bail</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y">
                                    {presentation.categories.map((category) => (
                                      <tr key={`${report.id}-${category.categoryName}`}>
                                        <td className="px-3 py-2 font-medium">{category.categoryName}</td>
                                        <td className="px-3 py-2 text-muted-foreground">
                                          {NATURE_LABELS[category.nature] ?? category.nature}
                                        </td>
                                        <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(category.totalAmount)}</td>
                                        <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(category.recoverableAmount)}</td>
                                        <td className="px-3 py-2 text-right text-muted-foreground">
                                          {(allocationLabels[category.allocationMethod] ?? category.allocationMethod)}
                                          {category.allocationRate > 0 && (
                                            <span className="tabular-nums"> · {category.allocationRate.toLocaleString("fr-FR")} %</span>
                                          )}
                                        </td>
                                        <td className="px-3 py-2 text-right font-medium tabular-nums">{formatCurrency(category.tenantShare)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </details>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

