"use client";
import { isDaily, series, cadence, policySchema, type Policy } from "@/lib/treasury/index-policy";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { fixingSchema, type Terms, type Fixing } from "@/lib/treasury/advance";

const field = "block w-full rounded-md border bg-background p-2 text-sm";
const grid = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";
const fmt = (s: string) => s.split("-").reverse().join("/");
const percent = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 3 }) + " %";
type Variable = NonNullable<Terms["variable"]>;
type Late = NonNullable<Terms["late"]>;

function Amount({
  label,
  value,
  update,
  max = 100,
}: {
  label: string;
  value: number;
  update: (n: number) => void;
  max?: number;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        className={field}
        min="0"
        max={max}
        step="0.01"
        required
        defaultValue={value < 0 ? "" : value / 100}
        onChange={(e) =>
          update(
            e.target.validity.valid && e.target.value !== "" ? Math.round(Number(e.target.value) * 100) : -1,
          )
        }
      />
    </label>
  );
}

export function Fixings({
  variable,
  add,
  remove,
  busy,
}: {
  variable: Variable;
  add?: (f: Fixing) => void;
  remove?: (i: number) => void;
  busy?: boolean;
}) {
  const [draft, setDraft] = useState<Fixing>({
    from: variable.fixings.at(-1)?.until ?? "",
    until: "",
    milli: NaN,
  });
  const overlap = variable.fixings.some((f) => f.until > draft.from && f.from < draft.until);
  const valid = fixingSchema.safeParse(draft).success && !overlap;
  return (
    <div className="space-y-2">
      <p>
        Indice {variable.index} · plancher {percent(variable.floor / 100)} · plafond{" "}
        {percent(variable.cap / 100)}
      </p>
      {variable.policy && (
        <p>
          {isDaily(variable.policy.series) ? "TARGET" : "BCE"} · {series[variable.policy.series][0]} ·{" "}
          {cadence[variable.policy.cadence]}{" "}
          {isDaily(variable.policy.series)
            ? "J − " + variable.policy.lag
            : variable.policy.lag
              ? "M − " + variable.policy.lag
              : ""}{" "}
          · seuil {variable.policy.maxJumpBps} pb
        </p>
      )}
      {variable.fixings.map((f, i) => (
        <div className="flex flex-wrap gap-2" key={f.from}>
          {fmt(f.from)} inclus au {fmt(f.until)} exclu · {percent(f.milli / 1000)}
          {remove && (
            <button type="button" className="underline" onClick={() => remove(i)}>
              Retirer
            </button>
          )}
        </div>
      ))}
      {add && (
        <>
          <div className={grid}>
            <label>
              Début inclus
              <input
                type="date"
                className={field}
                value={draft.from}
                onChange={(e) => setDraft({ ...draft, from: e.target.value })}
              />
            </label>
            <label>
              Fin exclue
              <input
                type="date"
                className={field}
                value={draft.until}
                onChange={(e) => setDraft({ ...draft, until: e.target.value })}
              />
            </label>
            <label>
              Valeur de l’indice (%)
              <input
                type="number"
                className={field}
                step="0.001"
                min="-100"
                max="100"
                key={variable.fixings.length}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    milli:
                      e.target.validity.valid && e.target.value !== ""
                        ? Math.round(Number(e.target.value) * 1000)
                        : NaN,
                  })
                }
              />
            </label>
          </div>
          {overlap && <p className="text-warning">Cette période chevauche une période existante.</p>}
          <Button
            type="button"
            variant="outline"
            disabled={busy || !valid}
            onClick={() => {
              add(draft);
              if (remove) setDraft({ from: draft.until, until: "", milli: NaN });
            }}
          >
            {remove ? "Ajouter cette période" : "Confirmer définitivement cette période"}
          </Button>
          <p>Renseignez les valeurs constatées. Une période manquante suspend le calcul du solde.</p>
        </>
      )}
    </div>
  );
}

export function Clauses({ value, onChange }: { value: Terms; onChange: (t: Terms) => void }) {
  const patch = (data: Partial<Terms>) => onChange({ ...value, ...data });
  const v = value.variable,
    l = value.late;
  const variable = (data: Partial<Variable>) => v && patch({ variable: { ...v, ...data } });
  const late = (data: Partial<Late>) => l && patch({ late: { ...l, ...data } });
  return (
    <div className="space-y-3">
      <label className="block">
        <input
          type="checkbox"
          checked={!!v}
          onChange={(e) =>
            patch({
              rateBps: -1,
              variable: e.target.checked ? { index: "", floor: 0, cap: 10000, fixings: [] } : undefined,
            })
          }
        />{" "}
        Taux variable avec marge
      </label>
      {v && (
        <>
          <IndexPolicy
            value={v.policy}
            change={(policy) =>
              variable({ policy, index: policy ? series[policy.series][0] : v.policy ? "" : v.index })
            }
          />
          <div className={grid}>
            <label>
              Nom de l’indice
              <input
                className={field}
                readOnly={!!v.policy}
                value={v.index}
                onChange={(e) => variable({ index: e.target.value })}
              />
            </label>
            <Amount label="Plancher du taux (%)" value={v.floor} update={(floor) => variable({ floor })} />
            <Amount label="Plafond du taux (%)" value={v.cap} update={(cap) => variable({ cap })} />
          </div>
          <Fixings
            variable={v}
            add={(f) => variable({ fixings: [...v.fixings, f].sort((a, b) => a.from.localeCompare(b.from)) })}
            remove={(i) => variable({ fixings: v.fixings.filter((_, k) => k !== i) })}
          />
        </>
      )}
      <label className="block">
        <input
          type="checkbox"
          checked={!!value.annual}
          onChange={(e) => patch({ annual: e.target.checked ? true : undefined })}
        />{" "}
        La convention prévoit la capitalisation annuelle des intérêts échus impayés à chaque anniversaire
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={!!l}
          onChange={(e) =>
            patch({
              late: e.target.checked
                ? { rateBps: 0, grace: 0, fee: 0, first: false, trigger: "notice" }
                : undefined,
            })
          }
        />{" "}
        Pénalités de retard prévues par la convention
      </label>
      {l && (
        <>
          <div className={grid}>
            <Amount
              label="Taux de retard annuel (%)"
              value={l.rateBps}
              update={(rateBps) => late({ rateBps })}
            />
            <Amount label="Forfait unique (€)" max={1e11} value={l.fee} update={(fee) => late({ fee })} />
            <label>
              Franchise (jours)
              <input
                className={field}
                type="number"
                min={0}
                value={l.grace}
                onChange={(e) => late({ grace: +e.target.value })}
              />
            </label>
            <label>
              Plafond cumulé (€), facultatif
              <input
                className={field}
                type="number"
                min="0.01"
                step="0.01"
                defaultValue={l.limit ? l.limit / 100 : ""}
                onChange={(e) =>
                  late({
                    limit:
                      e.target.value === ""
                        ? undefined
                        : e.target.validity.valid
                          ? Math.round(+e.target.value * 100)
                          : -1,
                  })
                }
              />
            </label>
            <label>
              Déclenchement
              <select
                className={field}
                value={l.trigger}
                onChange={(e) => late({ trigger: e.target.value === "deadline" ? "deadline" : "notice" })}
              >
                <option value="notice">Date confirmée par le gestionnaire</option>
                <option value="deadline">Échéance contractuelle</option>
              </select>
            </label>
            <label>
              Imputation des pénalités
              <select
                className={field}
                value={l.first ? "first" : "last"}
                onChange={(e) => late({ first: e.target.value === "first" })}
              >
                <option value="last">En dernier</option>
                <option value="first">En premier</option>
              </select>
            </label>
          </div>
          <p>
            Le taux de retard porte sur le capital initial non remboursé. Les pénalités ne sont jamais
            capitalisées. Pour remplacer les intérêts ordinaires, sélectionnez leur arrêt à l’échéance.
          </p>
        </>
      )}
    </div>
  );
}

export function IndexPolicy({ value, change }: { value?: Policy; change: (p?: Policy) => void }) {
  return (
    <div className="space-y-2 rounded-md border p-3">
      <label>
        Source de l’indice
        <select
          className={field}
          value={value?.series ?? ""}
          onChange={(e) => {
            const code = e.target.value as Policy["series"];
            const monthly = code.startsWith("EUR");
            change(
              code
                ? {
                    series: code,
                    cadence: monthly ? "monthly" : "daily",
                    lag: isDaily(code) ? 2 : monthly ? 1 : 0,
                    maxJumpBps: 100,
                  }
                : undefined,
            );
          }}
        >
          <option value="">Saisie manuelle</option>
          {Object.entries(series).map(([id, [label]]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {value && (
        <>
          <div className={grid}>
            <label>
              Révision calendaire
              <select
                className={field}
                value={value.cadence}
                onChange={(e) => change({ ...value, cadence: e.target.value as Policy["cadence"] })}
              >
                {Object.entries(cadence)
                  .filter(([id]) => !value.series.startsWith("EUR") || id !== "daily")
                  .map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
            {(isDaily(value.series) || value.series.startsWith("EUR")) && (
              <label>
                {isDaily(value.series) ? "Jours TARGET de recul (J −)" : "Mois de référence (M −)"}
                <input
                  className={field}
                  type="number"
                  min={isDaily(value.series) ? 0 : 1}
                  max={isDaily(value.series) ? 5 : 12}
                  value={value.lag}
                  onChange={(e) => change({ ...value, lag: Number(e.target.value) })}
                />
              </label>
            )}
            <label>
              Variation maximale (points de base)
              <input
                className={field}
                type="number"
                min={1}
                max={10000}
                value={value.maxJumpBps}
                onChange={(e) => change({ ...value, maxJumpBps: Number(e.target.value) })}
              />
            </label>
          </div>
          <p className="text-xs">
            {isDaily(value.series) ? "Euribor ACT/360" : "BCE"} · {series[value.series][1]}. Première révision
            au versement puis en début de période civile.{" "}
            {isDaily(value.series)
              ? "Jour TARGET précédent si fermé, puis recul choisi. Diffusion différée par la Bundesbank et la Banque de Finlande. Licence EMMI requise sur le serveur."
              : value.series === "ESTR"
                ? "Dernière publication TARGET prévue à la date de révision."
                : value.series === "DFR"
                  ? "Taux du jour de révision."
                  : "Moyenne du mois décalé, jamais une cotation quotidienne."}{" "}
            Les périodes confirmées restent prioritaires.
          </p>
        </>
      )}
    </div>
  );
}

export function EnableIndex({ apply, busy }: { apply: (policy: Policy) => void; busy: boolean }) {
  const [draft, setDraft] = useState<Policy>();
  const [confirmed, setConfirmed] = useState(false);
  return (
    <details>
      <summary className="cursor-pointer">Automatiser les périodes manquantes</summary>
      <IndexPolicy
        value={draft}
        change={(p) => {
          setConfirmed(false);
          setDraft(p);
        }}
      />
      {draft && (
        <>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            J’ai vérifié ces clauses. L’activation est définitive et couvre aussi les périodes passées
            manquantes.
          </label>
          <Button
            type="button"
            disabled={!confirmed || busy || !policySchema.safeParse(draft).success}
            onClick={() => apply(draft)}
          >
            Confirmer les clauses de révision
          </Button>
        </>
      )}
    </details>
  );
}
