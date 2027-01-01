"use client";
import { useConfirm } from "@/components/ui/confirm-dialog";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { LineChart, Line, CartesianGrid, XAxis, YAxis, ResponsiveContainer, Tooltip, Legend } from "recharts";
import { Outlook } from "./outlook";
import { CashTest } from "./cash-test";
import { dayTotals, minimumCents, orderDue, filterDue, scenarioGap, totals } from "./daily";
import { clearVisit, clearView, reloadView, rememberForecast, resumeForecast, storeView } from "./loan-return";
import { SocietySwitchLink } from "../../proprietaire/_components/society-switch-link";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";
import { calculate, shift, types, type Entity, type Scope, type Plan } from "@/lib/treasury/model";
import { watchCompany, optionsFor } from "@/lib/treasury/watch";
import { PlanEditor } from "./plan-editor";
import { Arbitrages, type Deals } from "./arbitrages";

const euros = (n: number | null) => (n === null ? "Inconnu" : formatCurrency(n / 100));
const day = (s: string) => s.split("-").reverse().join("/");
const stamp = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("fr-FR", {
        timeZone: "Europe/Paris",
        dateStyle: "short",
        timeStyle: "short",
      })
    : "Non renseignée";
const field = "max-sm:h-11 max-sm:appearance-none max-sm:pr-8 max-sm:text-base max-sm:truncate max-w-full rounded-md border bg-background px-3 py-2 text-sm";
// Le sélecteur natif WebKit ignore la hauteur minimale en mode tactile.
function Filter(props: React.ComponentPropsWithoutRef<"select">) {
  return (
    <div className="relative min-w-0 max-w-full sm:contents">
      <select {...props} />
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 sm:hidden" />
    </div>
  );
}

const panel = "rounded-xl border bg-card p-4 space-y-3";
const table =
  "w-full whitespace-nowrap text-sm text-right [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2 [&_tr]:border-b [&_td:first-child]:text-left [&_th:first-child]:text-left";

type BoardProps = {
  initial: Entity[];
  userId: string;
  sourceId: string;
  resumeKey?: string;
  today: string;
  deals?: Deals;
};

const subscribe = () => () => {};
const client = () => true;
const server = () => false;

export function TreasuryBoard(props: BoardProps) {
  // Le premier rendu doit rester identique au HTML du serveur.
  const ready = useSyncExternalStore(subscribe, client, server);
  if (!ready) return <p role="status">Chargement du prévisionnel…</p>;
  return <Forecast {...props} />;
}

function Forecast({ initial, userId, sourceId, resumeKey, today, deals = [] }: BoardProps) {
  const [replay] = useState(() => {
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type === "reload") {
      const reloaded = reloadView(initial, userId, sourceId, resumeKey);
      if (reloaded) return reloaded;
    }
    return resumeForecast(initial, userId, sourceId, resumeKey);
  });
  const [entities, setEntities] = useState(replay?.entities ?? initial);
  const [scope, setScope] = useState<Scope>(replay?.scope ?? {});
  const [weekly, setWeekly] = useState(replay?.weekly ?? true);
  const [stress, setStress] = useState(replay?.stress ?? false);
  const [deadlineFilter, setDeadlineFilter] = useState(replay?.deadlineFilter ?? "all");
  const [direction, setDirection] = useState(replay?.direction ?? "all");
  const [nature, setNature] = useState(replay?.nature ?? "all");
  const [search, setSearch] = useState(replay?.search ?? "");
  const [minimum, setMinimum] = useState(replay?.minimum ?? "");
  const [order, setOrder] = useState(replay?.order ?? "date");
  const [baseline, setBaseline] = useState(initial);
  const [revision, setRevision] = useState(0);
  const [limit, setLimit] = useState(replay?.limit ?? 40);
  const [notice, setNotice] = useState(replay?.notice ?? (resumeKey ? "Vue précédente indisponible. Prévision rechargée." : ""));
  const [dirty, setDirty] = useState(() => new Set(
    entities.filter((e, i) => e.plan !== initial[i].plan).map(e => e.id)
  ));
  const [storageFailed, setStorageFailed] = useState(false);
  const view = useMemo(() => ({
    userId, sourceId, scope, weekly, stress, deadlineFilter, direction, nature, search, minimum, order, limit,
    drafts: entities.filter(e => dirty.has(e.id)).map(({ id, version, plan }) => ({ id, version, plan })),
  }), [userId, sourceId, scope, weekly, stress, deadlineFilter, direction, nature, search, minimum, order, limit, entities, dirty]);

  useEffect(() => {
    clearVisit();
    const stored = storeView(view, resumeKey);
    queueMicrotask(() => setStorageFailed(!stored));
    return clearView;
  }, [view, resumeKey]);

  function remember(loanId: string) {
    rememberForecast({ ...view, loanId });
  }
  const selected = entities.filter((e) => !scope.entity || e.id === scope.entity);
  const entity = scope.entity ? selected[0] : undefined;
  const report = useMemo(
    () => calculate(entities, today, scope, stress, weekly),
    [entities, scope, today, stress, weekly],
  );
  const alt = useMemo(
    () => calculate(entities, today, scope, !stress, weekly),
    [entities, scope, today, stress, weekly],
  );
  const series = report.projection.map((p, i) => ({
    ...p,
    name: day(p.start).slice(0, 5),
    alternative: alt.projection[i].balance,
  }));
  const company = (id: string) => entities.find((e) => e.id === id)!.name;
  const account = (id?: string) => report.accounts.find((a) => a.id === id)?.name ?? "Non affecté";
  const building = (id?: string) =>
    selected.flatMap((e) => e.buildings).find((b) => b.id === id)?.name ?? "Non affecté";
  const drill = useMemo(
    () =>
      entities
        .filter(
          (e) =>
            (!scope.entity || e.id === scope.entity) &&
            (!(scope.bank || scope.account) ||
              e.accounts.some(
                (a) => (!scope.bank || scope.bank === a.bank) && (!scope.account || scope.account === a.id),
              )),
        )
        .flatMap((e) => {
          const scopes: Scope[] = [
            { entity: e.id, bank: scope.bank, account: scope.account },
            ...e.accounts
              .filter(
                (a) => (!scope.bank || scope.bank === a.bank) && (!scope.account || scope.account === a.id),
              )
              .map((a) => ({ entity: e.id, account: a.id })),
          ];
          return scopes.map((s, i) => ({
            e,
            s,
            subtotal: i === 0,
            r: calculate([e], today, s, stress, weekly),
          }));
        }),
    [entities, today, stress, weekly, scope.entity, scope.bank, scope.account],
  );
  const threshold = minimumCents(minimum);
  const due = orderDue(filterDue(report.deadlines, today, deadlineFilter, direction, nature, search,
    r => [company(r.company), account(r.account), building(r.building)].join(" ")), threshold, order);
  const grouped = dayTotals(due);
  const amounts = totals(due);
  const baseEnd = (stress ? alt : report).projection.at(-1)!.balance;
  const stressEnd = (stress ? report : alt).projection.at(-1)!.balance;
  function resetFilters() {
    setScope({});
    resetList();
    setLimit(40);
  }
  function resetList() {
    setDeadlineFilter("all");
    setDirection("all");
    setNature("all");
    setSearch("");
    setOrder("date");
    setMinimum("");
  }
  const askDiscard = useConfirm();
  async function discard() {
    if (!entity || !await askDiscard({ title: "Abandonner ce brouillon ?", description: "Abandonner les hypothèses locales de " + entity.name + " et revenir au dernier plan chargé ou enregistré ?" })) return;
    setEntities(list => list.map(e => e.id === entity.id ? baseline.find(b => b.id === e.id)! : e));
    setDirty(ids => { const next = new Set(ids); next.delete(entity.id); return next; });
    setRevision(n => n + 1);
    setNotice("Brouillon abandonné pour " + entity.name + ".");
  }
  const overdue = report.deadlines.filter((r) => r.day < today);
  const upcoming = report.deadlines.filter((r) => r.day >= today && r.day <= shift(today, 7));
  const details = [...report.details].sort((a, b) => b.day.localeCompare(a.day));
  const low = report.cash.low;
  const lowFlows = low ? report.future.filter((r) => r.day === low.day) : [];
  const lowNet = lowFlows.reduce((sum, r) => sum + r.amount, 0);
  const alert = report.alerts[0];
  const uncertain = report.accounts.filter((a) => a.warning);
  // Ne pas masquer un compte débiteur derrière le total des sociétés.
  const exposed = scope.account || scope.building ? [] : drill
    .filter(({ subtotal, r }) => !subtotal && r.cash.firstNegative)
    .sort((a, b) => a.r.cash.firstNegative!.day.localeCompare(b.r.cash.firstNegative!.day));
  const localRisk =
    scope.building || scope.account
      ? undefined
      : drill
          .filter(({ subtotal }) => !scope.entity || !subtotal)
          .flatMap(({ e, s, r, subtotal }) =>
            r.alerts[0]
              ? [{ ...r.alerts[0], scope: s, label: subtotal ? e.name : e.name + " · " + r.accounts[0].name }]
              : [],
          )
          .sort((a, b) => a.day.localeCompare(b.day))[0];
  const earlier = localRisk && (!alert || localRisk.day < alert.day) ? localRisk : undefined;
  const suggestions = useMemo(() => {
    if (scope.entity || scope.account || scope.building || scope.bank) return [];
    const reports = entities.map((e) => watchCompany(e, today, weekly));
    return reports.flatMap((t) =>
      optionsFor(t, reports, stress ? "stress" : "base").map(
        (o) =>
          o.from +
          " → " +
          o.to +
          " · Étudier jusqu’à " +
          euros(o.amount) +
          " sous la convention " +
          o.convention +
          ". Vérifier les disponibilités et autorisations. Options non cumulables.",
      ),
    );
  }, [entities, scope, stress, today, weekly]);
  async function download(xlsx: boolean) {
    try {
      const { exportTreasury } = await import("./treasury-export");
      await exportTreasury(
        report,
        entities,
        stress,
        weekly,
        xlsx,
        scope.building
          ? []
          : drill.map(({ e, subtotal, r }) => ({
              company: e.name,
              account: subtotal ? "Total société filtré" : r.accounts[0].name,
              report: r,
            })),
      );
    } catch {
      setNotice("Export indisponible.");
    }
  }
  return (
    <main className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/cashflow" className="text-sm text-primary">
            ← Cash-flow
          </Link>
          <h1 className="text-2xl font-semibold">Trésorerie groupe</h1>
          <p className="text-sm text-muted-foreground">
            Situation au {day(today)} · {entities.length} société(s) habilitée(s) · EUR
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => download(false)}>
            CSV
          </Button>
          <Button onClick={() => download(true)}>Excel</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Filter
          className={field}
          aria-label="Société"
          value={scope.entity ?? ""}
          onChange={(e) => setScope({ entity: e.target.value || undefined })}
        >
          <option value="">Groupe consolidé</option>
          {entities.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </Filter>
        <Filter
          className={field}
          aria-label="Banque"
          value={scope.bank ?? ""}
          onChange={(e) => setScope({ ...scope, account: undefined, bank: e.target.value || undefined })}
        >
          <option value="">Toutes les banques</option>
          {[...new Set(selected.flatMap((e) => e.accounts.map((a) => a.bank)))].map((b) => (
            <option key={b}>{b}</option>
          ))}
        </Filter>
        <Filter
          className={field}
          aria-label="Compte"
          value={scope.account ?? ""}
          onChange={(e) => setScope({ ...scope, account: e.target.value || undefined })}
        >
          <option value="">Tous les comptes</option>
          {selected.flatMap((e) =>
            e.accounts
              .filter((a) => !scope.bank || a.bank === scope.bank)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {scope.entity ? a.name : e.name + " · " + a.name}
                </option>
              )),
          )}
        </Filter>
        <Filter
          className={field}
          aria-label="Immeuble"
          value={scope.building ?? ""}
          onChange={(e) => setScope({ ...scope, building: e.target.value || undefined })}
        >
          <option value="">Tous les immeubles</option>
          {selected.flatMap((e) =>
            e.buildings.map((b) => (
              <option key={b.id} value={b.id}>
                {e.name} · {b.name}
              </option>
            )),
          )}
        </Filter>
        <Filter
          className={field}
          aria-label="Horizon"
          value={weekly ? "w" : "m"}
          onChange={(e) => setWeekly(e.target.value === "w")}
        >
          <option value="w">13 semaines</option>
          <option value="m">12 mois</option>
        </Filter>
        <Filter
          className={field}
          aria-label="Scénario"
          value={stress ? "s" : "b"}
          onChange={(e) => setStress(e.target.value === "s")}
        >
          <option value="b">Base</option>
          <option value="s">Dégradé</option>
        </Filter>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="min-h-11" onClick={resetFilters}>Effacer les filtres</Button>
        {entity && dirty.has(entity.id) && (
          <Button variant="outline" className="min-h-11" onClick={discard}>Abandonner ce brouillon</Button>
        )}
      </div>
      {scope.account && report.accounts.map((a) => (
        <p key={a.id} className="text-sm font-medium [overflow-wrap:anywhere] sm:hidden">
          {company(a.company)} · {a.bank} · {a.name}
        </p>
      ))}
      {notice && <p role="status">{notice}</p>}
      {storageFailed && <p role="status">Stockage temporaire indisponible. Actualiser effacera la simulation locale.</p>}
      {selected.some((e) => e.scheduleIssues?.length) && (
        <section className="space-y-2 rounded-lg border border-warning-border p-3 text-sm [overflow-wrap:anywhere]">
          <h3 className="font-semibold">Prévision provisoire · échéanciers à vérifier</h3>
          <p>Une échéance manquante peut minorer les sorties, un doublon les majorer.
            Ouvrir une fiche sélectionne la société indiquée. Utilisez « Retour au prévisionnel » pour retrouver votre simulation.</p>
          <ul className="max-h-80 divide-y overflow-y-auto">
            {selected.flatMap((e) => (e.scheduleIssues ?? []).map((issue) => (
              <li key={e.id + ":" + issue.loanId} onClickCapture={() => remember(issue.loanId)}>
                <SocietySwitchLink
                  societyId={e.id}
                  href={"/emprunts/" + encodeURIComponent(issue.loanId) + "?depuis=previsionnel"}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded px-1 py-2 hover:bg-muted/50 focus-visible:outline-offset-[-2px]"
                >
                  <span className="min-w-0 flex-1 basis-64">
                    <span className="block font-medium">{e.name} · {issue.label}{issue.lender && " · " + issue.lender}</span>
                    <span className="block">{issue.message}</span>
                  </span>
                  <span className="text-primary underline">Ouvrir la fiche</span>
                </SocietySwitchLink>
              </li>
            )))}
          </ul>
        </section>
      )}
      {uncertain.length > 0 && (
        <p className="rounded-lg border border-warning-border p-3 text-sm [overflow-wrap:anywhere]">
          Prévision provisoire. Vérifiez les soldes, imports ou réservations de{" "}
          {uncertain.map((a) => company(a.company) + " · " + a.bank + " · " + a.name).join(", ")}.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Disponible initial", euros(report.initial)],
          ["Réserve cible", scope.building ? "Non affectable" : euros(report.reserve)],
          ["Fin de période", euros(report.projection.at(-1)!.balance)],
          [
            "Prochaine tension",
            earlier
              ? day(earlier.day) + " · " + earlier.label
              : alert
                ? day(alert.day)
                : report.initial === null
                  ? "Indéterminée"
                  : uncertain.length ? "À confirmer" : "Aucune détectée",
          ],
        ].map(([label, value]) => (
          <div className={panel} key={label}>
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="text-xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      <p className="text-sm [overflow-wrap:anywhere]">
        Fin de période · Base {euros(baseEnd)} · Dégradé {euros(stressEnd)} · Écart dégradé − base {euros(scenarioGap(baseEnd, stressEnd))}
      </p>
      <Outlook today={today} report={report} alt={alt} stress={stress} company={company} account={account} />
      <CashTest key={JSON.stringify([today, scope.entity, scope.bank, scope.account, scope.building])} today={today} report={report} alt={alt} stress={stress} />
      {exposed.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning-border p-3 text-sm">
          <h3 className="font-semibold">Comptes avec un solde négatif prévu</h3>
          {exposed.map(({ e, s, r }) => (
            <button type="button" key={s.account} className="block min-h-11 text-left text-primary underline [overflow-wrap:anywhere]"
              onClick={() => setScope(s)}>
              {e.name} · {r.accounts[0].bank} · {r.accounts[0].name} · dès le {day(r.cash.firstNegative!.day)}
              {" "}· minimum {euros(r.cash.low!.balance)} le {day(r.cash.low!.day)}
            </button>
          ))}
        </div>
      )}
      {report.cash.low && (
        <div className="rounded-lg border p-3 text-sm space-y-1">
          {report.cash.firstNegative && (
            <p className="font-semibold text-destructive">
              Premier solde négatif le {day(report.cash.firstNegative.day)} ({euros(report.cash.firstNegative.balance)}).
            </p>
          )}
          <p>Solde de fin de journée le plus bas sur {weekly ? "13 semaines" : "12 mois"}{" "}
            <strong>{euros(report.cash.low.balance)} le {day(report.cash.low.day)}</strong>.
            {" "}La réserve cible est suivie séparément.</p>
          {low && low.balance < 0 && (
            <details className="min-w-0 [overflow-wrap:anywhere]">
              <summary className="cursor-pointer py-3 font-medium text-primary">
                Comprendre le manque de {euros(-low.balance)} le {day(low.day)}
              </summary>
              <p>Disponible avant les mouvements du jour · {euros(low.balance - lowNet)}</p>
              {lowFlows.length ? (
                <ul className="my-2 max-h-64 divide-y overflow-y-auto">
                  {lowFlows.map((r, i) => (
                    <li key={r.company + ":" + r.id + ":" + i} className="flex flex-wrap justify-between gap-x-3 py-2">
                      <span className="min-w-0">{types[r.kind]} · {r.label}
                        <span className="block text-xs text-muted-foreground">{company(r.company)} · {account(r.account)}</span>
                      </span>
                      <span className="tabular-nums">{r.amount > 0 ? "+" : ""}{euros(r.amount)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p>Aucun mouvement prévu ce jour. Le solde est déjà négatif.</p>}
              <p className="font-medium">Solde prévu en fin de journée · {euros(low.balance)}</p>
            </details>
          )}
        </div>
      )}
      {alert && (
        <p className="rounded-lg border border-warning-border p-3 text-sm">
          Déficit de réserve de {euros(alert.gap)} le {day(alert.day)} · {alert.cause}
        </p>
      )}
      {earlier && (
        <p className="rounded-lg border border-warning-border p-3 text-sm">
          Déficit local de {euros(earlier.gap)} le {day(earlier.day)} · {earlier.cause} ·{" "}
          <button type="button" className="underline" onClick={() => setScope(earlier.scope)}>
            Voir {earlier.label}
          </button>
        </p>
      )}
      {scope.building && (
        <p>
          Seuls les flux affectés à cet immeuble sont présentés. Le solde bancaire reste au niveau du compte.
        </p>
      )}
      {report.accounts
        .filter((a) => a.untracked)
        .map((a) => (
          <p className="text-sm text-warning" key={a.id}>
            {company(a.company)} · {a.name} · {a.untracked} réservation(s) sans référence. Renseignez un
            identifiant bancaire ou une échéance liée pour éviter de les maintenir après paiement.
          </p>
        ))}
      {report.orphaned > 0 && (
        <p role="alert">Réservation sur un compte absent ou inactif. Vérifiez son affectation.</p>
      )}
      {report.accounts
        .filter((a) => a.reason)
        .map((a) => (
          <p key={a.id} className="text-sm text-warning">
            {company(a.company)} · {a.bank} · {a.name} · disponible inconnu · {a.reason}
            {a.gap ? " (" + euros(a.gap) + ")" : ""}
          </p>
        ))}
      {details.some((r) => r.conflict) && (
        <p role="alert" className="text-warning">
          Rapprochement ambigu, déjà utilisé ou montant différent. Vérifiez les références signalées dans les
          sources avant toute décision.
        </p>
      )}
      {report.unassigned > 0 && (
        <p className="text-sm text-warning">
          {report.unassigned} échéance(s) sans compte. Incluses au niveau société, exclues des projections par
          banque et compte.
        </p>
      )}
      {selected.map(
        (e) =>
          e.warnings.length > 0 && (
            <p key={e.id} className="text-sm text-warning [overflow-wrap:anywhere]">
              {e.name} · {e.warnings.join(" ")}
            </p>
          ),
      )}
      <section className={panel}>
        <h2 className="font-semibold">Trajectoire de trésorerie</h2>
        {report.initial !== null && (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series} margin={{ right: 12 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 4" />
                <XAxis dataKey="name" fontSize={12} />
                <YAxis width={80} fontSize={12} tickFormatter={(v) => String(v / 100) + " €"} />
                <Tooltip formatter={(v) => euros(Number(v))} />
                <Legend />
                <Line
                  dataKey="balance"
                  name={stress ? "Dégradé" : "Base"}
                  stroke="#0f766e"
                  strokeWidth={3}
                  dot={false}
                />
                <Line
                  dataKey="alternative"
                  name={stress ? "Base" : "Dégradé"}
                  stroke="#64748b"
                  strokeDasharray="5 3"
                  dot={false}
                />
                <Line dataKey="reserve" name="Réserve" stroke="#d97706" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
        <div className="overflow-auto">
          <table className={table}>
            <thead>
              <tr>
                {["Période", "Ouverture", "Entrées", "Sorties", "Clôture", "Réserve"].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {series.map((p) => (
                <tr key={p.start}>
                  <td>
                    {day(p.start)} – {day(shift(p.end, -1))}
                  </td>
                  <td>{euros(p.startBalance)}</td>
                  <td>{euros(p.income)}</td>
                  <td>{euros(p.expense)}</td>
                  <td
                    className={
                      p.balance !== null && p.balance < p.reserve ? "text-destructive font-medium" : ""
                    }
                  >
                    {euros(p.balance)}
                  </td>
                  <td>{scope.building ? "—" : euros(p.reserve)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">
          Impayés reportés au début de la simulation. Les échéances sans date bancaire sont estimées. Les
          réservations sont déjà déduites du disponible et ne figurent pas dans les sorties futures.
        </p>
      </section>
      <section className={panel}>
        <h2 className="font-semibold">Soldes et tensions par société et compte</h2>
        <div className="overflow-auto">
          <table className={table}>
            <thead>
              <tr>
                {[
                  "Périmètre",
                  "Solde transmis",
                  "Comptabilisé",
                  "Bloqué hors réservations",
                  "Réservations en attente",
                  "Disponible",
                  "Écart inexpliqué",
                  "Dernière synchro",
                  "Dernier relevé importé",
                  "Première tension",
                  "En retard",
                  "Écart hier",
                  "Écart de la période écoulée",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {drill.map(({ e, s, r, subtotal }) => {
                const a = subtotal ? null : r.accounts[0];
                const risk = r.alerts[0];
                return (
                  <tr key={a ? "account:" + a.id : "company:" + e.id} className={a ? "" : "bg-muted/50 font-semibold"}>
                    <td>
                      <button className="text-primary underline" onClick={() => setScope(s)}>
                        {a ? a.bank + " · " + a.name : e.name}
                      </button>
                      {a?.warning && " · à vérifier"}
                    </td>
                    <td>
                      {a ? (
                        <>
                          {euros(a.reported)}
                          {a.netOfHolds ? " · net" : ""}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {euros(r.initial === null ? null : r.accounts.reduce((v, c) => v + c.booked!, 0))}
                    </td>
                    <td>{euros(r.accounts.reduce((v, c) => v + c.blocked, 0))}</td>
                    <td>
                      {euros(r.accounts.reduce((v, c) => v + c.reserved, 0))} ·{" "}
                      {r.accounts.reduce((v, c) => v + c.holdCount, 0)} op.
                    </td>
                    <td>{euros(r.initial)}</td>
                    <td>{a ? euros(a.gap) : "—"}</td>
                    <td>{a ? stamp(a.sync) : "—"}</td>
                    <td>{a ? stamp(a.imported) : "—"}</td>
                    <td>
                      {risk
                        ? day(risk.day) + " · " + euros(risk.gap) + " · " + risk.cause
                        : r.initial === null
                          ? "Inconnue"
                          : "—"}
                    </td>
                    <td>{r.deadlines.filter((d) => d.day < today).length}</td>
                    <td>
                      {euros(r.yesterday.gap)}
                      {r.yesterday.provisional ? " · provisoire" : ""}
                    </td>
                    <td>
                      {euros(r.comparison.at(-1)?.gap ?? null)}
                      {r.comparison.at(-1)?.provisional ? " · provisoire" : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {selected.map((e) => (
          <p className="text-sm" key={e.id}>
            {e.name} · Capital restant dû {euros(e.debt)} · Comptes courants {euros(e.advances)}
            <br />
            Dernier contrôle automatique · {e.checkedAt ? stamp(e.checkedAt) : "Aucun contrôle enregistré"}
          </p>
        ))}
        <p className="text-sm">
          Chaque matin, les hypothèses enregistrées sont contrôlées sur 12 mois dans les deux scénarios. En
          cas de risque, les gestionnaires habilités reçoivent un récapitulatif quotidien.{" "}
          <Link className="underline" href="/notifications/preferences">
            Régler les alertes par courriel
          </Link>
        </p>
        {suggestions.map((t) => (
          <p className="text-sm" key={t}>
            {t}
          </p>
        ))}
        <p className="text-xs text-muted-foreground">
          Seules les paires explicites entre sociétés sont éliminées en vue groupe. Aucun ordre bancaire.
          Sélectionnez une société pour régler ses hypothèses.
        </p>
      </section>
      <Arbitrages
        entities={entities}
        deals={deals.filter((d) => !scope.entity || [d.targetId, d.sourceId].includes(scope.entity))}
      />
      {entity && (
        <PlanEditor
          key={entity.id + ":" + revision}
          entity={entity}
          today={today}
          update={(plan: Plan, savedVersion) => {
            if (savedVersion !== undefined) setBaseline(list => list.map(e =>
              e.id === entity.id ? { ...e, plan, version: savedVersion } : e));
            setDirty(ids => {
              const next = new Set(ids);
              if (savedVersion === undefined) next.add(entity.id);
              else next.delete(entity.id);
              return next;
            });
            setEntities(list => list.map(e => e.id === entity.id ? { ...e, plan, version: savedVersion ?? e.version } : e));
          }}
        />
      )}
      <details className={panel}>
        <summary className="cursor-pointer font-semibold">Réel et prévu · périodes passées</summary>
        <p>
          Hier · {day(shift(today, -1))} · prévu {euros(report.yesterday.planned)} · réel bancaire{" "}
          {euros(report.yesterday.actual)} · écart {euros(report.yesterday.gap)}{" "}
          {report.yesterday.provisional ? "· provisoire" : ""}
        </p>
        <p className="text-sm">
          Les prévisions du scénario {stress ? "dégradé" : "de base"} sont figées avant la période. Le réel
          inclut les mouvements bancaires jusqu’à hier. Un écart positif améliore la trésorerie. Les débits
          réservés sont attendus à leur règlement.
        </p>
        <p className="text-xs">
          La comparaison commence au lendemain du premier relevé de prévision disponible. Sans référence
          commune ou avec un solde incomplet, l’écart reste inconnu. Les chiffres marqués « provisoire »
          nécessitent une vérification bancaire.
        </p>
        <div className="overflow-auto">
          <table className={table}>
            <thead>
              <tr>
                {[
                  "Période",
                  "Prévision du",
                  "Entrées prévues",
                  "Encaissé",
                  "Sorties prévues",
                  "Décaissé",
                  "Prévu net",
                  "Réel net",
                  "Écart net",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.comparison.map((p) => (
                <tr key={p.start}>
                  <td>
                    {day(p.start)} – {day(shift(p.end, -1))}
                    {p.provisional ? " · provisoire" : ""}
                  </td>
                  <td>{p.reference ? day(p.reference) : "Sans référence"}</td>
                  <td>{euros(p.plannedReceipts)}</td>
                  <td>{euros(p.receipts)}</td>
                  <td>{euros(p.plannedPaid)}</td>
                  <td>{euros(p.paid)}</td>
                  <td>{euros(p.planned)}</td>
                  <td>{euros(p.actual)}</td>
                  <td className={p.gap !== null && p.gap < 0 ? "font-semibold text-warning" : ""}>
                    {euros(p.gap)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Suivi des échéances</h2>
          <Filter
            className={field}
            aria-label="Filtrer les échéances"
            value={deadlineFilter}
            onChange={(ev) => setDeadlineFilter(ev.target.value)}
          >
            <option value="all">Toutes ({report.deadlines.length})</option>
            <option value="overdue">En retard ({overdue.length})</option>
            <option value="today">Aujourd’hui uniquement</option>
            <option value="month">30 jours, aujourd’hui inclus</option>
            <option value="week">Aujourd’hui et 7 prochains jours ({upcoming.length})</option>
          </Filter>
        </div>
        <p className="text-sm">
          {overdue.length} en retard · {upcoming.length} sous 7 jours. Dates d’origine avant décalage du
          scénario. Les réservations sont déjà déduites du disponible.
        </p>
        <div className="flex flex-wrap gap-2">
          <Filter className={field} aria-label="Sens des échéances" value={direction} onChange={e => setDirection(e.target.value)}>
            <option value="all">Entrées et sorties</option>
            <option value="in">À encaisser</option>
            <option value="out">À décaisser</option>
          </Filter>
          <Filter className={field} aria-label="Nature des échéances" value={nature} onChange={e => setNature(e.target.value)}>
            <option value="all">Toutes les natures</option>
            <option value="loan">Emprunts</option>
            <option value="principal">Capital du prêt</option>
            <option value="interest">Intérêts du prêt</option>
            <option value="insurance">Assurance du prêt</option>
            <option value="rent">Loyers</option>
            <option value="charge">Charges</option>
            <option value="works">Travaux</option>
            <option value="tax">Taxe foncière</option>
          </Filter>
          <Filter className={field} aria-label="Ordre des échéances" value={order} onChange={e => setOrder(e.target.value)}>
            <option value="date">Dates croissantes</option>
            <option value="latest">Dates décroissantes</option>
            <option value="amount">Plus gros montants</option>
          </Filter>
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            Minimum (€)
            <input inputMode="decimal" maxLength={14} placeholder="0,00" aria-invalid={threshold === null}
              className="min-h-11 w-32 max-w-full rounded-md border bg-background px-3 text-base"
              value={minimum} onChange={e => setMinimum(e.target.value)} />
          </label>
          <input type="search" className="min-h-11 min-w-0 max-w-full rounded-md border bg-background px-3 text-base"
            aria-label="Rechercher une échéance" placeholder="Libellé, société, compte…" maxLength={120}
            value={search} onChange={e => setSearch(e.target.value)} />
          <Button variant="outline" className="min-h-11 max-w-full" onClick={resetList}>Réinitialiser la liste</Button>
        </div>
        {threshold === null ? <p role="alert">Saisissez un montant positif ou nul avec deux décimales au maximum.</p> : <>
        <p className="text-sm font-medium [overflow-wrap:anywhere]" aria-live="polite">
          {due.length} résultat(s) · À encaisser {euros(amounts.income)} · À décaisser {euros(amounts.expense)} · Net {euros(amounts.net)}
        </p>
        {grouped.length > 0 && (
          <details className="rounded-lg border px-3 text-sm">
            <summary className="cursor-pointer py-3 font-medium">Totaux par jour ({grouped.length})</summary>
            <ol className="max-h-72 divide-y overflow-auto [overflow-wrap:anywhere]">
              {grouped.map(([date, group]) => (
                <li className="grid gap-1 py-2 sm:grid-cols-4" key={date}>
                  <strong>{day(date)}</strong>
                  <span>Entrées {euros(group.income)}</span>
                  <span>Sorties {euros(group.expense)}</span>
                  <strong>Net {euros(group.net)}</strong>
                </li>
              ))}
            </ol>
          </details>
        )}
        {due.length ? (
          <div className="max-h-96 overflow-auto">
            <ul className="divide-y text-sm [overflow-wrap:anywhere] sm:hidden" aria-label="Échéances par date">
              {due.map(r => <li key={r.company + ":" + r.id} className="space-y-1 py-3">
                <div className="flex flex-wrap justify-between gap-1"><strong>{day(r.day)}</strong><strong>{euros(r.remaining)}</strong></div>
                <p>{types[r.kind]} · {r.label}</p>
                <p>{company(r.company)} · {account(r.account)}</p>
                <p className={r.day < today ? "text-warning" : ""}>{r.status}{r.reserved ? " · réservé" : ""}</p>
              </li>)}
            </ul>
            <table className={"hidden sm:table " + table}>
              <thead>
                <tr>
                  {["Échéance", "Société", "Compte", "Nature", "Statut", "Reste signé"].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {due.map((r) => (
                  <tr key={r.company + ":" + r.id}>
                    <td>{day(r.day)}</td>
                    <td>{company(r.company)}</td>
                    <td>{account(r.account)}</td>
                    <td>
                      {types[r.kind]} · {r.label}
                    </td>
                    <td className={r.day < today ? "text-warning" : ""}>
                      {r.status}
                      {r.reserved ? " · réservé" : ""}
                    </td>
                    <td>{euros(r.remaining)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Aucune échéance pour ce filtre.</p>
        )}
        </>}
      </section>
      <details className={panel}>
        <summary className="cursor-pointer font-semibold">
          Sources et rapprochements ({details.length})
        </summary>
        <div className="overflow-auto">
          <table className={table}>
            <thead>
              <tr>
                {[
                  "Échéance / valeur",
                  "Opération",
                  "Paiement saisi",
                  "Source",
                  "Nature",
                  "Société",
                  "Compte",
                  "Immeuble",
                  "Brut",
                  "Frais",
                  "Net",
                  "État",
                  "Lien / référence",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {details.slice(0, limit).map((r) => (
                <tr key={r.company + r.id + String(r.actual)}>
                  <td>{day(r.day)}</td>
                  <td>{r.booking && day(r.booking)}</td>
                  <td>{r.paid}</td>
                  <td>
                    {r.label} · {r.id}
                  </td>
                  <td>{types[r.kind]}</td>
                  <td>{company(r.company)}</td>
                  <td>{account(r.account)}</td>
                  <td>{building(r.building)}</td>
                  <td>{euros(r.gross ?? r.amount)}</td>
                  <td>{euros(r.fees ?? 0)}</td>
                  <td>{euros(r.amount)}</td>
                  <td>
                    {r.conflict
                      ? "À vérifier"
                      : r.eliminated
                        ? "Éliminé"
                        : r.actual
                          ? "Réel"
                          : r.settled
                            ? "Apuré"
                            : r.reserved
                              ? "Réservé"
                              : r.kind === "withdrawal"
                                ? "En attente · exclu"
                                : r.open
                                  ? "Prévu"
                                  : "Soldé"}
                  </td>
                  <td>
                    {r.external} {r.linked} {r.pair} {r.covers && "Échéance " + r.covers}{" "}
                    {r.proof && (
                      <Link
                        className="underline"
                        href={"/documents?documentId=" + encodeURIComponent(r.proof)}
                      >
                        Justificatif
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {limit < details.length && (
          <Button variant="outline" onClick={() => setLimit(limit + 80)}>
            Afficher plus
          </Button>
        )}
      </details>
    </main>
  );
}
