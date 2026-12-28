"use client";

import { useState } from "react";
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

export const exercises = [
  { title: "Première société", ledger: single, rows: single },
  { title: "Doublon de lot", ledger: single, rows: [...single, single[0]], advice: "Vérifiez les deux lignes Atlas L1 et écartez la copie." },
  { title: "Lot manquant", ledger: group, rows: group.slice(0, -1), advice: "Rétablissez le lot Delta L12 depuis le registre." },
  { title: "Écart de loyer", ledger: group, rows: [{ ...group[0], cents: 85000 }, ...group.slice(1)], advice: "Contrôlez le bail Atlas L1 et rétablissez les 25 centimes manquants." },
  { title: "Grande reprise", ledger: large, rows: large.map((row, i) => i === 50 ? { ...row, company: "Delta" } : row), advice: "Rattachez L19 à Orme au lieu de Delta. Le total global masque cet écart." },
];

export function reconcile(ledger: Unit[], rows: Unit[]) {
  return Array.from(new Set([...ledger, ...rows].map(row => row.company)), company => {
    const expected = ledger.filter(row => row.company === company);
    const received = rows.filter(row => row.company === company);
    const issues: string[] = [];
    for (const lot of new Set([...expected, ...received].map(row => row.lot))) {
      const target = expected.find(row => row.lot === lot);
      const lines = received.filter(row => row.lot === lot);
      if (!target) issues.push(lot + " absent du registre de cette société.");
      if (!lines.length) issues.push(lot + " manquant dans les lignes reçues.");
      if (lines.length > 1) issues.push(lot + " en doublon (" + lines.length + " lignes).");
      if (target && lines.some(row => row.cents !== target.cents)) {
        issues.push(lot + " · Loyer attendu de " + euros.format(target.cents / 100) + ".");
      }
    }
    const sum = (list: Unit[]) => list.reduce((total, row) => total + row.cents, 0);
    return {
      company, issues, ok: issues.length === 0, count: received.length,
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
    </div>
  );
}

function ImportPractice() {
  const [index, setIndex] = useState(0);
  const [fixed, setFixed] = useState(false);
  const [users, setUsers] = useState(2);
  const example = exercises[index];
  const rows = fixed ? example.ledger : example.rows;
  const report = reconcile(example.ledger, rows);
  const ready = report.every(item => item.ok);
  const plan = samplePlans.find(option =>
    (option.companies === -1 || report.length <= option.companies) &&
    usageExceedsPlan(option, { lots: rows.length, users }).length === 0
  );

  return (
    <details className="rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Essayer une reprise fictive</summary>
      <div className="mt-4 space-y-4">
        <p>Exercice sans fichier ni enregistrement. Comparez les lots et les loyers mensuels à un registre fictif avant d’estimer un abonnement.</p>
        <label className="block">Exemple à vérifier
          <select className="mt-1 block w-full rounded-md border bg-background p-2" value={index}
            onChange={event => { setIndex(Number(event.target.value)); setFixed(false); setUsers(2); }}>
            {exercises.map((item, i) => <option key={item.title} value={i}>{item.title}</option>)}
          </select>
        </label>
        <div className="space-y-2" aria-live="polite">
          {report.map(item => (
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
        {example.advice && <Button className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline" type="button" onClick={() => setFixed(!fixed)}>
          {fixed ? "Revoir l’écart initial" : "Appliquer la correction fictive"}
        </Button>}
        {ready && plan && (
          <div className="space-y-2 border-t pt-3">
            <label>Utilisateurs fictifs
              <select className="ml-2 rounded-md border bg-background p-2" value={users} onChange={event => setUsers(Number(event.target.value))}>
                {[1, 2, 3, 4, 5, 6].map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
            <p aria-live="polite" className="font-medium">Simulation · {plan.name} · {plan.price} € HT/mois</p>
            <p className="text-muted-foreground">Estimation pour un même propriétaire selon le nombre de sociétés, lots et utilisateurs. Hors options, sans devis ni souscription.</p>
          </div>
        )}
      </div>
    </details>
  );
}
