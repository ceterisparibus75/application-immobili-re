"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Onglets d'un formulaire unique (un seul bouton d'enregistrement).
 *
 * Contrairement à `Tabs` (qui démonte les panneaux inactifs), tous les
 * panneaux restent montés et sont seulement masqués (`hidden`) : les champs
 * non contrôlés gardent leur saisie et restent envoyés avec le formulaire.
 * Un onglet qui contient une erreur porte une pastille rouge et l'annonce
 * aux lecteurs d'écran. Navigation clavier : flèches, Origine, Fin.
 */
export interface FormTab {
  id: string;
  label: string;
}

interface FormTabListProps {
  tabs: readonly FormTab[];
  active: string;
  onChange: (id: string) => void;
  /** Onglets contenant au moins une erreur de validation. */
  errorTabs?: readonly string[];
  /** Préfixe des identifiants (relie onglets et panneaux). */
  idPrefix: string;
  label: string;
}

export function formTabIds(idPrefix: string, tabId: string) {
  return { tab: `${idPrefix}-tab-${tabId}`, panel: `${idPrefix}-panel-${tabId}` };
}

export function FormTabList({ tabs, active, onChange, errorTabs = [], idPrefix, label }: FormTabListProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function focusTab(index: number) {
    const tab = tabs[(index + tabs.length) % tabs.length];
    if (!tab) return;
    onChange(tab.id);
    refs.current[tab.id]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowRight") { event.preventDefault(); focusTab(index + 1); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); focusTab(index - 1); }
    else if (event.key === "Home") { event.preventDefault(); focusTab(0); }
    else if (event.key === "End") { event.preventDefault(); focusTab(tabs.length - 1); }
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className="relative flex w-full gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-muted-foreground"
    >
      {tabs.map((tab, index) => {
        const ids = formTabIds(idPrefix, tab.id);
        const selected = tab.id === active;
        const hasError = errorTabs.includes(tab.id);
        return (
          <button
            key={tab.id}
            ref={(el) => { refs.current[tab.id] = el; }}
            id={ids.tab}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={ids.panel}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "bg-background text-foreground shadow" : "hover:bg-background/50 hover:text-foreground",
              hasError && "text-destructive",
            )}
          >
            {tab.label}
            {hasError && (
              <>
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-destructive" />
                <span className="sr-only"> (contient une erreur)</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function FormTabPanel({
  idPrefix,
  tabId,
  active,
  children,
  className,
}: {
  idPrefix: string;
  tabId: string;
  active: string;
  children: ReactNode;
  className?: string;
}) {
  const ids = formTabIds(idPrefix, tabId);
  return (
    <div
      id={ids.panel}
      role="tabpanel"
      aria-labelledby={ids.tab}
      hidden={tabId !== active}
      tabIndex={0}
      className={cn("focus-visible:outline-none", className)}
    >
      {children}
    </div>
  );
}

/** Préfixe stable pour relier onglets et panneaux. */
export function useFormTabsId(): string {
  return `form-tabs-${useId().replace(/:/g, "")}`;
}
