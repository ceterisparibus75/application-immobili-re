"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { formatCurrency, formatDate } from "@/lib/utils";
import { fromCents, sumCents } from "@/lib/money-cents";
import { Button } from "@/components/ui/button";

export type HistoryEntry = {
  group: string;
  period: string;
  search: string;
  location: string;
  status: string;
  kind: string;
  file: boolean;
  remaining: number;
  overdue: boolean;
  due: string | null;
  card: ReactNode;
};

function normalize(text: string) {
  return text.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "")
    .replaceAll("œ", "oe").replaceAll("’", "'").trim();
}

function choices(values: string[]) {
  return [...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b,"fr",{numeric:true}));
}

function Criterion({ label, all, values, value, change }: {
  label: string; all: string; values: string[]; value: string; change: (value: string) => void;
}) {
  return (
    <label className="min-w-0 space-y-1 text-xs font-medium">
      <span>{label}</span>
      <NativeSelect aria-label={label} value={value} onChange={event => change(event.target.value)}
        options={[{ value: "", label: all }, ...values.map(text => ({value:text,label:text}))]} />
    </label>
  );
}

// Seuls les libellés de lignes déjà autorisées servent à l’index de lecture.
const defaults = {year:"",period:"",location:"",status:"",kind:"",pdf:"",balance:"",order:""};
type Key = keyof typeof defaults;
const total = (rows: HistoryEntry[]) => formatCurrency(fromCents(sumCents(rows.map(row => row.remaining))));

export function AccountHistory({ entries }: { entries: HistoryEntry[] }) {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(defaults);
  const input = useRef<HTMLInputElement>(null);
  const fields = useMemo(() => ({
    year: ["Année d’émission", "Toutes les années", [...new Set(entries.map(row => row.group.slice(0,4)))]],
    period: ["Mois d’émission", "Tous les mois", [...new Set(entries.filter(row => row.group.startsWith(filters.year)).map(row => row.period))]],
    location: ["Immeuble", "Tous les immeubles", choices(entries.map(row => row.location))],
    status: ["État de la pièce", "Tous les états", choices(entries.map(row => row.status))],
    kind: ["Type de pièce", "Toutes les pièces", choices(entries.map(row => row.kind))],
    pdf: ["Fichier PDF", "Tous les fichiers", ["Avec PDF", "Sans PDF"]],
    balance: ["Reste dû", "Toutes les pièces", ["Avec reste dû", "Échéance dépassée", "Échéance à venir"]],
    order: ["Ordre des périodes", "Plus récentes en premier", ["Plus anciennes en premier"]],
  } satisfies Record<Key, [string,string,string[]]>), [entries, filters.year]);
  const keys = Object.keys(fields) as Key[];
  const active = keys.filter(key => filters[key]);
  function change(key: Key, value: string) {
    setFilters(current => ({ ...current, [key]: value, ...(key === "year" ? {period:""} : {}) }));
  }
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const { year, period, location, status, kind, pdf, balance, order } = filters;
  const shown = entries.filter(row => {
    if (!row.group.startsWith(year) || (period && period !== row.period) ||
        (location && location !== row.location) || (status && status !== row.status) ||
        (pdf && (pdf === "Avec PDF") !== row.file) || (kind && kind !== row.kind) ||
        (balance && !row.remaining) || (balance === "Échéance dépassée" && !row.overdue) ||
        (balance === "Échéance à venir" && (!row.due || row.overdue))) return false;
    const haystack = normalize([row.search,row.location,row.period,row.status,row.kind].join(" "));
    return words.every(word => haystack.includes(word));
  });
  const groups = new Map<string, HistoryEntry[]>();
  for (const row of shown) {
    const list = groups.get(row.group) ?? [];
    list.push(row);
    groups.set(row.group,list);
  }
  const blocks = Array.from(groups.values());
  if (order) blocks.reverse();
  const due = shown.filter(row => row.remaining > 0);
  const overdue = due.filter(row => row.overdue);
  const next = due.flatMap(row => row.due && !row.overdue ? [row.due] : []).sort()[0];
  function reset() {
    setQuery("");
    setFilters(defaults);
    input.current?.focus();
  }
  return (
    <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
      <div className="space-y-3 rounded-xl border bg-card p-3">
        <Input type="search" ref={input} value={query} aria-label="Rechercher dans cet historique"
          placeholder="Référence, immeuble, mois…"
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); setQuery(""); } }} />
        <details>
          <summary className="cursor-pointer text-sm font-medium text-primary">Filtrer et trier</summary>
          <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {keys.map(key => <Criterion key={key} label={fields[key][0]} all={fields[key][1]}
              values={fields[key][2]} value={filters[key]} change={value => change(key,value)} />)}
          </div>
        </details>
        {active.length > 0 && <div className="flex flex-wrap gap-2">
          {active.map(key => <button key={key} type="button" className="max-w-full rounded-lg border px-2 py-1 text-left text-xs"
            aria-label={"Retirer " + fields[key][0] + " " + filters[key]}
            onClick={() => { change(key,""); input.current?.focus(); }}>
            {filters[key]} <span aria-hidden="true">×</span>
          </button>)}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            {shown.length} sur {entries.length} {entries.length > 1 ? "pièces" : "pièce"}
            {shown.length > 0 && " · " + due.length + " avec reste dû"}
          </p>
          {(query || active.length > 0) && <Button variant="outline" type="button" size="sm" onClick={reset}>Réinitialiser</Button>}
        </div>
        {due.length > 0 && <div className="space-y-1 rounded-lg bg-muted p-3 text-sm">
          <p className="font-semibold">Reste dû des pièces affichées {total(due)}</p>
          {overdue.length > 0 && <p>Dont échéances dépassées {total(overdue)}</p>}
          {next && <p>Prochaine échéance affichée le <time dateTime={next}>{formatDate(new Date(next))}</time></p>}
          <p className="text-xs text-muted-foreground">Ce sous-total se limite aux pièces visibles sur 24 mois. Le solde global figure au tableau de bord.</p>
        </div>}
      </div>
      {!shown.length && <p className="rounded-lg border p-4 text-sm">Aucun résultat pour ces critères. Retirez un filtre ou réinitialisez la liste.</p>}
      {blocks.map(rows => (
        <section key={rows[0].group} className="min-w-0 space-y-3">
          <h2 className="text-lg font-semibold">{rows[0].period}</h2>
          {rows.some(row => row.remaining > 0) && <p className="text-sm text-muted-foreground">
            Reste dû pour ce mois d’émission {total(rows)}
          </p>}
          {rows.map(row => row.card)}
        </section>
      ))}
    </div>
  );
}
