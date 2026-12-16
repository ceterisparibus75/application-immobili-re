"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Onglets accessibles (18/12/2026) : motif ARIA « tabs » — `tablist` / `tab` /
 * `tabpanel`, `aria-selected`, `aria-controls` ↔ `aria-labelledby`, un seul onglet
 * dans l'ordre de tabulation (`tabIndex` 0 sur l'onglet actif, -1 sur les autres),
 * flèches gauche/droite (et haut/bas), Origine et Fin déplacent le focus ET activent
 * l'onglet. `data-state="active" | "inactive"` sur l'onglet et le panneau pour le
 * style. Le panneau inactif est démonté (voir `FormTabList` pour un formulaire).
 */

interface TabsContextValue {
  value: string;
  onValueChange: (value: string) => void;
  baseId: string;
}

const TabsContext = React.createContext<TabsContextValue>({
  value: "",
  onValueChange: () => {},
  baseId: "tabs",
});

/** Identifiants reliant un onglet et son panneau (valeur nettoyée pour un `id` HTML). */
function tabIds(baseId: string, value: string) {
  const safe = value.replace(/[^A-Za-z0-9_-]/g, "_");
  return { tab: `${baseId}-tab-${safe}`, panel: `${baseId}-panel-${safe}` };
}

interface TabsProps {
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  className?: string;
  children: React.ReactNode;
}

function Tabs({ defaultValue = "", value, onValueChange, className, children }: TabsProps) {
  const [internalValue, setInternalValue] = React.useState(defaultValue);
  const baseId = `tabs${React.useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const current = value ?? internalValue;
  const handleChange = (v: string) => {
    setInternalValue(v);
    onValueChange?.(v);
  };
  return (
    <TabsContext.Provider value={{ value: current, onValueChange: handleChange, baseId }}>
      <div className={className}>{children}</div>
    </TabsContext.Provider>
  );
}

function TabsList({
  className,
  children,
  "aria-label": ariaLabel,
}: {
  className?: string;
  children: React.ReactNode;
  "aria-label"?: string;
}) {
  return (
    <div
      role="tablist"
      aria-orientation="horizontal"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground",
        className
      )}
    >
      {children}
    </div>
  );
}

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);
const PREVIOUS_KEYS = new Set(["ArrowLeft", "ArrowUp"]);

function TabsTrigger({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: React.ReactNode;
}) {
  const ctx = React.useContext(TabsContext);
  const isActive = ctx.value === value;
  const ids = tabIds(ctx.baseId, value);

  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    const list = event.currentTarget.closest('[role="tablist"]');
    if (!list) return;
    const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])'));
    const index = tabs.indexOf(event.currentTarget);
    if (index < 0) return;
    let target: number | null = null;
    if (NEXT_KEYS.has(event.key)) target = (index + 1) % tabs.length;
    else if (PREVIOUS_KEYS.has(event.key)) target = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = tabs.length - 1;
    if (target === null) return;
    event.preventDefault();
    const next = tabs[target];
    next?.focus();
    next?.click();
  }

  return (
    <button
      type="button"
      role="tab"
      id={ids.tab}
      aria-selected={isActive}
      aria-controls={ids.panel}
      tabIndex={isActive ? 0 : -1}
      data-state={isActive ? "active" : "inactive"}
      onClick={() => ctx.onValueChange(value)}
      onKeyDown={onKeyDown}
      className={cn(
        "inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
        isActive
          ? "bg-background text-foreground shadow"
          : "hover:bg-background/50 hover:text-foreground",
        className
      )}
    >
      {children}
    </button>
  );
}

function TabsContent({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: React.ReactNode;
}) {
  const ctx = React.useContext(TabsContext);
  if (ctx.value !== value) return null;
  const ids = tabIds(ctx.baseId, value);
  return (
    <div
      role="tabpanel"
      id={ids.panel}
      aria-labelledby={ids.tab}
      tabIndex={0}
      data-state="active"
      className={cn(
        "mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        className
      )}
    >
      {children}
    </div>
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
