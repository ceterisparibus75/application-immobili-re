import { headers } from "next/headers";
import { StatCard } from "@/components/ui/stat-card";
import { redirect } from "next/navigation";
import { getLoans } from "@/actions/loan";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { LoanStatusBadge } from "@/components/ui/status-badge";
import { Plus, Landmark, TrendingDown, CheckCircle, CalendarCheck, Clock } from "lucide-react";
import Link from "next/link";
import { checkLoanSchedule } from "@/lib/loan-schedule-check";
import { remainingDates } from "./loan-calendar";
import { toParisDayKey } from "@/lib/paris-date";
import { LoanQueue } from "./loan-queue";
import { loanAgenda } from "@/lib/loan-agenda";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { formatCurrency, buildLenderMapping } from "@/lib/utils";
import { EmpruntsEmptyState } from "./_components/emprunts-empty-state";
import { getLoansForDebtProfile } from "@/actions/loan";
import { buildDebtProfile } from "@/lib/loan-debt-profile";
// Capital restant dû : getLoans charge l'échéance en vigueur (dueDate ≤ aujourd'hui,
// période décroissante, take 1) ; règle commune de src/lib/loan-outstanding.ts (A55).
import { outstandingFromLineInForce } from "@/lib/loan-outstanding";
import { DebtProfileChart } from "./_components/debt-profile-chart";
import { DebtComparison } from "./_components/debt-comparison";
import { requirePageSocietyAccess } from "@/lib/active-society";


// Résumé serveur uniquement. Même périmètre que la lecture des prêts.
async function openSchedules(societyId: string) {
  const access = await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" });
  if (!access) return [];
  return prisma.loan.findMany({
    where: { societyId, status: "EN_COURS", loanType: { not: "COMPTE_COURANT" } },
    select: {
      id: true, amount: true, loanType: true, startDate: true, endDate: true,
      amortizationLines: {
        select: {
          period: true, remainingBalance: true,
          dueDate: true, isPaid: true, totalPayment: true,
          principalPayment: true, interestPayment: true, insurancePayment: true,
          principalPaidAt: true, interestPaidAt: true, insurancePaidAt: true,
        },
      },
    },
  });
}

const money = (cents: number) => formatCurrency(cents / 100);

export const metadata = { title: "Emprunts" };

const TYPE_LABELS: Record<string, string> = {
  AMORTISSABLE: "Amortissable",
  IN_FINE: "In fine",
  BULLET: "Bullet",
  OBLIGATION: "Obligation",
  COMPTE_COURANT: "Compte courant",
};

export default async function EmpruntsPage() {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const [loans, loansForProfile, schedules] = await Promise.all([
    getLoans(societyId), getLoansForDebtProfile(societyId), openSchedules(societyId),
  ]);
  const debtProfile = buildDebtProfile(loansForProfile);

  const totalCapital = loans.reduce((s, l) => s + l.amount, 0);
  const totalRemaining = loans.reduce((s, l) => {
    // Les comptes courants utilisent currentBalance
    if (l.loanType === "COMPTE_COURANT") return s + (l.currentBalance ?? 0);
    return s + outstandingFromLineInForce(l.amount, l.amortizationLines[0]);
  }, 0);
  const enCours = loans.filter((l) => l.status === "EN_COURS");

  const now = new Date();
  const agenda = new Map(schedules.map((s) => [s.id, loanAgenda(s.amortizationLines, now)]));
  const calendars = new Map(schedules.map(s => [s.id, remainingDates(s.amortizationLines, now)]));
  const checks = new Map(schedules.map((s) => [s.id, checkLoanSchedule(s)]));
  const active = enCours.filter((l) => l.loanType !== "COMPTE_COURANT");
  const missing = (l: typeof loans[number]) =>
    l.status === "EN_COURS" && l.loanType !== "COMPTE_COURANT" &&
    (!l._count.amortizationLines || !agenda.has(l.id) || agenda.get(l.id)?.invalid);
  const needsReview = (l: typeof loans[number]) => missing(l) || !!checks.get(l.id)?.length;
  const upcoming = (list: typeof loans) => list.some(needsReview) ? "À vérifier"
    : money(list.reduce((s, l) => s + (agenda.get(l.id)?.upcoming ?? 0), 0));
  const priority = (l: typeof loans[number]) => needsReview(l) || agenda.get(l.id)?.count ? 0 : 1;
  const priorityDay = (id: string) => agenda.get(id)?.oldest ?? agenda.get(id)?.next?.day ?? "z";
  const ordered = [...active].sort((a, b) => priority(a) - priority(b) ||
    priorityDay(a.id).localeCompare(priorityDay(b.id)));

  // Regrouper par preteur (normalisation des noms identiques)
  const rawLenderNames = loans.map((l) => l.lender || "Autre");
  const lenderNameMapping = buildLenderMapping(rawLenderNames);
  const lenderGroups = new Map<string, typeof loans>();
  for (const loan of loans) {
    const rawName = loan.lender || "Autre";
    const lender = lenderNameMapping.get(rawName) ?? rawName;
    if (!lenderGroups.has(lender)) lenderGroups.set(lender, []);
    lenderGroups.get(lender)!.push(loan);
  }
  const sortedLenders = [...lenderGroups.entries()].sort((a, b) => {
    const getRemaining = (loans: typeof a[1]) => loans.reduce((s, l) => {
      if (l.loanType === "COMPTE_COURANT") return s + (l.currentBalance ?? 0);
      return s + (outstandingFromLineInForce(l.amount, l.amortizationLines[0]));
    }, 0);
    return getRemaining(b[1]) - getRemaining(a[1]);
  });

  const fmt = (v: number) =>
    new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(v);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Emprunts</h1>
          <p className="text-muted-foreground">
            {loans.length} emprunt{loans.length !== 1 ? "s" : ""} — {enCours.length} en cours
          </p>
        </div>
        <Button asChild className="max-sm:min-h-11">
          <Link href="/emprunts/nouveau">
            <Plus className="h-4 w-4" />
            Nouvel emprunt
          </Link>
        </Button>
      </div>


      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Capital total emprunté" value={fmt(totalCapital)} icon={Landmark} tone="neutral" />
        <StatCard label="Capital restant dû" value={fmt(totalRemaining)} icon={TrendingDown} tone="danger" valueTone="danger" />
        <StatCard label="Capital remboursé" value={fmt(totalCapital - totalRemaining)} icon={CheckCircle} tone="success" valueTone="success" />
        <StatCard label="À régler sur 30 jours" value={upcoming(active)} icon={CalendarCheck} tone="info" valueTone="info" />
      </div>
      {active.length > 0 && (
        <section className="space-y-2 rounded-xl border p-4">
          <h2 className="font-semibold">Échéances à suivre</h2>
          <p className="text-sm text-muted-foreground">
            Les 30 jours incluent aujourd’hui et l’assurance. Les échéances passées sont séparées.
            Vérifiez le relevé avant de conclure à un impayé.
          </p>
          <LoanQueue key={societyId} today={toParisDayKey(now)} loans={ordered.map(loan => ({
            id: loan.id, label: loan.label, lender: loan.lender || "Autre",
            hasLines: !!loan._count.amortizationLines, missing: !!missing(loan),
            dates: calendars.get(loan.id), maturity: loan.endDate && Number.isFinite(loan.endDate.getTime()) ? toParisDayKey(loan.endDate) : undefined,
            item: agenda.get(loan.id), issues: checks.get(loan.id) ?? [],
          }))} />
        </section>
      )}
      <DebtComparison key={societyId} />
      {/* Tableau récapitulatif encours par banque */}
      {sortedLenders.length > 1 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Encours par établissement</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <table className="w-full text-sm max-md:block max-md:[&_tbody]:block max-md:[&_tfoot]:block max-md:[&_tr]:block max-md:[&_tr]:py-2 max-md:[&_td]:flex max-md:[&_td]:flex-wrap max-md:[&_td]:justify-between max-md:[&_td]:gap-x-2 max-md:[&_td]:py-1 max-md:[&_td]:[overflow-wrap:anywhere]">
              <thead className="max-md:sr-only">
                <tr className="border-b bg-muted/30">
                  <th className="text-left py-2 px-4 font-medium text-muted-foreground">Établissement</th>
                  <th className="text-right py-2 px-4 font-medium text-muted-foreground">Emprunts</th>
                  <th className="text-right py-2 px-4 font-medium text-muted-foreground">Capital emprunté</th>
                  <th className="text-right py-2 px-4 font-medium text-muted-foreground">Restant dû</th>
                  <th className="text-right py-2 px-4 font-medium text-muted-foreground">Remboursé</th>
                  <th className="text-right py-2 px-4 font-medium text-muted-foreground">% remboursé</th>
                </tr>
              </thead>
              <tbody>
                {sortedLenders.map(([lender, lenderLoans]) => {
                  const gCapital = lenderLoans.reduce((s, l) => s + l.amount, 0);
                  const gRemaining = lenderLoans.reduce((s, l) => {
                    if (l.loanType === "COMPTE_COURANT") return s + (l.currentBalance ?? 0);
                    return s + (outstandingFromLineInForce(l.amount, l.amortizationLines[0]));
                  }, 0);
                  const gPaid = gCapital - gRemaining;
                  const gPct = gCapital > 0 ? Math.round((gPaid / gCapital) * 100) : 0;
                  return (
                    <tr key={lender} className="border-b last:border-0 hover:bg-muted/20">
                      <td className="py-2.5 px-4 font-medium">{lender}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Emprunts</span>{lenderLoans.length}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Capital emprunté</span>{fmt(gCapital)}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-destructive font-semibold"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Restant dû</span>{fmt(gRemaining)}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-success"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Remboursé</span>{fmt(gPaid)}</td>
                      <td className="py-2.5 px-4 text-right"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">% remboursé</span>
                        <div className="flex items-center justify-end gap-2">
                          <div className="h-1.5 w-16 rounded-full bg-muted overflow-hidden">
                            <div className="h-full rounded-full bg-primary" style={{ width: gPct + "%" }} />
                          </div>
                          <span className="tabular-nums text-xs text-muted-foreground w-8 text-right">{gPct}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-muted/40 font-semibold">
                  <td className="py-2.5 px-4">Total</td>
                  <td className="py-2.5 px-4 text-right tabular-nums"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Emprunts</span>{loans.length}</td>
                  <td className="py-2.5 px-4 text-right tabular-nums"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Capital emprunté</span>{fmt(totalCapital)}</td>
                  <td className="py-2.5 px-4 text-right tabular-nums text-destructive"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Restant dû</span>{fmt(totalRemaining)}</td>
                  <td className="py-2.5 px-4 text-right tabular-nums text-success"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">Remboursé</span>{fmt(totalCapital - totalRemaining)}</td>
                  <td className="py-2.5 px-4 text-right"><span aria-hidden="true" className="text-left text-muted-foreground md:hidden">% remboursé</span>
                    <div className="flex items-center justify-end gap-2">
                      <div className="h-1.5 w-16 rounded-full bg-muted overflow-hidden">
                        <div className="h-full rounded-full bg-primary" style={{ width: (totalCapital > 0 ? Math.round(((totalCapital - totalRemaining) / totalCapital) * 100) : 0) + "%" }} />
                      </div>
                      <span className="tabular-nums text-xs w-8 text-right">{totalCapital > 0 ? Math.round(((totalCapital - totalRemaining) / totalCapital) * 100) : 0}%</span>
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </CardContent>
        </Card>
      )}

      {loans.length === 0 ? (
        <EmpruntsEmptyState />
      ) : (
        <div className="space-y-6">
          {sortedLenders.map(([lender, lenderLoans]) => {
            const groupRemaining = lenderLoans.reduce((s, l) => {
              if (l.loanType === "COMPTE_COURANT") return s + (l.currentBalance ?? 0);
              return s + outstandingFromLineInForce(l.amount, l.amortizationLines[0]);
            }, 0);
            const groupCapital = lenderLoans.reduce((s, l) => s + l.amount, 0);
            return (
              <Card key={lender}>
                <CardHeader className="pb-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <Landmark className="h-5 w-5 text-muted-foreground" />
                      <div>
                        <CardTitle className="text-base">{lender}</CardTitle>
                        <p className="text-xs text-muted-foreground">
                          {lenderLoans.length} emprunt{lenderLoans.length !== 1 ? "s" : ""}
                          {lenderLoans.some((l) => l.status === "EN_COURS" && l.loanType !== "COMPTE_COURANT") && <> · Sur 30 jours · {upcoming(lenderLoans)}</>}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold text-destructive">{fmt(groupRemaining)}</p>
                      <p className="text-xs text-muted-foreground">restant / {fmt(groupCapital)}</p>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/30">
                          <th className="text-left py-2 px-4 font-medium text-muted-foreground">Emprunt</th>
                          <th className="text-center py-2 px-4 font-medium text-muted-foreground">Avancement</th>
                          <th className="text-right py-2 px-4 font-medium text-muted-foreground">Restant dû</th>
                          <th className="text-center py-2 px-4 font-medium text-muted-foreground">Statut</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lenderLoans.map((loan) => {
                          const isCC = loan.loanType === "COMPTE_COURANT";
                          const last = loan.amortizationLines[0];
                          const remaining = isCC ? (loan.currentBalance ?? 0) : outstandingFromLineInForce(loan.amount, last);
                          const paid = isCC ? (loan.amount - remaining) : (loan.amount - remaining);
                          const progress = loan.amount > 0 ? Math.max(0, (paid / loan.amount) * 100) : 0;
                          const currentPeriod = last?.period ?? 0;
                          const remainingMonths = loan.durationMonths - currentPeriod;
                          const remainingYears = Math.floor(remainingMonths / 12);
                          const remainingMo = remainingMonths % 12;

                          return (
                            <tr key={loan.id} className="border-b last:border-0 hover:bg-muted/20 transition-colors">
                              <td className="py-3 px-4">
                                <Link href={"/emprunts/" + loan.id} className="block">
                                  <p className="font-medium">{loan.label}</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {loan.building ? loan.building.name + ", " + loan.building.city + " · " : ""}
                                    {loan.interestRate}% · {loan.durationMonths} mois
                                    {" · "}{TYPE_LABELS[loan.loanType] ?? loan.loanType}
                                  </p>
                                </Link>
                              </td>
                              <td className="py-3 px-4">
                                {isCC ? (
                                  <div className="min-w-[140px]">
                                    <p className="text-sm font-medium tabular-nums">{fmt(remaining)}</p>
                                    <p className="text-xs text-muted-foreground">{loan._count.movements} mouvement{loan._count.movements !== 1 ? "s" : ""}</p>
                                  </div>
                                ) : (
                                  <div className="min-w-[140px]">
                                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                      <div
                                        className="h-full rounded-full bg-primary transition-all"
                                        style={{ width: Math.min(100, progress) + "%" }}
                                      />
                                    </div>
                                    <div className="flex items-center gap-2 mt-1">
                                      <span className="text-xs text-muted-foreground tabular-nums">
                                        {Math.round(progress)}%
                                      </span>
                                      {loan.status === "EN_COURS" && remainingMonths > 0 && (
                                        <span className="text-xs text-muted-foreground flex items-center gap-1">
                                          <Clock className="h-3 w-3" />
                                          {remainingYears > 0
                                            ? `${remainingYears} an${remainingYears > 1 ? "s" : ""}${remainingMo > 0 ? ` ${remainingMo} m` : ""}`
                                            : `${remainingMonths} mois`}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <p className="font-semibold tabular-nums">{fmt(remaining)}</p>
                                {!isCC && (
                                  <p className="text-xs text-muted-foreground tabular-nums">/ {fmt(loan.amount)}</p>
                                )}
                              </td>
                              <td className="py-3 px-4 text-center">
                                <LoanStatusBadge status={loan.status} className="shrink-0" />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Profil de la dette */}
      {debtProfile.timeline.length > 0 && (
        <DebtProfileChart profile={debtProfile} />
      )}

    </div>
  );
}
