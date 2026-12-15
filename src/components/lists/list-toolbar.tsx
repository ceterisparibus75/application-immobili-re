"use client";

/**
 * Barre de recherche et de filtres des listes paginées côté serveur.
 *
 * Chaque changement réécrit l'adresse (router.push) : les autres paramètres
 * sont conservés, la page revient à 1, l'adresse est partageable et le
 * bouton « retour » du navigateur restaure la vue précédente. La recherche
 * libre attend une courte pause de frappe (400 ms) avant de naviguer.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { FilterX, Loader2, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { buildListHref, hasActiveListFilters } from "@/lib/list-query";

type Updates = Record<string, string | null | undefined>;

interface ListNavigation {
  current: Record<string, string>;
  navigate: (updates: Updates, options?: { resetPage?: boolean }) => void;
  isPending: boolean;
}

const ListNavigationContext = createContext<ListNavigation | null>(null);

function useListNavigation(): ListNavigation {
  const value = useContext(ListNavigationContext);
  if (!value) throw new Error("Les filtres de liste doivent être placés dans <ListToolbar>.");
  return value;
}

/** Hook autonome (sans barre) : navigation d'une liste depuis un autre composant client. */
export function useListHref(current: Record<string, string>) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  const navigate = useCallback(
    (updates: Updates, options?: { resetPage?: boolean }) => {
      const href = buildListHref(pathname, current, {
        ...updates,
        ...((options?.resetPage ?? true) ? { page: null } : {}),
      });
      startTransition(() => router.push(href, { scroll: false }));
    },
    [current, pathname, router],
  );
  return { navigate, isPending };
}

export function ListToolbar({
  current,
  children,
  className,
  label = "Rechercher et filtrer",
  /** Paramètres de vue à ne pas compter comme filtres (ex. tab, groupBy). */
  viewKeys = [],
  /** Paramètres effacés par « Réinitialiser » en plus des filtres. */
  showReset = true,
}: {
  current: Record<string, string>;
  children: ReactNode;
  className?: string;
  label?: string;
  viewKeys?: string[];
  showReset?: boolean;
}) {
  const { navigate, isPending } = useListHref(current);
  const value = useMemo(() => ({ current, navigate, isPending }), [current, navigate, isPending]);
  const active = hasActiveListFilters(current, viewKeys);

  const reset = () => {
    const updates: Updates = {};
    for (const key of Object.keys(current)) {
      if (!viewKeys.includes(key) && key !== "taille" && key !== "tri" && key !== "ordre") {
        updates[key] = null;
      }
    }
    navigate(updates);
  };

  return (
    <ListNavigationContext.Provider value={value}>
      <div
        role="search"
        aria-label={label}
        aria-busy={isPending}
        className={cn("flex flex-wrap items-end gap-2", className)}
      >
        {children}
        {showReset && active && (
          <Button type="button" variant="ghost" size="sm" className="h-9" onClick={reset}>
            <FilterX className="size-4" aria-hidden="true" />
            Réinitialiser
          </Button>
        )}
        {isPending && (
          <span className="inline-flex h-9 items-center gap-1 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            Chargement…
          </span>
        )}
      </div>
    </ListNavigationContext.Provider>
  );
}

const SEARCH_DEBOUNCE_MS = 400;

export function ListSearch({
  paramKey = "q",
  label = "Rechercher",
  placeholder = "Rechercher…",
  className,
}: {
  paramKey?: string;
  label?: string;
  placeholder?: string;
  className?: string;
}) {
  const { current, navigate } = useListNavigation();
  const urlValue = current[paramKey] ?? "";
  const [value, setValue] = useState(urlValue);
  // Valeur d'URL déjà reflétée dans le champ : si l'URL change sans frappe
  // (retour arrière, réinitialisation), le champ est resynchronisé.
  const [syncedUrlValue, setSyncedUrlValue] = useState(urlValue);
  if (urlValue !== syncedUrlValue) {
    setSyncedUrlValue(urlValue);
    setValue(urlValue);
  }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inputId = useId();

  useEffect(() => () => clearTimeout(timer.current), []);

  const commit = (next: string) => {
    clearTimeout(timer.current);
    if (next.trim() === urlValue.trim()) return;
    navigate({ [paramKey]: next.trim() || null });
  };

  return (
    <div className={cn("relative min-w-[14rem] flex-1", className)}>
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        id={inputId}
        type="search"
        value={value}
        placeholder={placeholder}
        className="h-9 pl-9"
        maxLength={100}
        onChange={(event) => {
          const next = event.target.value;
          setValue(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => commit(next), SEARCH_DEBOUNCE_MS);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(value);
          }
        }}
      />
    </div>
  );
}

export interface ListSelectOption {
  value: string;
  label: string;
}

const selectClass =
  "h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function ListSelectFilter({
  paramKey,
  label,
  allLabel,
  options,
  className,
}: {
  paramKey: string;
  label: string;
  /** Libellé de l'option « tous » (aucun filtre). */
  allLabel: string;
  options: ListSelectOption[];
  className?: string;
}) {
  const { current, navigate } = useListNavigation();
  const id = useId();
  const value = current[paramKey] ?? "";
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        value={options.some((o) => o.value === value) ? value : ""}
        onChange={(event) => navigate({ [paramKey]: event.target.value || null })}
        className={cn(selectClass, className)}
      >
        <option value="">{allLabel}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ListDateFilter({
  paramKey,
  label,
  className,
}: {
  paramKey: string;
  label: string;
  className?: string;
}) {
  const { current, navigate } = useListNavigation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <Input
        id={id}
        type="date"
        // Clé = valeur d'URL : le champ se resynchronise au retour arrière.
        key={current[paramKey] ?? ""}
        defaultValue={current[paramKey] ?? ""}
        className={cn("h-9 w-[10.5rem]", className)}
        onChange={(event) => {
          const next = event.target.value;
          // Saisie clavier partielle : on attend une date complète.
          if (next === "" || /^\d{4}-\d{2}-\d{2}$/.test(next)) navigate({ [paramKey]: next || null });
        }}
      />
    </div>
  );
}

export interface ListSortOption {
  /** Clé de tri (paramètre « tri »). */
  sort: string;
  order: "asc" | "desc";
  label: string;
}

export function ListSortSelect({
  options,
  defaultSort,
  defaultOrder,
  label = "Trier par",
}: {
  options: ListSortOption[];
  defaultSort: string;
  defaultOrder: "asc" | "desc";
  label?: string;
}) {
  const { current, navigate } = useListNavigation();
  const id = useId();
  const sort = current.tri ?? defaultSort;
  const matchingOrder = options.find((o) => o.sort === sort && (!current.ordre || o.order === current.ordre));
  const order = current.ordre ?? matchingOrder?.order ?? defaultOrder;
  const value = `${sort}:${order}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          const [nextSort, nextOrder] = event.target.value.split(":");
          const isDefault = nextSort === defaultSort && nextOrder === defaultOrder;
          navigate({ tri: isDefault ? null : nextSort, ordre: isDefault ? null : nextOrder });
        }}
        className={selectClass}
      >
        {!options.some((o) => `${o.sort}:${o.order}` === value) && <option value={value}>Personnalisé</option>}
        {options.map((option) => (
          <option key={`${option.sort}:${option.order}`} value={`${option.sort}:${option.order}`}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Raccourci de période : écrit les deux bornes « du » / « au » d'un coup. */
export function ListPeriodPresets({
  fromKey = "du",
  toKey = "au",
  label = "Période",
  presets,
}: {
  fromKey?: string;
  toKey?: string;
  label?: string;
  presets: { label: string; from: string; to: string }[];
}) {
  const { current, navigate } = useListNavigation();
  const id = useId();
  const active = presets.find((p) => p.from === current[fromKey] && p.to === current[toKey]);
  const hasCustom = !active && (current[fromKey] || current[toKey]);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        className={selectClass}
        value={active ? `${active.from}|${active.to}` : hasCustom ? "custom" : ""}
        onChange={(event) => {
          const raw = event.target.value;
          if (raw === "custom") return;
          if (!raw) {
            navigate({ [fromKey]: null, [toKey]: null });
            return;
          }
          const [from, to] = raw.split("|");
          navigate({ [fromKey]: from, [toKey]: to });
        }}
      >
        <option value="">Toutes les périodes</option>
        {presets.map((preset) => (
          <option key={preset.label} value={`${preset.from}|${preset.to}`}>
            {preset.label}
          </option>
        ))}
        {hasCustom && <option value="custom">Dates choisies</option>}
      </select>
    </div>
  );
}
