import { TaskLink } from "./task-link";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { prisma } from "@/lib/prisma";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, UNPAID_EPSILON, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertTriangle, Calendar, FileWarning, CheckSquare, TrendingUp, ArrowRight } from "lucide-react";

const companySelect = { society: { select: { id: true, name: true } } } as const;

async function getTodayTasks(societyId: string | string[]) {
  const now = new Date();
  const in30days = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
  const in90days = new Date(now.getTime() + 90 * 24 * 3600 * 1000);
  const ago30days = new Date(now.getTime() - 30 * 24 * 3600 * 1000);

  const societyFilter = Array.isArray(societyId) ? { in: societyId } : societyId;

  const [expiringDiagnostics, expiringLeases, overdueInvoices, pendingRevisions] = await Promise.all([
    prisma.diagnostic.findMany({
      where: {
        building: { societyId: societyFilter },
        expiresAt: { gte: now, lte: in30days },
      },
      select: {
        id: true,
        type: true,
        expiresAt: true,
        building: { select: { id: true, name: true, ...companySelect } },
      },
      orderBy: { expiresAt: "asc" },
      take: 5,
    }),
    prisma.lease.findMany({
      where: {
        societyId: societyFilter,
        status: "EN_COURS",
        endDate: { gte: now, lte: in90days },
      },
      select: {
        id: true,
        ...companySelect,
        endDate: true,
        lot: { select: { number: true, building: { select: { name: true } } } },
        tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
      },
      orderBy: { endDate: "asc" },
      take: 5,
    }),
    // Impayés échus depuis plus de 30 jours : règle unique (src/lib/invoice-unpaid.ts) —
    // l'ancien filtre incluait les avoirs et ignorait LITIGIEUX et VALIDEE/ENVOYEE échues.
    prisma.invoice.findMany({
      where: unpaidInvoiceWhere({ societyId, overdueAt: ago30days }),
      select: {
        ...INVOICE_REMAINING_DUE_SELECT,
        tenantId: true,
        ...companySelect,
        tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
        id: true,
        invoiceNumber: true,
        invoiceType: true,
        status: true,
        dueDate: true,
        lease: {
          select: {
            tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
          },
        },
      },
      orderBy: { dueDate: "asc" },
      take: 50,
    }).then((rows) =>
      rows
        .map((row) => ({ ...row, remaining: invoiceRemainingDue(row) }))
        .filter((row) => row.remaining > UNPAID_EPSILON)
        .slice(0, 5),
    ),
    prisma.rentRevision.findMany({
      where: {
        lease: { societyId: societyFilter, status: "EN_COURS" },
        status: "PROPOSEE",
        effectiveDate: { lte: in30days },
      },
      select: {
        id: true,
        effectiveDate: true,
        newRentHT: true,
        lease: {
          select: {
            id: true,
            ...companySelect,
            tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
          },
        },
      },
      orderBy: { effectiveDate: "asc" },
      take: 5,
    }),
  ]);

  return { expiringDiagnostics, expiringLeases, overdueInvoices, pendingRevisions };
}

function tenantName(tenant: { entityType: string; companyName: string | null; firstName: string | null; lastName: string | null } | null) {
  if (!tenant) return "\u2014";
  if (tenant.entityType === "PERSONNE_MORALE") return tenant.companyName ?? "\u2014";
  return `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "\u2014";
}

const _now = Date.now();

function daysUntil(date: Date) {
  return Math.ceil((new Date(date).getTime() - _now) / 86400000);
}

function daysOver(date: Date) {
  return Math.floor((_now - new Date(date).getTime()) / 86400000);
}

function fmt(v: number) {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(v);
}

// ─── Section header ───────────────────────────────────────────────────────────

function SectionLabel({ label, href, companies }: {
  label: string;
  href: string;
  companies: { id: string; name: string }[];
}) {
  const unique = [...new Map(companies.filter(Boolean).map(company => [company.id, company])).values()];
  const className = "text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1 pt-2 pb-1 flex items-center justify-between cursor-pointer hover:underline focus-visible:outline-primary";
  const title = <>{label}<span className="font-medium normal-case">{companies.length}</span></>;
  if (unique.length <= 1) {
    return <TaskLink href={href} societyId={unique[0]?.id} className={className}>{title}</TaskLink>;
  }
  return (
    <details>
      <summary className={className}>{title}<span aria-hidden="true">⌄</span></summary>
      <div className="rounded-lg bg-accent/30 p-2 text-sm">
        <p className="text-xs text-muted-foreground">Ouvrir pour une société</p>
        {unique.map(company => (
          <TaskLink key={company.id} href={href} societyId={company.id} className="block p-2 hover:underline">
            {company.name}
          </TaskLink>
        ))}
      </div>
    </details>
  );
}

// ─── Composant ────────────────────────────────────────────────────────────────

export async function TodayTasks({ societyId, societyIds }: { societyId?: string; societyIds?: string[] }) {
  const idParam = societyIds ?? societyId ?? "";
  if (!idParam || (Array.isArray(idParam) && idParam.length === 0)) return null;
  const { expiringDiagnostics, expiringLeases, overdueInvoices, pendingRevisions } = await getTodayTasks(idParam);

  // Le reste d'une facture et le solde de son compte sont deux mesures distinctes.
  const scopes = new Map<string, Set<string>>();
  for (const inv of overdueInvoices) {
    if (!inv.society?.id || !inv.tenantId) continue;
    const ids = scopes.get(inv.society.id) ?? new Set<string>();
    ids.add(inv.tenantId);
    scopes.set(inv.society.id, ids);
  }
  const balances = new Map(await Promise.all([...scopes].map(async ([id, ids]) =>
    [id, await computeTenantBalances(id, [...ids])] as const)));
  const reconcile = overdueInvoices.filter(inv =>
    (balances.get(inv.society?.id)?.get(inv.tenantId) ?? Infinity) <= 0);
  const overdue = overdueInvoices.filter(inv => !reconcile.includes(inv));

  const totalTasks = expiringDiagnostics.length + expiringLeases.length + overdueInvoices.length + pendingRevisions.length;

  if (totalTasks === 0) return null;

  return (
    <Card className="border-0 shadow-brand bg-card rounded-xl">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base font-semibold text-[var(--color-brand-deep)]">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-warning-soft">
            <CheckSquare className="h-4 w-4 text-warning" />
          </div>
          À traiter
          <span className="ml-auto inline-flex text-xs font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning">
            {totalTasks}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-0.5">

        {/* ── Impayés > 30j ── */}
        {[
          { rows: overdue, label: "Impayés anciens", href: "/relances", settled: false },
          { rows: reconcile, label: "Factures à rapprocher", href: "/facturation", settled: true },
        ].map(({ rows, label, href, settled }) => rows.length > 0 && (
          <div key={label} className="contents">
            <SectionLabel label={label} href={href} companies={rows.map(inv => inv.society)} />
            {rows.map((inv) => (
              <TaskLink societyId={inv.society?.id ?? societyId}
                key={inv.id}
                href={`/facturation/${inv.id}`}
                className="flex items-center gap-3 text-sm hover:bg-accent/30 rounded-lg p-2.5 -mx-1 transition-colors group"
              >
                <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${settled ? "bg-warning-soft text-warning" : "bg-danger-soft text-danger"}`}>
                  <AlertTriangle className="h-3.5 w-3.5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate text-foreground">{tenantName(inv.tenant ?? inv.lease?.tenant ?? null)}</p>
                  <p className="text-xs text-muted-foreground">
                    {inv.invoiceNumber} · {inv.remaining.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`inline-flex text-xs font-semibold px-2 py-0.5 rounded-full ${settled ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}>
                    {settled ? "Aucun solde dû" : `J+${daysOver(inv.dueDate)}`}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </TaskLink>
            ))}
          </div>
        ))}

        {/* ── Révisions à valider ── */}
        {pendingRevisions.length > 0 && (
          <>
            <SectionLabel label="Révisions à valider" href="/baux/revisions" companies={pendingRevisions.map(r => r.lease.society)} />
            {pendingRevisions.map((r) => {
              const days = daysUntil(r.effectiveDate);
              const isPast = days < 0;
              return (
                <TaskLink societyId={r.lease.society?.id ?? societyId}
                  key={r.id}
                  href={`/baux/${r.lease.id}?tab=loyer`}
                  className="flex items-center gap-3 text-sm hover:bg-accent/30 rounded-lg p-2.5 -mx-1 transition-colors group"
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-highlight-soft">
                    <TrendingUp className="h-3.5 w-3.5 text-highlight" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate text-foreground">{tenantName(r.lease.tenant)}</p>
                    <p className="text-xs text-muted-foreground">
                      Nouveau loyer : {fmt(r.newRentHT)} HT · {isPast ? "depuis le" : "le"} {new Date(r.effectiveDate).toLocaleDateString("fr-FR")}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`inline-flex text-xs font-semibold px-2 py-0.5 rounded-full ${isPast ? "bg-danger-soft text-danger" : "bg-highlight-soft text-highlight"}`}>
                      {isPast ? `J+${Math.abs(days)}` : `J-${days}`}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                  </div>
                </TaskLink>
              );
            })}
          </>
        )}

        {/* ── Baux à renouveler ── */}
        {expiringLeases.length > 0 && (
          <>
            <SectionLabel label="Baux à renouveler" href="/baux" companies={expiringLeases.map(l => l.society)} />
            {expiringLeases.map((l) => (
              <TaskLink societyId={l.society?.id ?? societyId}
                key={l.id}
                href={`/baux/${l.id}`}
                className="flex items-center gap-3 text-sm hover:bg-accent/30 rounded-lg p-2.5 -mx-1 transition-colors group"
              >
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <Calendar className="h-3.5 w-3.5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate text-foreground">{tenantName(l.tenant)}</p>
                  <p className="text-xs text-muted-foreground">
                    {l.lot?.building?.name ?? ""} · Lot {l.lot?.number} · Fin {new Date(l.endDate).toLocaleDateString("fr-FR")}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`inline-flex text-xs font-semibold px-2 py-0.5 rounded-full ${daysUntil(l.endDate) <= 30 ? "bg-warning-soft text-warning" : "bg-primary/10 text-primary"}`}>
                    J-{daysUntil(l.endDate)}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </TaskLink>
            ))}
          </>
        )}

        {/* ── Diagnostics ── */}
        {expiringDiagnostics.length > 0 && (
          <>
            <SectionLabel label="Diagnostics à renouveler" href="/patrimoine/immeubles" companies={expiringDiagnostics.map(d => d.building.society)} />
            {expiringDiagnostics.map((d) => (
              <TaskLink societyId={d.building.society?.id ?? societyId}
                key={d.id}
                href={`/patrimoine/immeubles/${d.building.id}`}
                className="flex items-center gap-3 text-sm hover:bg-accent/30 rounded-lg p-2.5 -mx-1 transition-colors group"
              >
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-warning-soft">
                  <FileWarning className="h-3.5 w-3.5 text-warning" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate text-foreground">Diagnostic {d.type}</p>
                  <p className="text-xs text-muted-foreground">{d.building.name} · dans {daysUntil(d.expiresAt!)} jour{daysUntil(d.expiresAt!) > 1 ? "s" : ""}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="inline-flex text-xs font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning">
                    J-{daysUntil(d.expiresAt!)}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </TaskLink>
            ))}
          </>
        )}

      </CardContent>
    </Card>
  );
}
