"use client";

import { useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { planSchema, type Entity, type Scope } from "@/lib/treasury/model";
import { SocietySwitchLink } from "../../proprietaire/_components/society-switch-link";

type Visit = {
  userId: string;
  sourceId: string;
  loanId: string;
  scope: Scope;
  weekly: boolean;
  stress: boolean;
  deadlineFilter: string;
  direction?: string;
  nature?: string;
  search?: string;
  minimum?: string;
  order?: string;
  limit: number;
  drafts: Pick<Entity, "id" | "plan" | "version">[];
};

// Une seule visite en mémoire dans l’onglet. Ni soldes ni hypothèses dans l’URL.
let visit: (Visit & { key: string }) | undefined;

export function rememberForecast(value: Visit) {
  visit = { ...value, key: crypto.randomUUID() };
  try {
    sessionStorage.setItem(visitKey, JSON.stringify(visit));
  } catch {
    clearVisit();
  }
  return visit.key;
}

export function resumeForecast(initial: Entity[], userId: string, sourceId: string, key?: string) {
  if (!key) return null;
  if (visit?.key !== key) return reloadView(initial, userId, sourceId, key, visitKey);
  const saved = visit;
  if (!saved || saved.userId !== userId || saved.sourceId !== sourceId || saved.key !== key) return null;
  return applyView(initial, saved);
}

const storageKey = "mygestia:previsionnel:v1";
const visitKey = storageKey + ":pret";
export function clearVisit() {
  try { sessionStorage.removeItem(visitKey); } catch { /* Stockage désactivé. */ }
}

const optionalId = z.string().optional();
const snapshot = z.object({
  userId: z.string(), sourceId: z.string(), key: optionalId,
  scope: z.object({ entity: optionalId, bank: optionalId, account: optionalId, building: optionalId }),
  weekly: z.boolean(), stress: z.boolean(), deadlineFilter: z.enum(["all", "week", "overdue", "today", "month"]),
  direction: z.enum(["all", "in", "out"]).optional(),
  nature: z.enum(["all", "loan", "rent", "works", "charge", "tax", "principal", "interest", "insurance"]).optional(),
  minimum: z.string().max(14).optional(),
  order: z.enum(["date","latest","amount"]).optional(),
  search: z.string().max(120).optional(),
  limit: z.number().int().positive(),
  drafts: z.array(z.object({ id: z.string(), version: z.number().int(), plan: z.unknown() })),
});

const storedVisit = snapshot.extend({ loanId: z.string(), key: z.string().uuid() });
function readVisit() {
  try {
    return storedVisit.parse(JSON.parse(sessionStorage.getItem(visitKey) ?? "null"));
  } catch {
    return null;
  }
}

type View = Omit<Visit, "loanId">;

export function clearView() {
  try { sessionStorage.removeItem(storageKey); } catch { /* Stockage désactivé. */ }
}

export function storeView(view: View, key?: string) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ ...view, key }));
    return true;
  } catch {
    clearView();
    return false;
  }
}

export function reloadView(initial: Entity[], userId: string, sourceId: string, key?: string, storage = storageKey) {
  try {
    const raw = sessionStorage.getItem(storage);
    if (!raw) return null;
    const saved = snapshot.parse(JSON.parse(raw));
    if (saved.userId !== userId || saved.sourceId !== sourceId || saved.key !== key) return null;
    const drafts = saved.drafts.flatMap(d => {
      const plan = planSchema.safeParse(d.plan);
      return plan.success ? [{ ...d, plan: plan.data }] : [];
    });
    return applyView(initial, { ...saved, drafts }, saved.drafts.length);
  } catch {
    return null;
  }
}

function applyView(initial: Entity[], saved: View, expected = saved.drafts.length) {
  const scope = { ...saved.scope };
  const selected = initial.filter(e => !scope.entity || e.id === scope.entity);
  if (!selected.length) return null;
  const accounts = selected.flatMap(e => e.accounts);
  let changed = false;
  if (scope.bank && !accounts.some(a => a.bank === scope.bank)) {
    delete scope.bank;
    changed = true;
  }
  if (scope.account && !accounts.some(a => a.id === scope.account && (!scope.bank || a.bank === scope.bank))) {
    delete scope.account;
    changed = true;
  }
  if (scope.building && !selected.some(e => e.buildings.some(b => b.id === scope.building))) {
    delete scope.building;
    changed = true;
  }
  let restored = 0;
  const entities = initial.map(e => {
    const draft = saved.drafts.find(d => d.id === e.id && d.version === e.version);
    if (!draft) return e;
    restored++;
    return { ...e, plan: draft.plan };
  });
  const notice = [
    changed && "Un filtre indisponible a été retiré.",
    restored < expected && "Plan modifié ou indisponible, ou hypothèse invalide. Les hypothèses concernées n’ont pas été reprises.",
    restored > 0 && "Simulation locale reprise · modifications non enregistrées.",
  ].filter(Boolean).join(" ");
  return { scope, entities, notice, weekly: saved.weekly, stress: saved.stress,
    direction: saved.direction, nature: saved.nature, search: saved.search, minimum: saved.minimum, order: saved.order,
    deadlineFilter: saved.deadlineFilter, limit: saved.limit };
}

const subscribe = () => () => {};

export function ForecastReturn(props: { loanId: string; userId: string }) {
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  return ready ? <ReturnLink {...props} /> : null;
}

function ReturnLink({ loanId, userId }: { loanId: string; userId: string }) {
  const [origin] = useState(() => {
    const saved = visit ?? readVisit();
    return saved?.userId === userId && saved.loanId === loanId
      ? { sourceId: saved.sourceId, key: saved.key } : null;
  });
  if (!origin) return null;
  return (
    <SocietySwitchLink
      societyId={origin.sourceId}
      href={"/comptabilite/previsionnel?reprise=" + origin.key}
      className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary underline"
    >
      ← Retour au prévisionnel
    </SocietySwitchLink>
  );
}
