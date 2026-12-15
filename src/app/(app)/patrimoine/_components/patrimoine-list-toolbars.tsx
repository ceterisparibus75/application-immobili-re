"use client";

import {
  ListSearch,
  ListSelectFilter,
  ListSortSelect,
  ListToolbar,
  type ListSelectOption,
} from "@/components/lists/list-toolbar";
import { BUILDING_SORT_OPTIONS, BUILDING_TYPE_LABELS } from "@/lib/lists/building-list";
import { LOT_SORT_OPTIONS, LOT_STATUS_LABELS, LOT_TYPE_LABELS } from "@/lib/lists/lot-list";

function options(labels: Record<string, string>): ListSelectOption[] {
  return Object.entries(labels)
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "fr"));
}

export function BuildingsListToolbar({ current, cities }: { current: Record<string, string>; cities: string[] }) {
  return (
    <ListToolbar current={current} label="Rechercher et filtrer les immeubles">
      <ListSearch label="Rechercher un immeuble" placeholder="Nom, adresse, ville, code postal…" />
      <ListSelectFilter paramKey="type" label="Type" allLabel="Tous les types" options={options(BUILDING_TYPE_LABELS)} />
      {cities.length > 1 && (
        <ListSelectFilter
          paramKey="ville"
          label="Ville"
          allLabel="Toutes les villes"
          options={cities.map((city) => ({ value: city, label: city }))}
        />
      )}
      <ListSortSelect options={[...BUILDING_SORT_OPTIONS]} defaultSort="nom" defaultOrder="asc" />
    </ListToolbar>
  );
}

export function LotsListToolbar({
  current,
  buildings,
}: {
  current: Record<string, string>;
  buildings: ListSelectOption[];
}) {
  return (
    <ListToolbar current={current} label="Rechercher et filtrer les lots">
      <ListSearch label="Rechercher un lot" placeholder="N° de lot, étage, immeuble, adresse, ville…" />
      <ListSelectFilter paramKey="statut" label="Statut" allLabel="Tous les statuts" options={options(LOT_STATUS_LABELS)} />
      <ListSelectFilter paramKey="type" label="Type" allLabel="Tous les types" options={options(LOT_TYPE_LABELS)} />
      {buildings.length > 0 && (
        <ListSelectFilter paramKey="immeuble" label="Immeuble" allLabel="Tous les immeubles" options={buildings} />
      )}
      <ListSortSelect options={[...LOT_SORT_OPTIONS]} defaultSort="immeuble" defaultOrder="asc" />
    </ListToolbar>
  );
}
