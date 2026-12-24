"use client";
import { useState } from "react";
import { type Terms, termsSchema } from "@/lib/treasury/advance";
import type { Deals } from "./arbitrages";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";

const field = "block w-full rounded-md border bg-background p-2 text-sm";
export const blankTerms: Terms = {
  rateBps: -1,
  basis: 365,
  duration: 0,
  priority: "interest",
  afterDue: "continue",
};
const eur = (n: number) => formatCurrency(n / 100);
const date = (s: string) => s.split("-").reverse().join("/");
export function TermsFields({ value, onChange }: { value: Terms; onChange: (t: Terms) => void }) {
  const patch = (p: Partial<Terms>) => onChange({ ...value, ...p });
  return (
    <fieldset className="space-y-2">
      <legend className="font-semibold">Conditions de l’avance</legend>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label>
          Taux annuel (%)
          <input
            className={field}
            type="number"
            step="0.01"
            min="0"
            max="100"
            required
            defaultValue={value.rateBps < 0 ? "" : value.rateBps / 100}
            onChange={(e) =>
              patch({
                rateBps: e.target.value && e.target.validity.valid ? Math.round(+e.target.value * 100) : -1,
              })
            }
          />
        </label>
        <label>
          Durée (jours)
          <input
            className={field}
            type="number"
            min="1"
            max="36500"
            required
            value={value.duration || ""}
            onChange={(e) => patch({ duration: +e.target.value })}
          />
        </label>
        <label>
          Base annuelle
          <select
            className={field}
            value={value.basis}
            onChange={(e) => patch({ basis: e.target.value === "360" ? 360 : 365 })}
          >
            <option value="365">ACT/365</option>
            <option value="360">ACT/360</option>
          </select>
        </label>
        <label>
          Imputation des versements
          <select
            className={field}
            value={value.priority}
            onChange={(e) => patch({ priority: e.target.value === "interest" ? "interest" : "capital" })}
          >
            <option value="interest">Intérêts en premier</option>
            <option value="capital">Capital en premier</option>
          </select>
        </label>
        <label>
          Après échéance
          <select
            className={field}
            value={value.afterDue}
            onChange={(e) => patch({ afterDue: e.target.value === "continue" ? "continue" : "stop" })}
          >
            <option value="continue">Maintenir le même taux</option>
            <option value="stop">Arrêter les intérêts</option>
          </select>
        </label>
      </div>
      <p>
        Intérêts simples à taux fixe sur le capital restant, à partir de la date de valeur du crédit. Vérifiez
        chaque condition dans la convention signée. Saisissez explicitement 0 pour une avance gratuite.
      </p>
    </fieldset>
  );
}

export function AdvancePanel({
  d,
  onTerms,
  onLink,
  busy,
}: {
  d: Deals[number];
  onTerms: (t: Terms) => void;
  onLink: (pair: { credit: string; debit: string }) => void;
  busy: boolean;
}) {
  const [terms, setTerms] = useState(blankTerms);
  const a = d.advance;
  if (!a) return null;
  const b = a.balance;
  const status = a.issues.length
    ? "À vérifier"
    : a.settled
      ? "Remboursée"
      : a.remaining !== null && a.remaining < 0
        ? "En retard"
        : a.remaining === 0
          ? "Échéance ce jour"
          : "En cours";
  return (
    <section className="space-y-3 rounded-lg bg-muted/40 p-3">
      <h4 className="font-semibold">Remboursement de l’avance · {status}</h4>
      {!a.settled && (
        <p>
          Rappel par courriel sept jours avant l’échéance, puis chaque jour à partir de celle-ci ou en cas
          d’anomalie, selon vos préférences de trésorerie.
        </p>
      )}
      {a.issues.map((i) => (
        <p className="break-all text-warning" key={i}>
          {i}
        </p>
      ))}
      {!a.terms && d.manage && (
        <details>
          <summary className="cursor-pointer">Renseigner la convention pour cette avance</summary>
          <TermsFields value={terms} onChange={setTerms} />
          <Button disabled={busy || !termsSchema.safeParse(terms).success} onClick={() => onTerms(terms)}>
            Confirmer définitivement ces conditions
          </Button>
        </details>
      )}
      {a.terms && (
        <p>
          {a.terms.rateBps / 100} % par an · ACT/{a.terms.basis} · {a.terms.duration} jours ·{" "}
          {a.terms.priority === "interest" ? "Intérêts" : "Capital"} en premier ·{" "}
          {a.terms.afterDue === "continue"
            ? "Taux maintenu après échéance"
            : "Arrêt des intérêts à l’échéance"}
        </p>
      )}
      {b && (
        <>
          <p>
            Mise à disposition le {date(b.start)} · Échéance le {date(b.maturity)}
          </p>
          <dl className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ["Capital restant", b.principal],
                ["Intérêts non réglés", b.interest],
                ["Total à ce jour", b.total],
              ] as const
            ).map(([label, n]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="font-semibold">{eur(n)}</dd>
              </div>
            ))}
          </dl>
          <p>
            Intérêts courus {eur(b.accrued)} · déjà réglés {eur(b.paidInterest)}
            {b.excess > 0 && " · Excédent " + eur(b.excess)}
          </p>
          {b.history.map((p) => (
            <p className="break-words" key={p.code}>
              {date(p.day)} · {p.code} · {eur(p.amount)} dont {eur(p.capital)} de capital et {eur(p.interest)}{" "}
              d’intérêts
            </p>
          ))}
          {!a.settled && !a.issues.length && (
            <p>
              Référence unique du prochain remboursement <strong className="break-all">{a.next}</strong>.
              Conservez ce code sur les deux relevés. Vérifiez la banque avant tout nouveau versement.
            </p>
          )}
          {d.manage && !a.settled && (
            <details>
              <summary className="cursor-pointer">Rapprocher un versement sans référence complète</summary>
              <p>
                Après contrôle des deux relevés, indiquez les identifiants MyGestia des opérations dans
                Sources et rapprochements. La liaison est définitive.
              </p>
              <form
                className="grid gap-2 sm:grid-cols-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const f = new FormData(event.currentTarget);
                  onLink({ debit: String(f.get("debit")), credit: String(f.get("credit")) });
                }}
              >
                <label>
                  Débit de l’emprunteur
                  <input required name="debit" className={field} />
                </label>
                <label>
                  Crédit du prêteur
                  <input required name="credit" className={field} />
                </label>
                <Button disabled={busy} type="submit" variant="outline">
                  Confirmer le remboursement
                </Button>
              </form>
            </details>
          )}
        </>
      )}
    </section>
  );
}
