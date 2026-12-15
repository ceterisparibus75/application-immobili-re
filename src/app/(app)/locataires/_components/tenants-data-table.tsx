"use client";

import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  ListSearch,
  ListSelectFilter,
  ListSortSelect,
  ListToolbar,
  useListHref,
  type ListSelectOption,
} from "@/components/lists/list-toolbar";
import { TENANT_SORT_OPTIONS } from "@/lib/lists/tenant-list";
import { AlertTriangle, Building2, CheckCircle2, ClipboardCheck, User } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";

export type TenantGroupBy = "none" | "building" | "risk" | "dossier" | "insurance";

interface TenantRow {
  id: string;
  entityType: string;
  name: string;
  email: string | null;
  phone: string | null;
  dossier: {
    status: "complete" | "missing" | "critical";
    label: string;
    missing: string[];
    variant: "success" | "warning" | "destructive";
  };
  insurance: { label: string; variant: "success" | "warning" | "destructive" | "secondary" };
  riskVariant: "success" | "warning" | "destructive";
  riskLabel: string;
  totalRent: number;
  balance: number;
  _count: { leases: number };
  isActive: boolean;
  buildingId: string | null;
  buildingName: string | null;
  buildingAddress: string | null;
  lotLabel: string | null;
  entryDate: string | null;
  entryDateLabel: string | null;
  portal: {
    isActive: boolean;
    invitedAt: string;
    invitedAtLabel: string | null;
    lastLoginAt: string | null;
    lastLoginAtLabel: string | null;
    daysSinceLastLogin: number | null;
    activationPending: boolean;
  } | null;
}

interface Props {
  tenants: TenantRow[];
  total: number;
  page: number;
  pageSize: number;
  /** Paramètres d'URL courants (recherche, filtres, tri, page). */
  current: Record<string, string>;
  groupBy?: TenantGroupBy;
}

const GROUP_OPTIONS: { value: TenantGroupBy; label: string }[] = [
  { value: "none", label: "Aucun" },
  { value: "building", label: "Immeuble" },
  { value: "risk", label: "Risque" },
  { value: "dossier", label: "Dossier" },
  { value: "insurance", label: "Assurance" },
];

const RISK_ORDER: Record<TenantRow["riskVariant"], number> = {
  destructive: 0,
  warning: 1,
  success: 2,
};

const DOSSIER_ORDER: Record<TenantRow["dossier"]["status"], number> = {
  critical: 0,
  missing: 1,
  complete: 2,
};

function compareText(a?: string | null, b?: string | null) {
  return (a ?? "").localeCompare(b ?? "", "fr", { sensitivity: "base" });
}

function portalStatus(row: TenantRow): {
  label: string;
  detail: string;
  variant: "success" | "warning" | "destructive" | "secondary";
} {
  if (!row.portal || !row.portal.isActive) {
    return { label: "Sans accès", detail: "Portail non activé", variant: "secondary" };
  }
  if (row.portal.activationPending) {
    return {
      label: "Invitation en attente",
      detail: row.portal.invitedAtLabel ? `Invitée le ${row.portal.invitedAtLabel}` : "Code d'activation envoyé",
      variant: "warning",
    };
  }
  if (!row.portal.lastLoginAt) {
    return { label: "Jamais connecté", detail: "Accès actif", variant: "warning" };
  }
  if ((row.portal.daysSinceLastLogin ?? 0) >= 90) {
    return { label: "Inactif 90j", detail: `Dernière connexion ${row.portal.lastLoginAtLabel}`, variant: "destructive" };
  }
  if ((row.portal.daysSinceLastLogin ?? 0) >= 30) {
    return { label: "Inactif 30j", detail: `Dernière connexion ${row.portal.lastLoginAtLabel}`, variant: "warning" };
  }
  return { label: "Accès actif", detail: `Dernière connexion ${row.portal.lastLoginAtLabel}`, variant: "success" };
}

/**
 * L'ordre vient du serveur (tri d'URL appliqué en base, toutes pages) ; seul
 * le regroupement d'affichage réordonne la page, de façon stable.
 */
function sortTenants(tenants: TenantRow[], groupBy: TenantGroupBy) {
  if (groupBy === "none") return tenants;
  return [...tenants].sort((a, b) => compareGroup(a, b, groupBy));
}

function compareGroup(a: TenantRow, b: TenantRow, groupBy: TenantGroupBy) {
  switch (groupBy) {
    case "building":
      return compareText(a.buildingName ?? "zzz", b.buildingName ?? "zzz");
    case "risk":
      return RISK_ORDER[a.riskVariant] - RISK_ORDER[b.riskVariant];
    case "dossier":
      return DOSSIER_ORDER[a.dossier.status] - DOSSIER_ORDER[b.dossier.status];
    case "insurance":
      return compareText(a.insurance.label, b.insurance.label);
    case "none":
    default:
      return 0;
  }
}

function buildColumns(groupBy: TenantGroupBy): DataTableColumn<TenantRow>[] {
  return [
  {
    key: "name",
    label: "Locataire",
    render: (row) => (
      <Link href={`/locataires/${row.id}`} className="flex items-center gap-2.5 min-w-0 hover:opacity-80" onClick={(e) => e.stopPropagation()}>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          {row.entityType === "PERSONNE_MORALE" ? (
            <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
          ) : (
            <User className="h-3.5 w-3.5 text-muted-foreground" />
          )}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{row.name}</p>
          <p className="text-xs text-muted-foreground truncate">{row.email}</p>
        </div>
      </Link>
    ),
  },
  ...(groupBy === "building"
    ? []
    : [
        {
          key: "building",
          label: "Immeuble",
          render: (row) => (
            <div className="max-w-[260px]">
              <p className="text-sm font-medium truncate">{row.buildingName ?? "Sans bail actif"}</p>
              {row.buildingAddress && (
                <p className="text-xs text-muted-foreground truncate">{row.buildingAddress}</p>
              )}
            </div>
          ),
        } satisfies DataTableColumn<TenantRow>,
      ]),
  {
    key: "lot",
    label: "Lot / Bail",
    render: (row) => (
      <div className="max-w-[170px]">
        <p className="text-sm font-medium truncate">{row.lotLabel ?? "—"}</p>
        <p className="text-xs text-muted-foreground">
          {row.entryDateLabel ? `Entrée ${row.entryDateLabel}` : "Date d'entrée —"}
        </p>
      </div>
    ),
  },
  {
    key: "dossier",
    label: "Dossier",
    render: (row) => {
      const Icon = row.dossier.status === "complete"
        ? CheckCircle2
        : row.dossier.status === "critical"
          ? AlertTriangle
          : ClipboardCheck;
      const preview = row.dossier.missing.slice(0, 3).join(", ");
      return (
        <Link
          href={`/locataires/${row.id}/modifier`}
          className="inline-flex max-w-[210px] flex-col items-start gap-1 hover:opacity-80"
          onClick={(e) => e.stopPropagation()}
          title={row.dossier.missing.length > 0 ? row.dossier.missing.join(", ") : "Dossier complet"}
        >
          <Badge variant={row.dossier.variant} className="gap-1 text-[11px]">
            <Icon className="h-3 w-3" />
            {row.dossier.label}
          </Badge>
          {preview && (
            <span className="block max-w-full truncate text-xs text-muted-foreground">
              {preview}
            </span>
          )}
        </Link>
      );
    },
  },
  {
    key: "portal",
    label: "Portail",
    render: (row) => {
      const status = portalStatus(row);
      return (
        <div className="max-w-[190px]">
          <Badge variant={status.variant} className="text-[11px]">
            {status.label}
          </Badge>
          <p className="mt-1 truncate text-xs text-muted-foreground">{status.detail}</p>
        </div>
      );
    },
  },
  {
    key: "insurance",
    label: "Assurance",
    align: "center",
    render: (row) => (
      <Badge variant={row.insurance.variant} className="text-[11px]">
        {row.insurance.label}
      </Badge>
    ),
  },
  {
    key: "riskIndicator",
    label: "Risque",
    align: "center",
    render: (row) => (
      <Badge variant={row.riskVariant} className="text-[11px]">
        {row.riskLabel}
      </Badge>
    ),
  },
  {
    key: "totalRent",
    label: "Loyer HT",
    align: "right",
    render: (row) =>
      row.totalRent > 0 ? (
        <span className="text-sm font-semibold tabular-nums">
          {row.totalRent.toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  {
    key: "balance",
    label: "Solde",
    align: "right",
    render: (row) => {
      if (row.balance === 0) {
        return <span className="text-sm text-muted-foreground tabular-nums">0,00 €</span>;
      }
      const isDebt = row.balance > 0;
      return (
        <span className={`text-sm font-semibold tabular-nums ${isDebt ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}>
          {isDebt ? "+" : ""}{row.balance.toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €
        </span>
      );
    },
  },
  ];
}

const FILTERS: { key: string; label: string; allLabel: string; options: ListSelectOption[] }[] = [
  {
    key: "statut",
    allLabel: "Tous les statuts",
    label: "Statut",
    options: [
      { value: "active", label: "Actifs" },
      { value: "inactive", label: "Inactifs" },
    ],
  },
  {
    key: "dossier",
    label: "Dossier",
    allLabel: "Tous les dossiers",
    options: [
      { value: "complete", label: "Complets" },
      { value: "missing", label: "À compléter" },
      { value: "critical", label: "Critiques" },
    ],
  },
  {
    key: "type",
    label: "Type",
    allLabel: "Tous les types",
    options: [
      { value: "PERSONNE_PHYSIQUE", label: "Particulier" },
      { value: "PERSONNE_MORALE", label: "Société" },
    ],
  },
  {
    key: "portail",
    label: "Portail",
    allLabel: "Tous les accès",
    options: [
      { value: "active", label: "Accès activé" },
      { value: "no_access", label: "Sans accès" },
      { value: "pending", label: "Invitation en attente" },
      { value: "never_connected", label: "Jamais connecté" },
      { value: "recent", label: "Connecté récemment" },
      { value: "inactive_30", label: "Inactif 30 jours" },
      { value: "inactive_90", label: "Inactif 90 jours" },
    ],
  },
];

export function TenantsDataTable({
  tenants,
  total,
  page,
  pageSize,
  current,
  groupBy = "none",
}: Props) {
  const columns = useMemo(() => buildColumns(groupBy), [groupBy]);
  const sortedTenants = useMemo(() => sortTenants(tenants, groupBy), [tenants, groupBy]);
  const { navigate } = useListHref(current);

  return (
    <div className="space-y-3">
      <ListToolbar current={current} viewKeys={["groupBy"]} label="Rechercher et filtrer les locataires">
        <ListSearch label="Rechercher un locataire" placeholder="Nom, raison sociale, email…" />
        {FILTERS.map((filter) => (
          <ListSelectFilter
            key={filter.key}
            paramKey={filter.key}
            label={filter.label}
            allLabel={filter.allLabel}
            options={filter.options}
          />
        ))}
        <ListSortSelect options={[...TENANT_SORT_OPTIONS]} defaultSort="nom" defaultOrder="asc" />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Regrouper la page par
          <select
            value={groupBy}
            onChange={(e) => navigate({ groupBy: e.target.value === "none" ? null : e.target.value }, { resetPage: false })}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {GROUP_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </ListToolbar>

      <DataTable
        columns={columns}
        data={sortedTenants}
        total={total}
        page={page}
        pageSize={pageSize}
        hideToolbar
        hidePagination
        rowKey={(r) => r.id}
        rowHref={(r) => `/locataires/${r.id}`}
        emptyMessage="Aucun locataire trouvé"
        groupBy={groupBy === "none" ? undefined : (row) => {
          if (groupBy === "building") {
            return {
              key: row.buildingId ?? "no-building",
              label: row.buildingName ?? "Sans bail actif",
              sublabel: row.buildingAddress ?? undefined,
              icon: <Building2 className="h-4 w-4 text-primary shrink-0" />,
            };
          }
          if (groupBy === "risk") {
            return {
              key: row.riskVariant,
              label: row.riskLabel,
              icon: <AlertTriangle className="h-4 w-4 text-primary shrink-0" />,
            };
          }
          if (groupBy === "dossier") {
            return {
              key: row.dossier.status,
              label: row.dossier.status === "complete" ? "Dossiers complets" : row.dossier.status === "critical" ? "Dossiers critiques" : "Dossiers à compléter",
              icon: <ClipboardCheck className="h-4 w-4 text-primary shrink-0" />,
            };
          }
          return {
            key: row.insurance.label,
            label: row.insurance.label,
            icon: <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />,
          };
        }}
      />
    </div>
  );
}
