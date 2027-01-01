"use client";

import { StoragePractice } from "./storage-practice";
import { SubscriptionPractice } from "./subscription-practice";
import { useRef, useState } from "react";
import { usageExceedsPlan } from "@/lib/subscription-plan-choices";
import { PortalPractice } from "@/components/portal/portal-practice";
import { useSociety } from "@/providers/society-provider";
import { Button } from "@/components/ui/button";

type Unit = { company: string; lot: string; cents: number };
const units = (company: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({ company, lot: "L" + (i + 1), cents: 85025 }));
const single = units("Atlas", 20);
const group = [...single, ...units("Delta", 12)];
const large = [...group, ...units("Orme", 19)];

const offsetRows = [
  { ...single[0], cents: 80025 },
  { ...single[1], cents: 90025 },
  ...single.slice(2),
];

const sharedNumbers = large.map(row => {
  if (row.lot !== "L1") return row;
  if (row.company === "Atlas") return { ...row, cents: row.cents - 2500 };
  if (row.company === "Delta") return { ...row, cents: row.cents + 2500 };
  return row;
});

export const exercises = [
  { title: "Première société", ledger: single, rows: single },
  { title: "Doublon de lot", ledger: single, rows: [...single, single[0]], advice: "Vérifiez les deux lignes Atlas L1 et écartez la copie." },
  { title: "Lot manquant", ledger: group, rows: group.slice(0, -1), advice: "Rétablissez le lot Delta L12 depuis le registre." },
  { title: "Écart de loyer", ledger: group, rows: [{ ...group[0], cents: 85000 }, ...group.slice(1)], advice: "Contrôlez le bail Atlas L1 et rétablissez les 25 centimes manquants." },
  { title: "Grande reprise", ledger: large, rows: large.map((row, i) => i === 50 ? { ...row, company: "Delta" } : row), advice: "Rattachez L19 à Orme au lieu de Delta. Le total global masque cet écart." },
  {
    title: "Loyers compensés", ledger: single, rows: offsetRows,
    advice: "Comparez chaque loyer au registre. Cochez les corrections à appliquer, dans l’ordre de votre choix.",
    byLot: true,
  },
  {
    title: "Même numéro de lot", ledger: large, rows: sharedNumbers,
    advice: "Atlas, Delta et Orme ont chacun un lot L1. Vérifiez la société avant de corriger un loyer.",
    byLot: true,
  },
  {
    title: "Doublon et absence", ledger: single, rows: [single[0], single[0], ...single.slice(2)],
    advice: "Le nombre de lignes est juste. Comparez L1 et L2 avant de remplacer la seconde ligne L1 par le lot L2 du registre.",
  },
  {
    title: "Reprise mixte", ledger: group,
    rows: [{ ...group[0], cents: 85000 }, ...group.slice(1, -1), group[1]],
    advice: "Corrigez le loyer Atlas L1, le doublon Atlas L2 et le lot manquant Delta L12.",
    byLot: true,
  },
  {
    title: "Loyer fractionné", ledger: single,
    rows: [{ ...single[0], cents: 50000 }, { ...single[0], cents: 35025 }, ...single.slice(1)],
    advice: "Deux lignes forment un seul loyer. Le registre attend une ligne par lot. Vérifiez le montant avant de regrouper les lignes fictives.",
    byLot: true, split: true,
  },
];

export function reconcile(ledger: Unit[], rows: Unit[]) {
  return Array.from(new Set([...ledger, ...rows].map(row => row.company)), company => {
    const expected = ledger.filter(row => row.company === company);
    const received = rows.filter(row => row.company === company);
    const issues: string[] = [];
    const lots = [];
    let excess = 0;
    let missing = 0;
    for (const lot of new Set([...expected, ...received].map(row => row.lot))) {
      const target = expected.find(row => row.lot === lot);
      const lines = received.filter(row => row.lot === lot);
      lots.push({ company, lot, expected: target?.cents, amounts: lines.map(row => row.cents),
        mismatch: !target || lines.length !== 1 || lines[0].cents !== target.cents });
      const gap = lines.reduce((total, row) => total + row.cents, 0) - (target?.cents ?? 0);
      excess += Math.max(0, gap);
      missing += Math.max(0, -gap);
      if (!target) issues.push(lot + " absent du registre de cette société.");
      if (!lines.length) issues.push(lot + " manquant dans les lignes reçues.");
      if (lines.length > 1) issues.push(target && gap === 0
        ? lot + " · Montant réparti sur " + lines.length + " lignes."
        : lot + " en doublon (" + lines.length + " lignes).");
      if (target && lines.some(row => row.cents !== target.cents)) {
        issues.push(lot + " · Loyer attendu de " + euros.format(target.cents / 100) + ".");
      }
    }
    const sum = (list: Unit[]) => list.reduce((total, row) => total + row.cents, 0);
    return {
      company, lots, issues, excess, missing, ok: issues.length === 0, count: received.length,
      target: expected.length, cents: sum(received), delta: sum(received) - sum(expected),
    };
  });
}

// Grille pédagogique fixe. Le test vérifie la cohérence avec la grille publique et les limites.
export const samplePlans = [
  { name: "Starter", lots: 20, companies: 1, users: 2, price: 19 },
  { name: "Pro", lots: 50, companies: 3, users: 5, price: 79 },
  { name: "Enterprise", lots: -1, companies: -1, users: -1, price: 199 },
];

const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

export function PortfolioPractice() {
  const { activeSociety } = useSociety();
  return (
    <div key={activeSociety?.id} className="space-y-3">
      <ImportPractice />
      <PortalPractice />
      <StoragePractice />
    </div>
  );
}

function ImportPractice() {
  const [index, setIndex] = useState(0);
  const [fixed, setFixed] = useState(false);
  const [users, setUsers] = useState(2);
  const example = exercises[index];
  const [corrected, setCorrected] = useState<string[]>([]);
  const [undone, setUndone] = useState<string[]>([]);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const correctionFields = useRef(new Map<string, HTMLInputElement>());
  const sameLot = (left: Unit, right: Unit) => left.company === right.company && left.lot === right.lot;
  const changes = example.byLot ? example.ledger.flatMap(target => {
    const lines = example.rows.filter(row => sameLot(row, target));
    if (lines.length === 1 && lines[0].cents === target.cents) return [];
    const key = JSON.stringify([target.company, target.lot]);
    const action = !lines.length ? "Rétablir le lot manquant" : lines.length > 1 ? (example.split ? "Regrouper les deux lignes" : "Remplacer les copies par une seule ligne") :
      `Remplacer ${euros.format(lines[0].cents / 100)} par ${euros.format(target.cents / 100)}`;
    return [{ key, target, action }];
  }) : [];
  function correctedRows(keys: string[]) {
    const applied = changes.filter(change => keys.includes(change.key));
    return [
      ...example.rows.filter(row => !applied.some(change => sameLot(change.target, row))),
      ...applied.map(change => change.target),
    ];
  }
  const rows = fixed ? example.ledger : correctedRows(corrected);
  const report = reconcile(example.ledger, rows);
  const remainingIssues = report.flatMap(item => item.lots).filter(item => item.mismatch).length;
  const affected = report.filter(item => !item.ok).map(item => item.company);
  const ready = affected.length === 0;
  const visible = issuesOnly && !ready ? report.filter(item => !item.ok) : report;
  const delta = report.reduce((total, item) => total + item.delta, 0);
  const estimates = estimatePlans(rows.length, users, report.length);
  const selected = estimates.findIndex(option => option.reasons.length === 0);
  const plan = estimates[selected]?.plan;

  return (
    <details className="rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Essayer une reprise fictive</summary>
      <div className="mt-4 space-y-4">
        <p>Exercice sans fichier ni enregistrement. Comparez les lots et les loyers mensuels à un registre fictif avant d’estimer un abonnement.</p>
        <label className="block">Exemple à vérifier
          <select className="mt-1 block w-full rounded-md border bg-background p-2" value={index}
            onChange={event => { setIndex(Number(event.target.value)); setFixed(false); setUsers(2); setCorrected([]); setUndone([]); setIssuesOnly(false); }}>
            {exercises.map((item, i) => <option key={item.title} value={i}>{item.title}</option>)}
          </select>
        </label>
        {report.length > 1 && !ready && (
          <Button type="button" variant="outline" aria-pressed={issuesOnly}
            className="h-auto min-h-11 max-w-full whitespace-normal"
            onClick={() => setIssuesOnly(value => !value)}>
            {issuesOnly ? "Afficher toutes les sociétés" : "Voir seulement les écarts"}
          </Button>
        )}
        <div className="space-y-2" aria-live="polite">
          {issuesOnly && !ready && (
            <p>{visible.length} sur {report.length} sociétés affichées. Les calculs incluent toutes les sociétés.</p>
          )}
          {!ready && (
            <p className="rounded-md border p-3">
              <strong>{affected.length === 1 ? "Société à vérifier" : "Sociétés à vérifier"} · {affected.join(", ")}</strong><br />
              {example.split ? "Le montant est juste, mais le lot figure sur deux lignes." : delta === 0
                ? (example.byLot && changes.length === 2
                  ? "Le total mensuel est juste, mais deux erreurs de loyer se compensent."
                  : "Le total mensuel est juste, mais la répartition des lots est incorrecte.")
                : `Écart mensuel global · ${euros.format(Math.abs(delta) / 100)} ${delta > 0 ? "en trop" : "en moins"}.`}
            </p>
          )}
          {!ready && (
            <p>Par lot · Excédents {euros.format(report.reduce((sum, item) => sum + item.excess, 0) / 100)}
              {" · "}Manques {euros.format(report.reduce((sum, item) => sum + item.missing, 0) / 100)}</p>
          )}
          <p>Contrôle global · {remainingIssues} {remainingIssues === 1 ? "lot en anomalie" : "lots en anomalie"} · {report.length - affected.length}/{report.length} sociétés conformes</p>
          {visible.map(item => (
            <p key={item.company} className="rounded-md bg-muted p-3">
              <strong>{item.company} · {item.ok ? "Conforme" : "À vérifier"}</strong><br />
              {item.count} lignes pour {item.target} lots attendus · {euros.format(item.cents / 100)} par mois<br />
              Registre · {euros.format((item.cents - item.delta) / 100)} par mois<br />
              Écart · {item.delta > 0 ? "+" : ""}{euros.format(item.delta / 100)}
              {item.issues.map(issue => <span className="block font-medium" key={issue}>{issue}</span>)}
            </p>
          ))}
          {!ready && <p>{example.advice}</p>}
          {ready && <p>Registre vérifié · {rows.length} lots. Pour préparer la reprise, commencez par les immeubles, puis rattachez les lots à leur société.</p>}
        </div>
        <LotReview key={index} report={report} original={example.rows}
          onLocate={example.byLot ? key => correctionFields.current.get(key)?.focus() : undefined} />
        {example.advice && <CorrectionPreview key={"preview-" + index} ledger={example.ledger} original={example.rows}
          report={report} changes={changes} corrected={corrected} correctedRows={correctedRows}
          locate={key => correctionFields.current.get(key)?.focus()} />}
        {example.byLot && (
          <fieldset className="min-w-0 space-y-2">
            <legend className="font-medium">Corrections fictives par lot</legend>
            {changes.map(({ key, action, target }) => (
              <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border p-3">
                <input type="checkbox" className="size-5 shrink-0" checked={corrected.includes(key)}
                  ref={node => {
                    if (node) correctionFields.current.set(key, node);
                    else correctionFields.current.delete(key);
                  }}
                  onChange={event => {
                    const checked = event.target.checked;
                    setUndone([]);
                    setCorrected(previous => checked ? [...previous, key] : previous.filter(id => id !== key));
                  }} />
                <span>{target.company} {target.lot} · {action}</span>
              </label>
            ))}
            <p role="status">{corrected.length} sur {changes.length} corrections appliquées</p>
            <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
              disabled={!corrected.length} onClick={() => {
                setUndone([...undone, corrected[corrected.length - 1]]);
                setCorrected(corrected.slice(0, -1));
              }}>
              Annuler la dernière correction
            </Button>
            <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
              disabled={!undone.length} onClick={() => {
                setCorrected([...corrected, undone[undone.length - 1]]);
                setUndone(undone.slice(0, -1));
              }}>
              Rétablir la correction
            </Button>
          </fieldset>
        )}
        {example.advice && !example.byLot && <Button className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline" type="button" onClick={() => setFixed(!fixed)}>
          {fixed ? "Revoir l’écart initial" : "Appliquer la correction fictive"}
        </Button>}
        {ready && plan && (
          <div className="space-y-2 border-t pt-3">
            <label>Utilisateurs fictifs
              <select className="ml-2 rounded-md border bg-background p-2" value={users} onChange={event => setUsers(Number(event.target.value))}>
                {[1, 2, 3, 4, 5, 6].map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
            <div role="status" className="space-y-2">
              <p className="font-medium">Simulation · {plan.name} · {plan.price} € HT/mois</p>
              <p>Sur 12 mois au même tarif · {euros.format(plan.price * 12)} HT</p>
              <p>{report.length} {report.length === 1 ? "société" : "sociétés"} · {rows.length} lots · {users} {users === 1 ? "utilisateur" : "utilisateurs"}</p>
              {selected === 0 ? <p>Vos besoins tiennent dans la première formule.</p> : (
                <>
                  <p>Limites dépassées dans les formules précédentes</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {estimates.slice(0, selected).map(({ plan: lower, reasons }) => (
                      <li key={lower.name}>{lower.name} · {reasons.join(" · ")}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
            <BudgetPractice key={index} plan={plan} lots={rows.length} companies={report.length} users={users} onUsers={setUsers} />
            <SubscriptionPractice key={index + "-" + users} offers={estimates} />
            <p className="text-muted-foreground">Estimation pour un même propriétaire selon le nombre de sociétés, lots et utilisateurs. Hors options, sans devis ni souscription.</p>
          </div>
        )}
      </div>
    </details>
  );
}

type Report = ReturnType<typeof reconcile>;

function CorrectionPreview({ ledger, original, report, changes, corrected, correctedRows, locate }: {
  ledger: Unit[];
  original: Unit[];
  report: Report;
  changes: { key: string; target: Unit }[];
  corrected: string[];
  correctedRows: (keys: string[]) => Unit[];
  locate: (key: string) => void;
}) {
  const [choice, setChoice] = useState("all");
  const [affectedOnly, setAffectedOnly] = useState(false);
  const selected = changes.find(change => change.key === choice);
  const toggled = corrected.includes(choice) ? corrected.filter(key => key !== choice) : [...corrected, choice];
  const rows = selected ? correctedRows(toggled) : choice === "original" ? original : ledger;
  const after = reconcile(ledger, rows);
  const count = (item: Report[number]) => item.lots.filter(lot => lot.mismatch).length;
  const comparisons = report.map(before => {
    const next = after.find(item => item.company === before.company)!;
    const variation = next.cents - before.cents;
    const changed = before.lots.some(lot => {
      const match = next.lots.find(item => item.lot === lot.lot);
      return !match || match.amounts.length !== lot.amounts.length ||
        lot.amounts.some((amount, index) => amount !== match.amounts[index]);
    }) || next.lots.length !== before.lots.length;
    return { before, next, variation, changed };
  });
  const visible = comparisons.filter(item => !affectedOnly || item.changed);
  const variation = comparisons.reduce((sum, item) => sum + item.variation, 0);
  const total = (list: Report) => list.reduce((sum, item) => sum + count(item), 0);
  const money = (value: number) => (value > 0 ? "+" : "") + euros.format(value / 100);
  const control = "min-h-11 h-auto max-w-full whitespace-normal";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-3 font-medium">Prévisualiser les corrections</summary>
      <div className="space-y-2">
        <p>Comparez avec votre exercice en cours. Cet aperçu ne coche aucune case et ne valide pas le registre.</p>
        <label className="block">Hypothèse à prévisualiser
          <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            value={choice} onChange={event => setChoice(event.target.value)}>
            <option value="all">Tout corriger</option>
            <option value="original">Revenir au fichier initial</option>
            {changes.map(({ key, target }) => <option key={key} value={key}>
              {corrected.includes(key) ? "Retirer" : "Corriger"} · {target.company} {target.lot}
            </option>)}
          </select>
        </label>
        {selected && <Button type="button" className={control} variant="outline"
          onClick={() => locate(selected.key)}>Rejoindre la case sans la modifier</Button>}
        {report.length > 1 && <Button type="button" className={control} variant="outline"
          aria-pressed={affectedOnly} onClick={() => setAffectedOnly(!affectedOnly)}>
          {affectedOnly ? "Inclure les sociétés inchangées" : "Masquer les sociétés inchangées"}
        </Button>}
        <div aria-live="polite" className="space-y-2">
          <div className="rounded-md bg-muted p-3">
            <p>Lots à vérifier sur l’ensemble · {total(report)} → {total(after)}</p>
            <p>Variation mensuelle globale · {money(variation)}</p>
            {variation === 0 && comparisons.some(item => item.variation !== 0) &&
              <p>Des variations entre sociétés se compensent. Vérifiez le rattachement de chaque lot.</p>}
            {comparisons.every(item => !item.changed) ? <p>Aucune différence avec la situation actuelle.</p> :
              total(after) === 0 ? <p>Cette hypothèse résoudrait toutes les anomalies.</p> :
                <p>Des anomalies resteraient à traiter.</p>}
          </div>
          {visible.map(({ before, next, variation, changed }) => (
            <div key={before.company} className="rounded-md border p-3">
              <strong>Aperçu {before.company} · {changed ? "modification simulée" : "sans changement"}</strong>
              <p>Nombre de lignes · {before.count} → {next.count}</p>
              <p>Loyers mensuels · {euros.format(before.cents / 100)} → {euros.format(next.cents / 100)}</p>
              <p>Variation · {money(variation)}</p>
              <p>Lots à vérifier · {count(before)} → {count(next)}</p>
              {changed && variation === 0 && <p>Le contenu change malgré un total identique.</p>}
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}

function LotReview({ report, original, onLocate }: {
  report: ReturnType<typeof reconcile>;
  original: Unit[];
  onLocate?: (key: string) => void;
}) {
  const [kind, setKind] = useState("");
  const [company, setCompany] = useState("");
  const lotField = useRef<HTMLSelectElement>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [choice, setChoice] = useState("");
  const [sortByGap, setSortByGap] = useState(false);
  const [reference, setReference] = useState("");
  const [line, setLine] = useState("");
  const [direction, setDirection] = useState("");
  const [marks, setMarks] = useState<Record<string, string>>({});
  const reviewSelect = useRef<HTMLSelectElement>(null);
  const [reviewFilter, setReviewFilter] = useState("");
  const [backup, setBackup] = useState<typeof marks | null>(null);
  type Lot = Report[number]["lots"][number];
  const identity = (item: Lot) => JSON.stringify([item.company, item.lot]);
  const content = (item: Lot) => JSON.stringify([item.expected, item.amounts]);
  function review(item: Lot) {
    const saved = marks[identity(item)];
    return saved === undefined ? "new" : saved === content(item) ? "read" : "changed";
  }
  function toggleMark(item: Lot) {
    const updated = { ...marks };
    if (review(item) === "read") delete updated[identity(item)];
    else updated[identity(item)] = content(item);
    setMarks(updated);
    setBackup(null);
  }
  const source = original[Number(line) - 1];
  const scoped = report.filter(item => !company || item.company === company).flatMap(item => item.lots);
  const gap = (item: typeof scoped[number]) => item.amounts.reduce((sum, value) => sum + value, 0) - (item.expected ?? 0);
  if (sortByGap) scoped.sort((left, right) => Math.abs(gap(right)) - Math.abs(gap(left)));
  const candidates = scoped.filter(item => {
    if (reference.trim() && item.lot.toUpperCase() !== reference.trim().toUpperCase()) return false;
    if (line && (!source || item.company !== source.company || item.lot !== source.lot)) return false;
    if (direction === "more" && gap(item) <= 0) return false;
    if (direction === "less" && gap(item) >= 0) return false;
    if (direction === "balanced" && (!item.mismatch || gap(item) !== 0)) return false;
    if (kind === "missing") return !item.amounts.length;
    if (kind === "extra") return item.expected === undefined;
    if (kind === "duplicate") return item.amounts.length > 1;
    if (kind === "rent") return item.amounts.length === 1 && item.expected !== undefined && gap(item) !== 0;
    return !onlyErrors || item.mismatch;
  });
  const lots = candidates.filter(item => !reviewFilter ||
    (reviewFilter === "pending" ? review(item) !== "read" : review(item) === reviewFilter));
  const readCount = candidates.filter(item => review(item) === "read").length;
  const changedCount = candidates.filter(item => review(item) === "changed").length;
  const label = (item: Pick<Unit, "company" | "lot">) => item.lot + " (" + item.company + ")";
  const current = lots.find(item => label(item) === choice) ?? lots[0];
  const position = lots.indexOf(current);
  const nextPending = [...lots.slice(position + 1), ...lots.slice(0, position)]
    .find(item => review(item) !== "read" && item !== current);
  const next = [...lots.slice(position + 1), ...lots.slice(0, position)]
    .find(item => item.mismatch && item !== current);
  const previous = [...lots.slice(0, position), ...lots.slice(position + 1)].reverse()
    .find(item => item.mismatch && item !== current);
  const over = lots.reduce((total, item) => total + Math.max(0, gap(item)), 0);
  const under = lots.reduce((total, item) => total + Math.max(0, -gap(item)), 0);
  const search = useRef<HTMLInputElement>(null);
  const field = "block min-h-11 w-full rounded-md border bg-background p-2 text-base";
  const difference = current ? gap(current) : 0;
  const sourceLines = original.flatMap((row, i) =>
    current && row.company === current.company && row.lot === current.lot ? [i + 1] : []);
  // Un rattachement corrigé peut faire disparaître entièrement une clé société/lot.
  const removed = original.filter((row, i) =>
    (!company || row.company === company) &&
    !scoped.some(item => item.company === row.company && item.lot === row.lot) &&
    original.findIndex(other => other.company === row.company && other.lot === row.lot) === i
  ).map(row => ({ company: row.company, lot: row.lot, amounts: [] as number[] }));
  const changes = [...scoped, ...removed].flatMap(item => {
    const before = original.filter(row => row.lot === item.lot && row.company === item.company).map(row => row.cents);
    if (before.length === item.amounts.length && before.every((value, i) => value === item.amounts[i])) return [];
    return [{ name: label(item), before, after: item.amounts }];
  });
  const amounts = (values: number[]) => values.map(value => euros.format(value / 100)).join(" + ") || "aucune ligne";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-2 font-medium">Comparer les lots au registre</summary>
      {report.length > 1 && (
        <label className="mb-2 block">Société à examiner
          <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            value={company} onChange={event => { setCompany(event.target.value); setChoice(""); }}>
            <option value="">Toutes les sociétés</option>
            {report.map(item => <option key={item.company}>{item.company}</option>)}
          </select>
        </label>
      )}
      <Button type="button" variant="outline" className="min-h-11" onClick={() => { setOnlyErrors(!onlyErrors); setKind(""); setChoice(""); }}>
        {onlyErrors ? "Tous les lots" : "Lots en anomalie"}
      </Button>
      {onlyErrors && (
        <label className="mt-2 block">Type d’anomalie
          <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            value={kind} onChange={event => { setKind(event.target.value); setChoice(""); }}>
            <option value="">Tous les types</option>
            <option value="missing">Lot manquant</option>
            <option value="duplicate">Lignes multiples</option>
            <option value="rent">Écart de loyer</option>
            <option value="extra">Hors registre</option>
          </select>
        </label>
      )}
      <label className="mt-2 block">Ordre des lots
        <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
          value={sortByGap ? "gap" : "register"} onChange={event => {
            setSortByGap(event.target.value === "gap");
            setChoice("");
          }}>
          <option value="register">Ordre du registre</option>
          <option value="gap">Plus gros écarts</option>
        </select>
      </label>
      <details className="my-2 rounded-md border p-2">
        <summary className="cursor-pointer py-3">Rechercher dans le registre</summary>
        <div className="space-y-2">
          <label className="block">Référence exacte du lot
            <input ref={search} className={field} placeholder="L1" value={reference} maxLength={24}
              onChange={event => { setReference(event.target.value); setChoice(""); }} />
          </label>
          <label className="block">Ligne du fichier initial
            <select className={field} value={line} onChange={event => { setLine(event.target.value); setChoice(""); }}>
              <option value="">Toutes les lignes</option>
              {original.map((row, i) => <option key={i} value={i + 1}>{i + 1} · {row.company} {row.lot}</option>)}
            </select>
          </label>
          <label className="block">Sens de l’écart
            <select className={field} value={direction} onChange={event => { setDirection(event.target.value); setChoice(""); }}>
              <option value="">Tous les montants</option>
              <option value="more">En trop</option>
              <option value="less">En moins</option>
              <option value="balanced">Anomalie à montant exact</option>
            </select>
          </label>
        </div>
      </details>
      <details className="my-2 rounded-md border p-2">
        <summary className="cursor-pointer py-3">Suivre ma relecture</summary>
        <div className="space-y-2">
          <p>Un lot relu peut rester en anomalie. Les repères suivent les montants de chaque lot dans cet exercice uniquement.</p>
          <div aria-live="polite">
            <p>Avant le filtre de relecture · {readCount}/{candidates.length} lots relus, dont {candidates.filter(item =>
              item.mismatch && review(item) === "read").length} en anomalie.</p>
            <p>Modifiés depuis la relecture · {changedCount}</p>
          </div>
          <label className="block">État de relecture
            <select ref={reviewSelect} className={field} value={reviewFilter}
              onChange={event => { setChoice(""); setReviewFilter(event.target.value); }}>
              <option value="">Tous les états</option>
              <option value="pending">À lire ou à revoir</option>
              <option value="changed">Modifiés depuis la relecture</option>
              <option value="read">Relus à jour</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline"
              disabled={!Object.keys(marks).length} onClick={() => {
                setBackup(marks); setMarks({}); setReviewFilter(""); setChoice("");
              }}>Effacer les repères de l’exercice</Button>
            {backup && <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline"
              onClick={() => { setMarks(backup); setBackup(null); }}>Annuler l’effacement des repères</Button>}
          </div>
        </div>
      </details>
      {(reference.trim() || line || direction || company || kind || onlyErrors || sortByGap || reviewFilter) && (
        <div className="space-y-1">
          <p className="break-words">Sélection · {[company, reference.trim(), line && "ligne " + line,
            direction === "more" ? "en trop" : direction === "less" ? "en moins" : direction && "anomalie à montant exact",
            reviewFilter === "pending" ? "à lire ou à revoir" : reviewFilter === "changed" ? "modifiés" : reviewFilter && "relus",
            onlyErrors && "anomalies", sortByGap && "écarts décroissants"].filter(Boolean).join(" · ")}</p>
          <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline"
            onClick={event => {
              const panel = search.current?.closest("details");
              if (panel?.open) search.current?.focus();
              else event.currentTarget.closest("details")?.querySelector("summary")?.focus();
              setReference(""); setLine(""); setDirection(""); setCompany(""); setKind("");
              setChoice(""); setOnlyErrors(false); setSortByGap(false); setReviewFilter("");
            }}>Réinitialiser la vue des lots</Button>
        </div>
      )}
      {lots.length > 0 && <div aria-live="polite" className="mt-2 rounded-md bg-muted p-2">
        <p>Sur la sélection · {lots.filter(item => item.mismatch).length} à vérifier sur {lots.length}</p>
        <p>Excédent cumulé · {euros.format(over / 100)}</p>
        <p>Manque cumulé · {euros.format(under / 100)}</p>
        {over > 0 && under > 0 && <p>Les écarts se compensent {over === under ? "entièrement" : "en partie"}.
          Montant compensé · {euros.format(Math.min(over, under) / 100)}</p>}
      </div>}
      {current ? (
        <>
          <label className="mt-2 block">Lot à examiner
            <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
              ref={lotField} value={label(current)} onChange={event => setChoice(event.target.value)}>
              {lots.map(item => <option key={label(item)}>{label(item)}</option>)}
            </select>
          </label>
          <div className="mt-2 space-y-2 rounded-md border p-2">
            <p aria-live="polite">{label(current)} · {review(current) === "read" ? "Relu à jour" :
              review(current) === "changed" ? "Contenu modifié, à relire" : "Pas encore relu"}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
                onClick={() => {
                  toggleMark(current);
                  if (reviewFilter) {
                    setChoice(nextPending ? label(nextPending) : "");
                    if (lots.length > 1) lotField.current?.focus();
                    else {
                      const panel = reviewSelect.current?.closest("details");
                      if (panel) panel.open = true;
                      reviewSelect.current?.focus();
                    }
                  }
                }}>{review(current) === "read" ? "Retirer le repère" : "Marquer comme relu"}</Button>
              <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
                disabled={!nextPending} onClick={() => {
                  if (nextPending) setChoice(label(nextPending));
                  lotField.current?.focus();
                }}>Prochain lot à relire</Button>
            </div>
          </div>
          <Button type="button" variant="outline" className="mt-2 min-h-11" disabled={!next}
            onClick={() => {
              if (next) setChoice(label(next));
              lotField.current?.focus();
            }}>Anomalie suivante</Button>
          <Button type="button" variant="outline" className="mt-2 min-h-11" disabled={!previous}
            onClick={() => {
              if (previous) setChoice(label(previous));
              lotField.current?.focus();
            }}>Anomalie précédente</Button>
          {onLocate && current.mismatch && (
            <Button type="button" variant="outline" className="mt-2 h-auto min-h-11 max-w-full whitespace-normal"
              onClick={() => onLocate(JSON.stringify([current.company, current.lot]))}>Aller à la correction</Button>
          )}
          <div role="status" className="mt-2">
            <p>{lots.length} {lots.length === 1 ? "lot proposé" : "lots proposés"}</p>
            <p>Écart du lot · {difference === 0 ? "0,00 €" :
              `${euros.format(Math.abs(difference) / 100)} ${difference > 0 ? "en trop" : "en moins"}`}</p>
            <p>Lignes d’origine · {sourceLines.join(", ") || "aucune"}</p>
            <p>Montant attendu · {current.expected === undefined ? "lot hors registre" : euros.format(current.expected / 100)}</p>
            <p>Lignes reçues · {current.amounts.map(value => euros.format(value / 100)).join(" + ") || "aucune"}</p>
          </div>
        </>
      ) : <p role="status">{reviewFilter && candidates.length
        ? reviewFilter === "pending" ? "Tous les lots de cette sélection ont été relus. Les anomalies restent à vérifier."
          : "Aucun lot dans cet état de relecture."
        : reference.trim() || line || direction
        ? "Aucun lot pour cette sélection. Réinitialisez la vue pour retrouver les autres lots."
        : kind ? "Aucun lot pour ce filtre." : company ? "Aucune anomalie dans cette société." : "Aucune anomalie restante."}</p>}
      {changes.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer py-3 font-medium">Avant et après correction ({changes.length})</summary>
          {changes.map(change => (
            <p key={change.name} className="border-t py-2">
              <strong>{change.name}</strong><br />
              Avant · {amounts(change.before)}<br />
              Après · {amounts(change.after)}
            </p>
          ))}
        </details>
      )}
    </details>
  );
}

function estimatePlans(lots: number, users: number, companies: number) {
  return samplePlans.map(plan => {
    const reasons = usageExceedsPlan(plan, { lots, users });
    if (plan.companies !== -1 && companies > plan.companies) {
      reasons.push(`${companies} sociétés (limite : ${plan.companies})`);
    }
    return { plan, reasons };
  });
}

function BudgetPractice({ plan, lots, companies, users, onUsers }: {
  onUsers: (count: number) => void;
  plan: typeof samplePlans[number];
  lots: number;
  companies: number;
  users: number;
}) {
  const [extra, setExtra] = useState(0);
  const [limit, setLimit] = useState(0);
  const [additionalUsers, setAdditionalUsers] = useState(0);
  const [additionalCompanies, setAdditionalCompanies] = useState(0);
  const [start, setStart] = useState(1);
  const inputs = { extra, additionalUsers, additionalCompanies, start, limit, users };
  const [saved, setSaved] = useState<{ description: string; total: number; costs: number[]; inputs: typeof inputs } | null>(null);
  const projected = estimatePlans(lots + extra, users + additionalUsers, companies + additionalCompanies).find(item => !item.reasons.length)?.plan;
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const schedule = (change: number) => months.map(month => month < change ? plan.price : projected?.price ?? 0);
  const costs = schedule(start);
  const total = costs.reduce((sum, price) => sum + price, 0);
  const over = costs.flatMap((price, i) => limit && price > limit ? [i + 1] : []);
  const annualCost = (month: number) => schedule(month).reduce((sum, price) => sum + price, 0);
  const earliest = limit && projected ? months.find(month => annualCost(month) <= limit * 12) : undefined;
  const description = `${lots + extra} lots · Sociétés (${companies + additionalCompanies}) · Utilisateurs (${users + additionalUsers}) · dès le mois ${start}`;
  const capacity = (max: number, used: number) => max === -1 ? "sans plafond" : max - used;
  const field = "mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-2 font-medium">Anticiper le budget</summary>
      <div className="space-y-3">
        <p>Places restantes dans la formule actuelle</p>
        <p>Lots · {capacity(plan.lots, lots)}<br />Sociétés · {capacity(plan.companies, companies)}<br />
          Utilisateurs · {capacity(plan.users, users)}</p>
        <label className="block">Lots supplémentaires
          <select className={field} value={extra} onChange={event => setExtra(Number(event.target.value))}>
            {[0, 1, 5, 10, 20, 30, 31].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <label className="block">Utilisateurs supplémentaires
          <select className={field} value={additionalUsers} onChange={event => setAdditionalUsers(Number(event.target.value))}>
            {[0, 1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <label className="block">Sociétés supplémentaires
          <select className={field} value={additionalCompanies} onChange={event => setAdditionalCompanies(Number(event.target.value))}>
            {[0, 1, 2, 3].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <label className="block">Premier mois du changement
          <select className={field} value={start} onChange={event => setStart(Number(event.target.value))}>
            {months.map(month => <option key={month} value={month}>Mois {month}</option>)}
          </select>
        </label>
        <label className="block">Budget mensuel HT
          <select className={field} value={limit} onChange={event => setLimit(Number(event.target.value))}>
            <option value="0">Sans objectif</option>
            {[19, 50, 79, 100, 199, 250].map(n => <option key={n} value={n}>{n} €</option>)}
          </select>
        </label>
        <div role="status" className="space-y-1">
          {projected ? (
            <>
              <p>Projection pour {lots + extra} lots · {projected.name} à {euros.format(projected.price)} HT/mois</p>
              <p>{projected.price === plan.price ? "Coût inchangé." :
                `Hausse sur 12 mois · ${euros.format(total - 12 * plan.price)} HT`}</p>
              <p>Coût des 12 mois · {euros.format(total)} HT</p>
              <p>{start - 1} mois au tarif actuel puis {13 - start} mois au tarif projeté.</p>
              {limit > 0 && <p>{limit === projected.price ? "Budget atteint exactement." :
                `${limit > projected.price ? "Marge" : "Dépassement"} par mois · ${euros.format(Math.abs(limit - projected.price))} HT`}</p>}
            </>
          ) : <p>Aucune formule adaptée.</p>}
        </div>
        {projected && <MonthlyBudget key={Number(!!limit) + "-" + Number(!!saved)} costs={costs} start={start} before={plan.name} after={projected.name}
          limit={limit} reference={saved?.costs} />}
        {projected && (
          <details>
            <summary className="cursor-pointer py-3 font-medium">Dépenses par trimestre</summary>
            {[0, 3, 6, 9].map(offset => (
              <p key={offset}>T{offset / 3 + 1} · {euros.format(costs.slice(offset, offset + 3).reduce((sum, price) => sum + price, 0))} HT</p>
            ))}
          </details>
        )}
        {limit > 0 && projected && (
          <div role="status" className="rounded-md bg-muted p-2">
            <p>{over.length ? `Plafond dépassé dès le mois ${over[0]} · ${over.length} mois sur 12` : "Aucun mois au-dessus du plafond."}</p>
            <p>Sur l’année · {total === limit * 12 ? "budget atteint exactement" :
              `${euros.format(Math.abs(limit * 12 - total))} HT ${total > limit * 12 ? "de dépassement" : "disponibles"}`}</p>
          </div>
        )}
        {projected && (
          <details>
            <summary className="cursor-pointer py-3 font-medium">Comparer les dates de changement</summary>
            {limit > 0 && (
              <div role="status" className="space-y-2">
                <p>{earliest ? `Premier mois compatible avec l’enveloppe annuelle · mois ${earliest}` :
                  "Aucun changement dans les douze mois ne respecte cette enveloppe."}</p>
                {projected.price > limit && <p>Le tarif projeté dépasse le plafond mensuel, même en cas de report.</p>}
                {earliest && <Button type="button" className="min-h-11" disabled={earliest === start}
                  onClick={() => setStart(earliest)}>Choisir le mois {earliest}</Button>}
              </div>
            )}
            <p className="my-2">Coût HT des douze mois selon la date choisie</p>
            <ol>
              {months.map(month => (
                <li key={month} className="flex flex-wrap justify-between gap-x-2 py-1 tabular-nums">
                  <span>Mois {month}{month === start ? " (choisi)" : ""}</span>
                  <span>{euros.format(annualCost(month))}</span>
                </li>
              ))}
            </ol>
          </details>
        )}
        <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
          onClick={() => {
            setExtra(0);
            setAdditionalUsers(0);
            setAdditionalCompanies(0);
            setStart(1);
            setLimit(0);
          }}>Réinitialiser la projection</Button>
        {projected && !saved && (
          <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
            onClick={() => setSaved({ description, total, costs, inputs })}>Garder pour comparer</Button>
        )}
        {saved && (
          <div className="space-y-2 rounded-md bg-muted p-2">
            <p>Repère temporaire · {saved.description} · {euros.format(saved.total)} HT sur 12 mois</p>
            <p role="status">{total === saved.total ? "Même coût sur 12 mois." :
              `${euros.format(Math.abs(total - saved.total))} HT de ${total > saved.total ? "plus" : "moins"} que le repère sur 12 mois.`}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => {
                const prior = saved.inputs;
                onUsers(prior.users);
                setExtra(prior.extra);
                setAdditionalUsers(prior.additionalUsers);
                setAdditionalCompanies(prior.additionalCompanies);
                setLimit(prior.limit);
                setStart(prior.start);
              }}>Reprendre le repère</Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setSaved(null)}>Effacer le repère</Button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

function MonthlyBudget({ costs, start, before, after, limit, reference }: {
  costs: number[];
  start: number;
  before: string;
  after: string;
  limit: number;
  reference?: number[];
}) {
  const [quarter, setQuarter] = useState(0);
  const [onlyOver, setOnlyOver] = useState(false);
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [byCost, setByCost] = useState(false);
  // Les cumuls conservent les mois masqués et restent chronologiques.
  const rows = costs.map((price, i) => ({
    month: i + 1,
    plan: i + 1 < start ? before : after,
    price,
    running: costs.slice(0, i + 1).reduce((sum, value) => sum + value, 0),
    difference: reference ? price - reference[i] : 0,
  }));
  const firstDeficit = limit > 0 && rows.find(row => row.running > row.month * limit);
  const shown = rows.filter(row =>
    (!quarter || Math.ceil(row.month / 3) === quarter) &&
    (!limit || !onlyOver || row.price > limit) &&
    (!reference || !onlyChanges || row.difference !== 0));
  if (byCost) shown.sort((a, b) => b.price - a.price || a.month - b.month);
  const subtotal = shown.reduce((sum, row) => sum + row.price, 0);
  const excess = shown.reduce((sum, row) => sum + Math.max(0, row.price - limit), 0);
  const gap = shown.reduce((sum, row) => sum + row.difference, 0);
  const variation = (delta: number) => delta === 0 ? "identique au repère" :
    `${delta > 0 ? "Hausse" : "Économie"} de ${euros.format(Math.abs(delta))} par rapport au repère`;
  const option = "flex min-h-11 items-center gap-2";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-3 font-medium">Suivre le budget mois par mois</summary>
      <div className="space-y-2">
        <p>Montants HT. Le cumul part du mois 1 et inclut les mois masqués.</p>
        {limit > 0 && <p>{firstDeficit
          ? `Premier dépassement du budget cumulé · mois ${firstDeficit.month}`
          : "Le budget cumulé reste respecté sur les douze mois."}</p>}
        <label className="block">Période à afficher
          <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            value={quarter} onChange={event => setQuarter(Number(event.target.value))}>
            <option value="0">Année entière</option>
            {[1, 2, 3, 4].map(q => <option key={q} value={q}>Trimestre {q}</option>)}
          </select>
        </label>
        {limit > 0 && <label className={option}>
          <input type="checkbox" checked={onlyOver} onChange={event => setOnlyOver(event.target.checked)} />
          Mois au-dessus du plafond
        </label>}
        {reference && <label className={option}>
          <input type="checkbox" checked={onlyChanges} onChange={event => setOnlyChanges(event.target.checked)} />
          Mois différents du repère
        </label>}
        <label className={option}>
          <input type="checkbox" checked={byCost} onChange={event => setByCost(event.target.checked)} />
          Mois les plus chers en premier
        </label>
        <div className="rounded-md bg-muted p-3" aria-live="polite">
          {shown.length ? <>
            <p>Sélection de {shown.length} mois · {euros.format(subtotal)} HT</p>
            {limit > 0 && <p>Total des dépassements sans compensation · {euros.format(excess)} HT</p>}
            {reference && <p>Écart de la sélection · {variation(gap)}</p>}
          </> : <p>Aucun mois pour ces filtres. La projection reste inchangée.</p>}
        </div>
        <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline"
          onClick={() => { setQuarter(0); setOnlyOver(false); setOnlyChanges(false); setByCost(false); }}>
          Effacer les filtres mensuels
        </Button>
        <ol className="divide-y">
          {shown.map(row => (
            <li key={row.month} className="py-2 tabular-nums">
              <strong>Mois {row.month} · {row.plan} à {euros.format(row.price)}</strong>
              <p>Cumul · {euros.format(row.running)}</p>
              {limit > 0 && <p>{row.price === limit ? "Plafond mensuel atteint" :
                `${row.price > limit ? "Excédent mensuel" : "Disponible ce mois"} · ${euros.format(Math.abs(row.price - limit))}`}</p>}
              {reference && <p>Ce mois · {variation(row.difference)}</p>}
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
