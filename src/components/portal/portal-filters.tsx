"use client";

import { useRef, useState } from "react";

type Entry = { date: string; text: string; tags: string[]; downloadable?: boolean };
const initial = { query: "", tag: "", period: "", order: "", onlyFiles: false };
const field = "block w-full min-w-0 min-h-11 rounded-md border bg-background px-2 text-base";
const normalize = (value: string) => value.toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function usePortalFilters<T>(items: T[], describe: (item: T) => Entry, label: string, monthly = false) {
  const [filters, set] = useState(initial);
  const search = useRef<HTMLInputElement>(null);
  const update = (patch: Partial<typeof initial>) => set(prev => ({ ...prev, ...patch }));
  const rows = items.map(item => {
    const entry = describe(item);
    const date = new Date(entry.date);
    const period = String(date.getFullYear()) + (monthly ? "-" + String(date.getMonth() + 1).padStart(2, "0") : "");
    return { ...entry, item, period, time: date.getTime() };
  });
  const periods = Array.from(new Set(rows.map(row => row.period))).sort().reverse();
  const tags = Array.from(new Set(rows.flatMap(row => row.tags))).sort((a, b) => a.localeCompare(b, "fr"));
  const words = normalize(filters.query).split(" ").filter(Boolean);
  const filtered = rows.filter(row => {
    if (filters.period && row.period !== filters.period) return false;
    if (filters.tag && !row.tags.includes(filters.tag)) return false;
    if (filters.onlyFiles && !row.downloadable) return false;
    if (!words.length) return true;
    const text = normalize([row.text, ...row.tags].join(" "));
    return words.every(word => text.includes(word));
  });
  if (filters.order) filtered.sort((a, b) => filters.order === "asc" ? a.time - b.time : b.time - a.time);
  const active = Boolean(filters.query || filters.period || filters.tag || filters.onlyFiles || filters.order);
  const controls = items.length > 0 && (
    <div className="min-w-0 space-y-2 p-3 text-sm">
      <details>
        <summary className="cursor-pointer py-3 font-medium">Rechercher et filtrer · {label}</summary>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          <label className="min-w-0">Recherche dans la liste
            <input ref={search} type="search" autoComplete="off" maxLength={100} className={field}
              value={filters.query} onChange={event => update({ query: event.target.value })}
              onKeyDown={event => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  update({ query: "" });
                }
              }} />
          </label>
          <label className="min-w-0">Catégorie ou état
            <select className={field} value={filters.tag} onChange={event => update({ tag: event.target.value })}>
              <option value="">Tous</option>
              {tags.map(tag => <option key={tag}>{tag}</option>)}
            </select>
          </label>
          <label className="min-w-0">{monthly ? "Mois de l’activité" : "Année · " + label}
            <select className={field} value={filters.period} onChange={event => update({ period: event.target.value })}>
              <option value="">Toutes les périodes</option>
              {periods.map(period => <option key={period} value={period}>{monthly ? period.split("-").reverse().join("/") : period}</option>)}
            </select>
          </label>
          <label className="min-w-0">Ordre des dates
            <select className={field} value={filters.order} onChange={event => update({ order: event.target.value })}>
              <option value="">Ordre initial</option>
              <option value="desc">Plus récent en premier</option>
              <option value="asc">Plus ancien en premier</option>
            </select>
          </label>
          {!monthly && rows.some(row => !row.downloadable) && <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={filters.onlyFiles} onChange={event => update({ onlyFiles: event.target.checked })} />
            Avec fichier uniquement
          </label>}
        </div>
      </details>
      <p role="status">{filtered.length ? "Résultats affichés · " + filtered.length + " sur " + items.length :
        "Aucun résultat dans cette liste. Modifiez les filtres."}</p>
      {active && <button type="button" className="min-h-11 underline" onClick={() => {
        set(initial);
        const panel = search.current?.closest("details");
        if (panel) panel.open = true;
        search.current?.focus();
      }}>Réinitialiser les filtres</button>}
    </div>
  );
  return { controls, visible: filtered.map(row => row.item) };
}
