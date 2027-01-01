import Link from "next/link";
import { parisDaysBetween } from "@/lib/paris-date";
import type { WorkItem } from "@/lib/work-queue";

const choices = {
  priorite: { "": "Toutes", urgent: "Urgent", action: "À planifier", info: "Pour information" },
  echeance: { "": "Toutes", retard: "Échues", jour: "Aujourd’hui", semaine: "Demain à J+7", suite: "Après J+7", aucune: "Sans date" },
  taille: { "": "50", "10": "10", "25": "25" },
};
type Fields = keyof typeof choices | "metier";
export type PersonalParams = Partial<Record<Fields, string>>;
const names = { priorite: "Priorité", metier: "Domaine", echeance: "Échéance à Paris", taille: "Tâches par page" };

function dueBand(date: Date | null, now: Date) {
  if (!date) return "aucune";
  const days = parisDaysBetween(now, date);
  return days < 0 ? "retard" : days === 0 ? "jour" : days <= 7 ? "semaine" : "suite";
}

export function personalView(params: PersonalParams, now: Date, groups: Record<string, string>) {
  const options = { ...choices, metier: { "": "Tous", ...groups } };
  const keys: Fields[] = ["priorite", "metier", "echeance", "taille"];
  const query = new URLSearchParams();
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && value && Object.hasOwn(options[key], value)) query.set(key, value);
  }
  const urgency = query.get("priorite");
  const domain = query.get("metier");
  const due = query.get("echeance");
  return {
    options, keys, query,
    suffix: query.size ? "&" + query.toString() : "",
    size: Number(query.get("taille")) || 50,
    filtered: Boolean(urgency || domain || due),
    matches: (item: WorkItem, group: string) =>
      (!urgency || item.urgency === urgency) && (!domain || group === domain) &&
      (!due || dueBand(item.dueDate, now) === due),
  };
}

export function PersonalFilters({ view, count, total, includeClosed }: {
  view: ReturnType<typeof personalView>; count: number; total: number; includeClosed: boolean;
}) {
  const base = "/a-traiter?volet=assignees" + (includeClosed ? "&inclus=traites" : "");
  return <section aria-label="Affiner mes tâches" className="rounded-xl border bg-card p-4 text-sm">
    <details open={view.query.size > 0}>
      <summary className="cursor-pointer font-medium">
        Filtrer mes tâches · {count} sur {total} (ouvertes)
      </summary>
      {view.keys.map(key => <nav key={key} aria-label={names[key]} className="mt-3 flex flex-wrap items-center gap-2">
        <span className="font-medium">{names[key]}</span>
        {Object.entries(view.options[key]).map(([value, label]) => {
          const selected = (view.query.get(key) ?? "") === value;
          const next = new URLSearchParams(view.query);
          if (value) next.set(key, value);
          else next.delete(key);
          return <Link key={value} prefetch={false} scroll={false} aria-current={selected ? "true" : undefined}
            className={selected ? "rounded-lg bg-primary px-3 py-2 text-primary-foreground" : "rounded-lg border px-3 py-2 hover:bg-muted"}
            href={base + (next.size ? "&" + next.toString() : "")}>{label}</Link>;
        })}
      </nav>)}
      {view.query.size > 0 && <Link className="mt-3 inline-block underline" prefetch={false} href={base}>Réinitialiser la vue</Link>}
    </details>
  </section>;
}
