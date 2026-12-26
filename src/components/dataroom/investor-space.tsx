"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  date,
  eur,
  proposal,
  simulate,
  totals,
  type Summary,
  type GuestInvestment,
  type Scenario,
} from "@/lib/dataroom-invest";
import { InvestmentSummary } from "./investment-summary";

const fields = {
  price: "Prix d’acquisition (€)",
  fees: "Frais d’acquisition (€)",
  works: "Travaux initiaux (€)",
  equity: "Apport (€)",
  term: "Emprunt (ans)",
  rate: "Taux annuel (%)",
  rent: "Loyer annuel HT (€)",
  expenses: "Charges annuelles (€)",
  growth: "Variation annuelle des loyers (%)",
  vacancy: "Vacance additionnelle (%)",
  exitPrice: "Prix net de revente (€)",
};

export function PrivateSimulation({ summary }: { summary: Summary }) {
  const inputs = totals(summary);
  const [values, set] = useState<Scenario>({
    price: 0,
    equity: 0,
    fees: 0,
    works: Math.max(0, inputs.futureWorks),
    term: 20,
    rate: 0,
    rent: inputs.rent,
    vacancy: 0,
    growth: 0,
    expenses: Math.max(0, inputs.ownerCosts),
    exitPrice: 0,
    years: 10,
  });
  const result = simulate(values);
  return (
    <section className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Vos hypothèses restent en mémoire dans cet onglet. Aucun envoi au propriétaire. Indiquez le prix, les
        frais, votre apport et la valeur de sortie.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => (
          <label key={key} className="text-xs">
            {fields[key]}
            <Input
              autoComplete="off"
              type="number"
              step={key === "term" ? 1 : "0.01"}
              min={key === "growth" ? -100 : 0}
              value={Number.isFinite(values[key]) ? values[key] : ""}
              onChange={(e) => set({ ...values, [key]: e.target.valueAsNumber })}
            />
          </label>
        ))}
        <label className="text-xs">
          Horizon
          <select
            className="block h-9 w-full rounded-lg border bg-background px-2"
            value={values.years}
            onChange={(e) => set({ ...values, years: Number(e.target.value) as Scenario["years"] })}
          >
            {[5, 10, 15].map((y) => (
              <option key={y} value={y}>
                {y} ans
              </option>
            ))}
          </select>
        </label>
      </div>
      {!result ? (
        <p className="text-xs" role="status">
          Prix et apport positifs requis. L’apport doit couvrir au plus le coût total. Durée de 1 à 50 ans,
          taux et vacance de 0 à 100 %, variation de −100 à 50 %.
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted p-3 text-xs sm:grid-cols-3">
            {[
              ["Rendement brut / net", result.grossYield + " % / " + result.netYield + " %"],
              ["Emprunt", eur(result.loan)],
              ["Mensualité", eur(result.payment)],
              ["Mensualité à +1 point", eur(result.stressedPayment)],
              ["TRI sur apport", result.irr == null ? "Indéterminé" : result.irr + " %"],
              ["Couverture année 1", result.coverage == null ? "Sans objet" : result.coverage + " ×"],
              ["Flux année 1", eur(result.schedule[0].cash)],
              ["Revente nette de dette", eur(result.exitEquity)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="overflow-auto">
            <table className="w-full whitespace-nowrap text-left text-xs [&_td]:p-2 [&_th]:p-2">
              <thead>
                <tr>
                  <th>Année</th>
                  <th>Loyers</th>
                  <th>Net avant dette</th>
                  <th>Annuités</th>
                  <th>Flux hors revente</th>
                  <th>Capital restant</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {result.schedule.map((r) => (
                  <tr key={r.year}>
                    <th>{r.year}</th>
                    {[r.income, r.net, r.service, r.cash, r.outstanding].map((n, i) => (
                      <td key={i}>{eur(n)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Brut sur prix. Net sur coût initial frais et travaux inclus. Dette amortissable à taux fixe,
            charges constantes, hors fiscalité et assurance. TRI sur les flux annuels avec revente finale, non
            affiché en cas de signes ambigus.
          </p>
        </>
      )}
    </section>
  );
}

type Access = { token: string; headers: Record<string, string>; en?: boolean };

export function InvestorSpace(props: Access) {
  return props.token.startsWith("i-") ? <GuestDesk key={props.token} {...props} /> : null;
}
function GuestDesk({ token, headers, en }: Access) {
  const [data, setData] = useState<GuestInvestment>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!data?.deadline) return;
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [data?.deadline]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const url = "/api/dataroom/" + encodeURIComponent(token) + "/invest";
  const serialized = JSON.stringify(headers);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, {
      headers: { ...JSON.parse(serialized), "Content-Type": "application/json" },
      method: "POST",
      body: JSON.stringify({ kind: "open" }),
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => (r.ok ? await r.json() : undefined))
      .then((d) => {
        if (!controller.signal.aborted) setData(d);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotice("Dossier indisponible.");
      });
    return () => controller.abort();
  }, [url, serialized]);
  if (!data) return notice ? <p role="status">{notice}</p> : null;
  const bank = data.offerType === "FINANCING";
  const open = data.offerType !== "CLOSED" && data.deadline && +new Date(data.deadline) > now;
  async function submit(form: HTMLFormElement, current: GuestInvestment) {
    if (busy) return;
    const fd = new FormData(form);
    const payload = {
      kind: current.offerType,
      revision: current.revision,
      amount: Number(fd.get("amount")),
      conditions: fd.get("conditions"),
      ...(bank
        ? { rate: Number(fd.get("rate")), months: Number(fd.get("months")), fees: Number(fd.get("fees")) }
        : {
            financing: fd.get("financing"),
            ...(fd.get("closingDays") ? { closingDays: Number(fd.get("closingDays")) } : {}),
          }),
    };
    const fingerprint = JSON.stringify(payload);
    if (pending.current?.fingerprint !== fingerprint)
      pending.current = { fingerprint, requestId: crypto.randomUUID() };
    const body = proposal.safeParse({ ...payload, requestId: pending.current.requestId });
    if (!body.success) {
      setNotice("Vérifiez les montants et les conditions.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body.data),
      });
      if (response.status === 409) {
        setNotice("Le dossier a changé ou la collecte est close. Actualisez avant de réessayer.");
        return;
      }
      if (!response.ok) throw Error();
      const saved: GuestInvestment = await response.json();
      setData(saved);
      form.reset();
      pending.current = null;
      setNotice("Proposition enregistrée. Retrouvez-la dans votre historique.");
    } catch {
      setNotice("Envoi non confirmé. Réessayez sans modifier votre proposition pour éviter un doublon.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 rounded-xl border bg-card p-4 text-sm">
      <details>
        <summary className="cursor-pointer font-semibold">
          {en ? "Investment overview" : "Données financières"} · {date(data.summary.at)}
        </summary>
        <div className="pt-4">
          <InvestmentSummary summary={data.summary} />
        </div>
      </details>
      <details>
        <summary className="cursor-pointer font-semibold">
          {en ? "Private simulator" : "Simulateur privé"}
        </summary>
        <div className="pt-4">
          <PrivateSimulation key={data.summary.at} summary={data.summary} />
        </div>
      </details>
      {open && data.deadline && (
        <details>
          <summary className="cursor-pointer font-semibold">
            {bank ? "Proposer un financement" : "Transmettre une offre indicative"} · avant le{" "}
            {date(data.deadline)} (Paris)
          </summary>
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget, data);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                {bank ? "Capital proposé (€)" : "Prix proposé (€)"}
                <Input name="amount" type="number" min="0.01" step="0.01" required />
              </label>
              {bank ? (
                <>
                  <label>
                    Taux nominal annuel (%)
                    <Input name="rate" type="number" min="0" max="100" step="0.001" required />
                  </label>
                  <label>
                    Durée (mois)
                    <Input name="months" type="number" step="1" min="1" max="600" required />
                  </label>
                  <label>
                    Frais (€)
                    <Input name="fees" type="number" min="0" step="0.01" required />
                  </label>
                </>
              ) : (
                <label>
                  Financement
                  <select className="block h-9 w-full rounded-lg border bg-background px-2" name="financing">
                    <option>Fonds propres</option>
                    <option>Emprunt</option>
                    <option>Mixte</option>
                  </select>
                </label>
              )}
            </div>
            {!bank && (
              <label className="block">
                Délai envisagé avant signature définitive, en jours après acceptation (facultatif)
                <Input name="closingDays" type="number" min="1" max="730" step="1" />
              </label>
            )}
            <label className="block">
              Conditions suspensives et réserves
              <textarea
                className="mt-1 block w-full rounded border bg-background p-2"
                name="conditions"
                maxLength={1200}
              />
            </label>
            <label className="block">
              <input type="checkbox" required /> Je transmets cette proposition indicative, sans engagement
              contractuel, aux administrateurs de la société. Chaque envoi conserve les versions précédentes.
            </label>
            <Button size="sm" disabled={busy || data.history.length >= 20}>
              {busy ? "Envoi…" : "Envoyer ma proposition"}
            </Button>
          </form>
        </details>
      )}
      {!open && data.deadline && <p>La collecte de propositions est terminée.</p>}
      {notice && <p role="status">{notice}</p>}
      {!!data.history.length && (
        <details>
          <summary className="cursor-pointer">Mes propositions · {data.history.length}/20</summary>
          {data.history.map((b) => (
            <div key={b.id} className="border-b py-2">
              <strong>{eur(b.amount)}</strong> · {date(b.createdAt)} ·{" "}
              {b.kind === "ACQUISITION"
                ? b.financing + (b.closingDays ? " · " + b.closingDays + " jours" : "")
                : b.months + " mois à " + b.rate + " %, frais " + eur(b.fees)}
              <p className="break-words">{b.conditions}</p>
              <small>Reçu {b.id}</small>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
