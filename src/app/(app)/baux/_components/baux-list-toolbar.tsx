"use client";

import {
  ListSearch,
  ListSelectFilter,
  ListSortSelect,
  ListToolbar,
  type ListSelectOption,
} from "@/components/lists/list-toolbar";
import { LEASE_STATUS_LABELS } from "@/lib/labels/lease-status";
import { LEASE_SORT_OPTIONS, LEASE_TYPE_LABELS } from "@/lib/lists/lease-list";

const STATUS_OPTIONS: ListSelectOption[] = Object.entries(LEASE_STATUS_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const TYPE_OPTIONS: ListSelectOption[] = Object.entries(LEASE_TYPE_LABELS)
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, "fr"));

export function BauxListToolbar({
  current,
  buildings,
}: {
  current: Record<string, string>;
  buildings: ListSelectOption[];
}) {
  return (
    <ListToolbar current={current} label="Rechercher et filtrer les baux">
      <ListSearch label="Rechercher un bail" placeholder="Locataire, lot, immeuble, ville, n° de bail…" />
      <ListSelectFilter paramKey="statut" label="Statut" allLabel="Tous les statuts" options={STATUS_OPTIONS} />
      {buildings.length > 0 && (
        <ListSelectFilter paramKey="immeuble" label="Immeuble" allLabel="Tous les immeubles" options={buildings} />
      )}
      <ListSelectFilter paramKey="type" label="Type de bail" allLabel="Tous les types" options={TYPE_OPTIONS} />
      <ListSortSelect options={[...LEASE_SORT_OPTIONS]} defaultSort="defaut" defaultOrder="asc" />
    </ListToolbar>
  );
}
