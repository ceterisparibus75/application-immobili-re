import Link from "next/link";
import { dateInputStart, dateInputEndExclusive } from "@/lib/accounting-dates";
import { toParisDayKey } from "@/lib/paris-date";

const path = "/notifications/affectations";
export type HistoryParams = {
  avant?: string; apres?: string; filtre?: string; du?: string; au?: string; taille?: string;
};
const filters = {
  "": "Tous les avis", "non-lus": "Non lus", lus: "Lus", liens: "Avec lien", passees: "Affectations passées",
};

function validDay(value?: string) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return "";
  const day = dateInputStart(value);
  return day && toParisDayKey(day) === value ? value : "";
}

export function historyView(params: HistoryParams) {
  const { filtre, taille } = params;
  const filter = typeof filtre === "string" && Object.hasOwn(filters, filtre) ? filtre : "";
  const limit = taille === "10" || taille === "50" ? Number(taille) : 25;
  const du = validDay(params.du);
  const au = validDay(params.au);
  const invalid = Boolean((params.du && !du) || (params.au && !au) || (du && au && du > au));
  const query = new URLSearchParams();
  if (du) query.set("du", du);
  if (au) query.set("au", au);
  if (limit !== 25) query.set("taille", String(limit));
  function link(value: string, direction?: "avant" | "apres", id?: string) {
    const next = new URLSearchParams(query);
    if (value) next.set("filtre", value);
    if (direction && id) next.set(direction, id);
    return path + (next.size ? "?" + next.toString() : "");
  }
  return {
    du, au, filter, limit, invalid, link,
    where: {
      ...(filter === "non-lus" || filter === "lus" ? { isRead: filter === "lus" } : {}),
      ...(filter === "liens" ? { link: { not: null } } : filter === "passees" ? { link: null } : {}),
      ...(du || au ? { createdAt: {
        ...(du ? { gte: dateInputStart(du)! } : {}),
        ...(au ? { lt: dateInputEndExclusive(au)! } : {}),
      } } : {}),
    },
  };
}

export function HistoryFilters({ view }: { view: ReturnType<typeof historyView> }) {
  const { du, au, filter, limit, invalid, link } = view;
  return <section className="space-y-3">
    <nav aria-label="Filtrer les avis" className="flex flex-wrap gap-2 text-sm">
      {Object.entries(filters).map(([key, label]) => <Link key={key} href={link(key)} prefetch={false}
        className={key === filter ? "rounded-lg bg-primary px-3 py-2 text-primary-foreground" : "rounded-lg border px-3 py-2 hover:bg-muted"}
        aria-current={key === filter ? "page" : undefined}>{label}</Link>)}
    </nav>
    <form method="get" action={path} key={[du, au, limit, filter].join("/")}
      className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 text-sm">
      {filter && <input type="hidden" name="filtre" value={filter} />}
      <label className="grid gap-1">Du (Paris)
        <input className="rounded border bg-background p-2" type="date" name="du" defaultValue={du} />
      </label>
      <label className="grid gap-1">Au inclus
        <input className="rounded border bg-background p-2" type="date" name="au" defaultValue={au} />
      </label>
      <label className="grid gap-1">Avis par page
        <select className="rounded border bg-background p-2" name="taille" defaultValue={limit}>
          {[10, 25, 50].map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <button className="rounded-lg bg-primary px-4 py-2 text-primary-foreground">Appliquer</button>
      <Link href={path} className="py-2 underline">Réinitialiser</Link>
    </form>
    {invalid && <p role="alert">Vérifiez les dates. Le début doit précéder ou égaler la fin.</p>}
    {filter === "liens" && <p>Les droits et la disponibilité de la tâche sont vérifiés à l’ouverture.</p>}
  </section>;
}
