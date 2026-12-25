"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { LineChart, Line, CartesianGrid, XAxis, YAxis, ResponsiveContainer, Tooltip, Legend } from "recharts";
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
const field = "max-w-full rounded-md border bg-background px-3 py-2 text-sm";
const panel = "rounded-xl border bg-card p-4 space-y-3";
const table =
  "w-full whitespace-nowrap text-sm text-right [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2 [&_tr]:border-b [&_td:first-child]:text-left [&_th:first-child]:text-left";

export function TreasuryBoard({
  initial,
  today,
  deals = [],
}: {
  initial: Entity[];
  today: string;
  deals?: Deals;
}) {
  const [entities, setEntities] = useState(initial);
  const [scope, setScope] = useState<Scope>({});
  const [weekly, setWeekly] = useState(true);
  const [stress, setStress] = useState(false);
  const [deadlineFilter, setDeadlineFilter] = useState("all");
  const [limit, setLimit] = useState(40);
  const [notice, setNotice] = useState("");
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
  const due = report.deadlines.filter(
    (r) =>
      deadlineFilter === "all" ||
      (deadlineFilter === "overdue" ? r.day < today : r.day >= today && r.day <= shift(today, 7)),
  );
  const overdue = report.deadlines.filter((r) => r.day < today);
  const upcoming = report.deadlines.filter((r) => r.day >= today && r.day <= shift(today, 7));
  const details = [...report.details].sort((a, b) => b.day.localeCompare(a.day));
  const alert = report.alerts[0];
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
        <select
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
        </select>
        <select
          className={field}
          aria-label="Banque"
          value={scope.bank ?? ""}
          onChange={(e) => setScope({ ...scope, account: undefined, bank: e.target.value || undefined })}
        >
          <option value="">Toutes les banques</option>
          {[...new Set(selected.flatMap((e) => e.accounts.map((a) => a.bank)))].map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <select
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
                  {e.name} · {a.name}
                </option>
              )),
          )}
        </select>
        <select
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
        </select>
        <select
          className={field}
          aria-label="Horizon"
          value={weekly ? "w" : "m"}
          onChange={(e) => setWeekly(e.target.value === "w")}
        >
          <option value="w">13 semaines</option>
          <option value="m">12 mois</option>
        </select>
        <select
          className={field}
          aria-label="Scénario"
          value={stress ? "s" : "b"}
          onChange={(e) => setStress(e.target.value === "s")}
        >
          <option value="b">Base</option>
          <option value="s">Dégradé</option>
        </select>
      </div>
      {notice && <p role="status">{notice}</p>}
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
                  : "Aucune détectée",
          ],
        ].map(([label, value]) => (
          <div className={panel} key={label}>
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="text-xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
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
            <p key={e.id} className="text-sm text-warning">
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
                  <tr key={a?.id ?? e.id} className={a ? "" : "bg-muted/50 font-semibold"}>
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
          key={entity.id}
          entity={entity}
          today={today}
          update={(plan: Plan, version = entity.version) =>
            setEntities((list) => list.map((e) => (e.id === entity.id ? { ...e, plan, version } : e)))
          }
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
          <select
            className={field}
            aria-label="Filtrer les échéances"
            value={deadlineFilter}
            onChange={(ev) => setDeadlineFilter(ev.target.value)}
          >
            <option value="all">Toutes ({report.deadlines.length})</option>
            <option value="overdue">En retard ({overdue.length})</option>
            <option value="week">Aujourd’hui et 7 prochains jours ({upcoming.length})</option>
          </select>
        </div>
        <p className="text-sm">
          {overdue.length} en retard · {upcoming.length} sous 7 jours. Dates d’origine avant décalage du
          scénario. Les réservations sont déjà déduites du disponible.
        </p>
        {due.length ? (
          <div className="max-h-96 overflow-auto">
            <table className={table}>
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
