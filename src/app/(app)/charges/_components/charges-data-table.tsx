"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableColumn, type FilterOption } from "@/components/ui/data-table";
import { formatCurrency, formatDate } from "@/lib/utils";

interface ChargeRow {
  id: string;
  description: string;
  amount: number;
  date: Date;
  supplierName: string | null;
  isPaid: boolean;
  matched?:boolean;
  categoryName: string;
  nature: string;
  recoverable: number;
  source: string;
  canMerge: boolean;
  possibleDuplicate: boolean;
  buildingName: string;
}

interface Props {
  charges: ChargeRow[];
  total: number;
  page: number;
  pageSize: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  search?: string;
  activeFilters?: Record<string, string>;
  buildings: { id: string; name: string }[];
}

const columns: DataTableColumn<ChargeRow>[] = [
  {
    key: "date",
    label: "Date",
    sortable: true,
    className: "w-[90px]",
    render: (row) => (
      <span className="text-sm tabular-nums">{formatDate(row.date)}</span>
    ),
  },
  {
    key: "description",
    label: "Description",
    sortable: true,
    render: (row) => (
      <div className="min-w-0 overflow-hidden">
        {row.possibleDuplicate && <div className="mb-1 flex flex-wrap items-center gap-2">
          <Badge variant="warning">Doublon possible · {row.source}</Badge>
          {row.canMerge && <Link className="text-xs font-semibold text-primary underline underline-offset-2" onClick={e => e.stopPropagation()}
            href={`/charges/${row.id}/comparer`}>Comparer et fusionner</Link>}
        </div>}
        <p title={row.description} className="text-sm font-medium line-clamp-2 break-words">{row.description}</p>
        <p className="text-xs text-muted-foreground truncate">
          {row.categoryName}
          {row.supplierName && ` ${String.fromCharCode(183)} ${row.supplierName}`}
        </p>
      </div>
    ),
  },
  {
    key: "buildingName",
    label: "Immeuble",
    className: "w-[160px]",
    render: (row) => (
      <div className="break-words">
        <span className="text-sm text-muted-foreground">{row.buildingName}</span>
      </div>
    ),
  },
  {
    key: "nature",
    label: "Récupérable",
    align: "right",
    className: "w-[135px]",
    render: (row) => (
      <div className="text-sm tabular-nums">
        {formatCurrency(row.recoverable)}
        <p className="text-xs text-muted-foreground">
          {row.nature === "MIXTE" ? "Partielle" : row.nature === "PROPRIETAIRE" ? "Propriétaire" : "Intégrale"}
        </p>
      </div>
    ),
  },
  {
    key: "amount",
    label: "Montant",
    sortable: true,
    align: "right",
    className: "w-[110px]",
    render: (row) => (
      <span className="text-sm font-semibold tabular-nums">{formatCurrency(row.amount)}</span>
    ),
  },
  {
    key: "isPaid",
    label: "Fournisseur",
    align: "center",
    className: "w-[100px]",
    render: (row) => (
      <div><Badge variant={row.isPaid ? "success" : "destructive"}>
        {row.isPaid ? "Réglée" : "Non réglée"}
      </Badge>
      <Link href={"/charges/"+row.id+"#banque"} className="block text-xs mt-1 text-primary underline" onClick={e=>e.stopPropagation()}>{row.matched?"Rapprochée":"À rapprocher"}</Link></div>
    ),
  },
];

export function ChargesDataTable({
  charges,
  total,
  page,
  pageSize,
  sortBy,
  sortOrder,
  search,
  activeFilters,
  buildings,
}: Props) {
  const filters: FilterOption[] = [
    {
      key: "buildingId",
      label: "Immeuble",
      options: buildings.map((b) => ({ value: b.id, label: b.name })),
    },
    {
      key: "isPaid",
      label: "Paiement fournisseur",
      options: [
        { value: "true", label: "Réglées" },
        { value: "false", label: "Non réglées" },
      ],
    },
    {
      key: "nature",
      label: "Nature",
      options: [
        { value: "PROPRIETAIRE", label: "Propriétaire" },
        { value: "RECUPERABLE", label: "Récupérable" },
        { value: "MIXTE", label: "Mixte" },
      ],
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={charges}
      total={total}
      page={page}
      pageSize={pageSize}
      sortBy={sortBy}
      sortOrder={sortOrder}
      search={search}
      filters={filters}
      activeFilters={activeFilters}
      rowKey={(r) => r.id}
      rowHref={(r) => `/charges/${r.id}`}
      emptyMessage="Aucune charge trouvée"
      tableFixed
    />
  );
}