import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getLoanById } from "@/actions/loan";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { LoanStatusBadge } from "@/components/ui/status-badge";
import {
  ArrowLeft,
  Building2,
  Calendar,
  Landmark,
  TrendingDown,
  BarChart3,
  Wallet,
  ArrowUpCircle,
  ArrowDownCircle,
  Percent,
  AlertTriangle,
} from "lucide-react";
import Link from "next/link";
import { AmortizationTableClient } from "./amortization-table-client";
import { LoanActionsClient, type LoanEditData } from "./loan-actions-client";
import { MovementsClient } from "./movements-client";
import { loanAgenda } from "@/lib/loan-agenda";
import { checkLoanSchedule } from "@/lib/loan-schedule-check";
import { toCents } from "@/lib/money-cents";
import { calculateLoanRepaymentMetrics } from "@/lib/loan-metrics";
import { ForecastReturn } from "../../comptabilite/previsionnel/loan-return";
import { requirePageSocietyContext } from "@/lib/active-society";

const TYPE_LABELS: Record<string, string> = {
  AMORTISSABLE: "Amortissable",
  IN_FINE: "In fine",
  BULLET: "Bullet",
  OBLIGATION: "Obligation",
  COMPTE_COURANT: "Compte courant",
};

const COUPON_FREQ_LABELS: Record<string, string> = {
  MENSUEL: "Mensuel",
  TRIMESTRIEL: "Trimestriel",
  SEMESTRIEL: "Semestriel",
  ANNUEL: "Annuel",
};

export default async function EmpruntDetailPage({
  params, searchParams,
}: {
  searchParams?: Promise<{ depuis?: string }>;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const h = await headers();
  const { societyId, userId } = await requirePageSocietyContext(h.get("x-society-id"));
  if (!societyId) return notFound();

  const loan = await getLoanById(societyId, id);
  if (!loan) return notFound();

  const fmt = (v: number) =>
    new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 2 }).format(v);

  const isCC = loan.loanType === "COMPTE_COURANT";
  const isObligation = loan.loanType === "OBLIGATION";

  // Calculs globaux
  const today = new Date();
  const loanMetrics = !isCC
    ? calculateLoanRepaymentMetrics({
        loanAmount: loan.amount,
        lines: loan.amortizationLines,
        asOf: today,
      })
    : null;
  const paidPrincipal = loanMetrics?.paidPrincipal ?? 0;
  const remainingBalance = isCC
    ? (loan.currentBalance ?? 0)
    : (loanMetrics?.reconciledRemainingBalance ?? loan.amount);
  const theoreticalRemainingBalance = loanMetrics?.theoreticalRemainingBalance ?? remainingBalance;
  const issues = checkLoanSchedule(loan);
  const agenda = !isCC && loan.amortizationLines.length ? loanAgenda(loan.amortizationLines, today) : null;
  const dateLabel = (iso: string) => iso.split("-").reverse().join("/");
  const totalInterest = loan.amortizationLines.reduce((s, l) => s + toCents(l.interestPayment), 0);
  const totalInsurance = loan.amortizationLines.reduce((s, l) => s + toCents(l.insurancePayment), 0);
  const charges = totalInterest + totalInsurance;
  const reliable = agenda && !agenda.invalid && !issues.length;


  // Mouvements (compte courant)
  const movements = loan.movements ?? [];
  const totalApports = movements.filter((m) => m.type === "APPORT").reduce((s, m) => s + m.amount, 0);
  const totalRetraits = movements.filter((m) => m.type === "RETRAIT").reduce((s, m) => s + m.amount, 0);
  const totalInterets = movements.filter((m) => m.type === "INTERETS").reduce((s, m) => s + m.amount, 0);

  // Valeur nette
  const netValue = loan.purchaseValue != null
    ? loan.purchaseValue - remainingBalance
    : null;

  const progressPct = loan.amount > 0
    ? Math.min(100, Math.max(0, (paidPrincipal / loan.amount) * 100))
    : 0;

  return (
    <div className="space-y-6 max-w-4xl">
      {(await searchParams)?.depuis === "previsionnel" && <ForecastReturn userId={userId} loanId={id} />}
      {/* En-tête */}
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/emprunts">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="min-w-0 flex-1 basis-[calc(100%-3.5rem)] [overflow-wrap:anywhere] sm:basis-48">
          <h1 className="text-2xl font-bold tracking-tight">{loan.label}</h1>
          <p className="text-muted-foreground">{loan.lender}</p>
        </div>
        <LoanStatusBadge status={loan.status} />
        <Badge variant="secondary">{TYPE_LABELS[loan.loanType] ?? loan.loanType}</Badge>
        <LoanActionsClient
          loanId={loan.id}
          societyId={societyId}
          loanLabel={loan.label}
          loan={{
            id: loan.id,
            label: loan.label,
            lender: loan.lender,
            amount: loan.amount,
            interestRate: loan.interestRate,
            insuranceRate: loan.insuranceRate,
            durationMonths: loan.durationMonths,
            startDate: loan.startDate.toISOString(),
            purchaseValue: loan.purchaseValue,
            notes: loan.notes,
            loanType: loan.loanType,
            partnerName: loan.partnerName ?? null,
            partnerShare: loan.partnerShare ?? null,
            maxAmount: loan.maxAmount ?? null,
            conventionDate: loan.conventionDate?.toISOString() ?? null,
            nominalValue: loan.nominalValue ?? null,
            bondCount: loan.bondCount ?? null,
            couponFrequency: (loan.couponFrequency as LoanEditData["couponFrequency"]) ?? null,
            issuePrice: loan.issuePrice ?? null,
          } satisfies LoanEditData}
        />
      </div>

      {!isCC && (
        <section aria-label="Suivi du prêt" className="space-y-3 rounded-xl border p-4 text-sm [overflow-wrap:anywhere]">
          <h2 className="font-semibold">Suivi du prêt</h2>
          {issues.length > 0 && (
            <div className="rounded-md border border-warning-border bg-warning-soft/60 p-3">
              <p className="font-medium">Échéancier à vérifier auprès du prêteur</p>
              <ul className="list-inside list-disc">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
              <p>{agenda ? "Montants provisoires sur les seules lignes disponibles." : "Prévision impossible sans les dates et les montants."}</p>
            </div>
          )}
          {agenda && (agenda.invalid ? <p>Ventilation incohérente. Totaux à vérifier avant toute estimation.</p> :
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <h3 className="font-medium">Prochain reste à pointer</h3>
                {agenda.next ? <>
                  <p>{dateLabel(agenda.next.day)} · <strong>{fmt(agenda.next.cents / 100)}</strong></p>
                  {agenda.next.partial && <p>Déjà pointé en partie</p>}
                  <p>Capital {fmt(agenda.next.principal / 100)} · Intérêts {fmt(agenda.next.interest / 100)} · Assurance {fmt(agenda.next.insurance / 100)}</p>
                </> : <p>Aucune ligne à venir non pointée dans le tableau.</p>}
              </div>
              <div>
                <h3 className="font-medium">À prévoir sur 30 jours</h3>
                <strong>{!reliable && !agenda.upcoming ? "À confirmer" : fmt(agenda.upcoming / 100)}</strong>
                <p>Aujourd’hui inclus, hors échéances passées.</p>
              </div>
              <div>
                <h3 className="font-medium">Dates passées à vérifier</h3>
                {agenda.oldest ? <>
                  <p>{agenda.count} ligne(s) · <strong>{fmt(agenda.past / 100)}</strong></p>
                  <p>Depuis le {dateLabel(agenda.oldest)}. Vérifier les débits avant de conclure à un impayé.</p>
                </> : <p>Aucune ligne passée en attente dans le tableau.</p>}
              </div>
            </div>)}
        </section>
      )}

      {/* Résumé */}
      {isCC ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <Wallet className="h-4 w-4 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Solde courant</p>
              </div>
              <p className="text-xl font-bold">{fmt(remainingBalance)}</p>
              <p className="text-xs text-muted-foreground">{movements.length} mouvement{movements.length !== 1 ? "s" : ""}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <ArrowUpCircle className="h-4 w-4 text-success" />
                <p className="text-xs text-muted-foreground">Total apports</p>
              </div>
              <p className="text-xl font-bold text-success">{fmt(totalApports)}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <ArrowDownCircle className="h-4 w-4 text-destructive" />
                <p className="text-xs text-muted-foreground">Total retraits</p>
              </div>
              <p className="text-xl font-bold text-destructive">{fmt(totalRetraits)}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <Percent className="h-4 w-4 text-info" />
                <p className="text-xs text-muted-foreground">Intérêts comptabilisés</p>
              </div>
              <p className="text-xl font-bold text-info">{fmt(totalInterets)}</p>
              <p className="text-xs text-muted-foreground">Taux : {loan.interestRate}%</p>
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <Landmark className="h-4 w-4 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Capital emprunté</p>
              </div>
              <p className="text-xl font-bold">{fmt(loan.amount)}</p>
              <p className="text-xs text-muted-foreground">{loan.interestRate}% · {loan.durationMonths} mois</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <TrendingDown className="h-4 w-4 text-destructive" />
                <p className="text-xs text-muted-foreground">Capital restant dû</p>
              </div>
              <p className="text-xl font-bold text-destructive">{fmt(remainingBalance)}</p>
              <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div className="h-full rounded-full bg-primary" style={{ width: `${progressPct}%` }} />
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">{Math.round(progressPct)}% pointé</p>
              {Math.abs(remainingBalance - theoreticalRemainingBalance) > 0.01 && (
                <p className="text-xs text-warning mt-0.5">
                  Théorique à date : {fmt(theoreticalRemainingBalance)}
                </p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <div className="flex items-center gap-2 mb-1">
                <BarChart3 className="h-4 w-4 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Intérêts et assurance</p>
              </div>
              {reliable ? <>
                <p className="text-xl font-bold">{fmt(charges / 100)}</p>
                <p className="text-xs text-muted-foreground">
                  Intérêts {fmt(totalInterest / 100)} · Assurance {fmt(totalInsurance / 100)} · Total avec capital {fmt((toCents(loan.amount) + charges) / 100)}
                </p>
              </> : <p className="text-sm">Coût à confirmer avec un échéancier complet.</p>}
            </CardContent>
          </Card>
          {netValue !== null ? (
            <Card>
              <CardContent className="pt-4">
                <div className="flex items-center gap-2 mb-1">
                  <Building2 className="h-4 w-4 text-success" />
                  <p className="text-xs text-muted-foreground">Valeur nette du bien</p>
                </div>
                <p className={`text-xl font-bold ${netValue >= 0 ? "text-success" : "text-destructive"}`}>
                  {fmt(netValue)}
                </p>
                <p className="text-xs text-muted-foreground">
                  Achat {fmt(loan.purchaseValue!)} − dette {fmt(remainingBalance)}
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="pt-4">
                <div className="flex items-center gap-2 mb-1">
                  <Calendar className="h-4 w-4 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground">Échéances payées</p>
                </div>
                <p className="text-xl font-bold">
                  {loanMetrics?.fullyPaidLinesCount ?? 0} / {loan.amortizationLines.length}
                </p>
                <p className="text-xs text-muted-foreground">
                  Capital remboursé : {fmt(paidPrincipal)}
                </p>
                {(loanMetrics?.partiallyPaidLinesCount ?? 0) > 0 && (
                  <p className="text-xs text-warning">
                    {loanMetrics?.partiallyPaidLinesCount} échéance{loanMetrics?.partiallyPaidLinesCount !== 1 ? "s" : ""} partielle{loanMetrics?.partiallyPaidLinesCount !== 1 ? "s" : ""}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {!isCC && loanMetrics?.hasReconciliationWarning && (
        <div className="flex gap-3 rounded-lg border border-warning-border bg-warning-soft/60 p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="space-y-1">
            <p className="font-medium text-warning">
              Situation bancaire/comptable incomplète
            </p>
            <p className="text-muted-foreground">
              Le capital restant dû affiché est basé sur les prélèvements de capital pointés.{" "}
              {loanMetrics.dueUnreconciledLinesCount} échéance{loanMetrics.dueUnreconciledLinesCount !== 1 ? "s" : ""} échue{loanMetrics.dueUnreconciledLinesCount !== 1 ? "s" : ""} reste{loanMetrics.dueUnreconciledLinesCount !== 1 ? "nt" : ""} à rapprocher totalement
              {loanMetrics.dueUnreconciledAmount > 0 && `, soit ${fmt(loanMetrics.dueUnreconciledAmount)}`}.
            </p>
          </div>
        </div>
      )}

      {/* Informations */}
      <Card>
        <CardHeader><CardTitle>Informations</CardTitle></CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Établissement</dt>
              <dd className="text-sm font-medium">{loan.lender}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Type de prêt</dt>
              <dd className="text-sm font-medium">{TYPE_LABELS[loan.loanType]}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Taux nominal annuel</dt>
              <dd className="text-sm font-medium">{loan.interestRate} %</dd>
            </div>
            {loan.insuranceRate > 0 && (
              <div>
                <dt className="text-xs text-muted-foreground">Taux assurance annuel</dt>
                <dd className="text-sm font-medium">{loan.insuranceRate} %</dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-muted-foreground">Date de début</dt>
              <dd className="text-sm font-medium">
                {new Date(loan.startDate).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Date de fin prévue</dt>
              <dd className="text-sm font-medium">
                {new Date(loan.endDate).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}
              </dd>
            </div>
            {loan.building && (
              <div>
                <dt className="text-xs text-muted-foreground">Bien immobilier</dt>
                <dd className="text-sm font-medium">
                  <Link href={`/patrimoine/immeubles/${loan.building.id}`} className="underline hover:no-underline">
                    {loan.building.name} — {loan.building.city}
                  </Link>
                </dd>
              </div>
            )}
            {loan.purchaseValue && (
              <div>
                <dt className="text-xs text-muted-foreground">Valeur d&apos;acquisition</dt>
                <dd className="text-sm font-medium">{fmt(loan.purchaseValue)}</dd>
              </div>
            )}
            {loan.notes && (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-xs text-muted-foreground">Notes</dt>
                <dd className="text-sm whitespace-pre-wrap mt-1">{loan.notes}</dd>
              </div>
            )}
          </dl>

          {/* Informations spécifiques Obligation */}
          {isObligation && (loan.nominalValue || loan.bondCount || loan.couponFrequency) && (
            <>
              <div className="border-t my-4" />
              <h4 className="text-sm font-semibold mb-3">Paramètres de l&apos;émission</h4>
              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {loan.nominalValue && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Valeur nominale</dt>
                    <dd className="text-sm font-medium">{fmt(loan.nominalValue)}</dd>
                  </div>
                )}
                {loan.bondCount && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Nombre d&apos;obligations</dt>
                    <dd className="text-sm font-medium">{loan.bondCount.toLocaleString("fr-FR")}</dd>
                  </div>
                )}
                {loan.couponFrequency && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Fréquence des coupons</dt>
                    <dd className="text-sm font-medium">{COUPON_FREQ_LABELS[loan.couponFrequency] ?? loan.couponFrequency}</dd>
                  </div>
                )}
                {loan.issuePrice && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Prix d&apos;émission</dt>
                    <dd className="text-sm font-medium">{fmt(loan.issuePrice)}</dd>
                  </div>
                )}
              </dl>
            </>
          )}

          {/* Informations spécifiques Compte courant */}
          {isCC && (
            <>
              <div className="border-t my-4" />
              <h4 className="text-sm font-semibold mb-3">Paramètres du compte courant</h4>
              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {loan.partnerName && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Associé</dt>
                    <dd className="text-sm font-medium">{loan.partnerName}</dd>
                  </div>
                )}
                {loan.partnerShare != null && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Part au capital</dt>
                    <dd className="text-sm font-medium">{loan.partnerShare} %</dd>
                  </div>
                )}
                {loan.maxAmount != null && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Plafond</dt>
                    <dd className="text-sm font-medium">{fmt(loan.maxAmount)}</dd>
                  </div>
                )}
                {loan.conventionDate && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Date de convention</dt>
                    <dd className="text-sm font-medium">
                      {new Date(loan.conventionDate).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}
                    </dd>
                  </div>
                )}
              </dl>
            </>
          )}
        </CardContent>
      </Card>

      {/* Mouvements (Compte courant) */}
      {isCC && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>Historique des mouvements</span>
              <span className="text-sm font-normal text-muted-foreground">
                {movements.length} mouvement{movements.length !== 1 ? "s" : ""}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <MovementsClient
              movements={movements.map((m) => ({
                ...m,
                date: m.date.toISOString(),
                createdAt: m.createdAt.toISOString(),
              }))}
              loanId={loan.id}
              societyId={societyId}
              interestRate={loan.interestRate}
              currentBalance={remainingBalance}
              maxAmount={loan.maxAmount}
            />
          </CardContent>
        </Card>
      )}

      {/* Tableau d'amortissement (emprunts classiques + obligations) */}
      {!isCC && loan.amortizationLines.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>{isObligation ? "Échéancier des coupons" : "Tableau d\u0027amortissement"}</span>
              <span className="text-sm font-normal text-muted-foreground">
                {loanMetrics?.fullyPaidLinesCount ?? 0} / {loan.amortizationLines.length} échéances réglées
                {(loanMetrics?.partiallyPaidLinesCount ?? 0) > 0 && ` · ${loanMetrics?.partiallyPaidLinesCount} partielles`}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <AmortizationTableClient
              lines={loan.amortizationLines}
              societyId={societyId}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
