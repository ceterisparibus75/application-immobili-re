"use client";
import { TermsFields, blankTerms } from "./advance-panel";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { saveTreasuryPlan } from "@/actions/treasury";
import { canCover, types, planSchema, type Entity, type Plan } from "@/lib/treasury/model";
import { toCents } from "@/lib/money-cents";

type Event = Plan["events"][number];
const field = "block w-full rounded-md border bg-background p-2 text-sm";
function Amount({
  label,
  value,
  update,
  signed = false,
}: {
  label: string;
  value: number;
  update: (v: number) => void;
  signed?: boolean;
}) {
  return (
    <label>
      {label} (€)
      <input
        className={field}
        type="number"
        step="0.01"
        min={signed ? undefined : 0}
        defaultValue={value / 100}
        onBlur={(e) => {
          e.target.value = String(value / 100);
        }}
        onChange={(e) =>
          update(toCents(signed ? Number(e.target.value) : Math.max(0, Number(e.target.value))))
        }
      />
    </label>
  );
}
export function PlanEditor({
  entity,
  today,
  update,
}: {
  entity: Entity;
  today: string;
  update: (plan: Plan, version?: number) => void;
}) {
  const { plan, accounts, edit } = entity;
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  function patch(data: Partial<Plan>) {
    setMessage("Simulation locale · modifications non enregistrées");
    update({ ...plan, ...data });
  }
  function change(id: string, values: Partial<Event>) {
    patch({ events: plan.events.map((e) => (e.id === id ? { ...e, ...values } : e)) });
  }
  async function save() {
    if (!planSchema.safeParse(plan).success) {
      setMessage("Contrôlez les montants, frais, réservations et justificatifs obligatoires.");
      return;
    }
    setBusy(true);
    try {
      const result = await saveTreasuryPlan(entity.id, entity.version, plan);
      if (!result.error) update(plan, entity.version + 1);
      setMessage(result.error || "Hypothèses enregistrées pour cette société.");
    } catch {
      setMessage("Échec de l’enregistrement.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="space-y-4 rounded-xl border p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        Hypothèses, réserve et opérations · {entity.name}
      </summary>
      <fieldset disabled={busy} className="space-y-4">
        {(["base", "stress"] as const).map((key) => {
          const current = plan[key];
          const adjust = (changes: Partial<typeof current>) => patch({ [key]: { ...current, ...changes } });
          return (
            <div key={key} className="grid gap-3 md:grid-cols-5 items-center">
              <strong>{key === "base" ? "Base" : "Dégradé"}</strong>
              <label>
                Vacance (%)
                <input
                  className={field}
                  type="number"
                  min="0"
                  max="100"
                  value={current.vacancy}
                  onChange={(e) => adjust({ vacancy: Math.min(100, Math.max(0, +e.target.value)) })}
                />
              </label>
              <label>
                Retard (jours)
                <input
                  className={field}
                  type="number"
                  min="0"
                  max="365"
                  value={current.delay}
                  onChange={(e) => adjust({ delay: Math.min(365, Math.max(0, Math.round(+e.target.value))) })}
                />
              </label>
              <Amount label="Imprévu" value={current.shock} update={(shock) => adjust({ shock })} />
              <label>
                <input
                  type="checkbox"
                  checked={current.excludeRefunds}
                  onChange={(e) => adjust({ excludeRefunds: e.target.checked })}
                />{" "}
                Exclure impayés et remboursements incertains
              </label>
            </div>
          );
        })}
        <div className="grid gap-3 sm:grid-cols-3">
          <label>
            Réserve (mois)
            <input
              className={field}
              type="number"
              min="1"
              max="6"
              value={plan.months}
              onChange={(e) => patch({ months: Math.min(6, Math.max(1, Math.round(+e.target.value))) })}
            />
          </label>
          <label>
            Convention commune
            <input
              className={field}
              value={plan.convention}
              onChange={(e) => patch({ convention: e.target.value })}
            />
          </label>
          <Amount label="Plafond indicatif" value={plan.ceiling} update={(ceiling) => patch({ ceiling })} />
        </div>
        <label className="block">
          <input
            type="checkbox"
            checked={!!plan.terms}
            onChange={(e) => patch({ terms: e.target.checked ? { ...blankTerms } : undefined })}
          />{" "}
          Associer les conditions de remboursement à cette convention
        </label>
        {plan.terms && (
          <>
            <TermsFields value={plan.terms} onChange={(terms) => patch({ terms })} />
            <p>
              Enregistrez les mêmes conditions dans les deux sociétés avant validation. Les avances déjà
              validées conservent leurs conditions.
            </p>
          </>
        )}

        <p>
          La réserve couvre le service de dette et les charges engagées sur la période glissante. Ajoutez
          uniquement les coûts fixes non déjà planifiés. Le compte par défaut reçoit les échéances sans
          affectation.
        </p>
        {accounts.map((a) => {
          const cfg = plan.accounts.find((c) => c.id === a.id) ?? {
            id: a.id,
            blocked: 0,
            fixed: 0,
            default: false,
          };
          function set(values: Partial<typeof cfg>) {
            patch({
              accounts: [
                ...plan.accounts
                  .filter((c) => c.id !== a.id)
                  .map((c) => (values.default ? { ...c, default: false } : c)),
                { ...cfg, ...values },
              ],
            });
          }
          return (
            <div className="grid gap-3 sm:grid-cols-4 items-center" key={a.id}>
              <strong>
                {a.bank} · {a.name}
              </strong>
              <label className="sm:col-span-4">
                Base du solde transmis · {a.name}
                <select
                  className={field}
                  value={cfg.netOfHolds ? "net" : "booked"}
                  onChange={(ev) => set({ netOfHolds: ev.target.value === "net" })}
                >
                  <option value="booked">Solde comptabilisé avant réservations</option>
                  <option value="net">Solde net des réservations déclarées</option>
                </select>
                <span className="text-xs">
                  Choisissez le net uniquement si la banque a déjà déduit les réservations et si elles
                  expliquent exactement l’écart avec l’historique.
                </span>
              </label>
              <Amount
                label="Bloqué hors réservations"
                value={cfg.blocked}
                update={(blocked) => set({ blocked })}
              />
              <Amount
                label="Complément mensuel de réserve"
                value={cfg.fixed}
                update={(fixed) => set({ fixed })}
              />
              <label>
                <input
                  type="checkbox"
                  checked={cfg.default}
                  onChange={(e) => set({ default: e.target.checked })}
                />{" "}
                Par défaut
              </label>
            </div>
          );
        })}
        <p>
          Flux ponctuels hors échéances existantes. Saisissez les sorties en négatif. Pour un retrait,
          saisissez le brut positif et les frais. Le net reste exclu jusqu’au crédit bancaire identifié sur le
          même compte. Pour un transfert, utilisez un code de paire unique et identique dans les deux
          sociétés.
        </p>
        {plan.events.map((e) => (
          <div key={e.id} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-3 lg:grid-cols-4">
            <label>
              Nature
              <select
                className={field}
                value={e.kind}
                onChange={(v) =>
                  change(e.id, {
                    kind: v.target.value as Event["kind"],
                    fees: 0,
                    pair: "",
                    covers: undefined,
                  })
                }
              >
                {(
                  [
                    "exceptional",
                    "withdrawal",
                    "distribution",
                    "transfer",
                    "refund",
                    "advance",
                    "debt",
                    "tax",
                    "vat",
                    "charge",
                    "works",
                  ] as const
                ).map((k) => (
                  <option key={k} value={k}>
                    {types[k]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Libellé
              <input
                className={field}
                value={e.label}
                onChange={(v) => change(e.id, { label: v.target.value })}
              />
            </label>
            <label>
              Date prévue
              <input
                type="date"
                className={field}
                value={e.day}
                onChange={(v) => change(e.id, { day: v.target.value || today })}
              />
            </label>
            <label>
              Compte
              <select
                className={field}
                value={e.account}
                onChange={(v) => change(e.id, { account: v.target.value, match: "", covers: undefined })}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Immeuble
              <select
                className={field}
                value={e.building}
                onChange={(v) => change(e.id, { building: v.target.value })}
              >
                <option value="">Non affecté</option>
                {entity.buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <Amount
              label="Montant brut signé"
              signed
              value={e.amount}
              update={(amount) =>
                change(e.id, { amount, covers: undefined, reserved: amount < 0 && e.reserved })
              }
            />
            {e.kind === "withdrawal" && (
              <Amount label="Frais" value={e.fees} update={(fees) => change(e.id, { fees })} />
            )}
            <label>
              Identifiant bancaire
              <input
                className={field}
                value={e.match}
                onChange={(v) => change(e.id, { match: v.target.value.trim() })}
              />
            </label>
            <label>
              Identifiant GED {e.kind === "withdrawal" ? "requis" : ""}
              <input
                className={field}
                value={e.proof}
                onChange={(v) => change(e.id, { proof: v.target.value.trim() })}
              />
            </label>
            {e.kind === "transfer" && (
              <label>
                Code de paire
                <input
                  className={field}
                  value={e.pair}
                  onChange={(v) => change(e.id, { pair: v.target.value.trim() })}
                />
              </label>
            )}
            {e.amount < 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={e.reserved}
                  onChange={(v) => change(e.id, { reserved: v.target.checked })}
                />{" "}
                Montant réservé par la banque
              </label>
            )}
            {e.amount < 0 && e.kind !== "transfer" && (
              <label className="sm:col-span-2">
                Échéance déjà prévue
                <select
                  className={field}
                  value={e.covers ?? ""}
                  onChange={(ev) => change(e.id, { covers: ev.target.value || undefined })}
                >
                  <option value="">Aucune · dépense distincte</option>
                  {e.covers && !entity.rows.some((r) => r.id === e.covers && canCover(r, e)) && (
                    <option value={e.covers}>Lien à vérifier · {e.covers}</option>
                  )}
                  {entity.rows
                    .filter(
                      (r) =>
                        canCover(r, e) &&
                        (r.open || r.id === e.covers) &&
                        !plan.events.some((other) => other.id !== e.id && other.covers === r.id),
                    )
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.day} · {r.label} · {r.id}
                      </option>
                    ))}
                </select>
                <span className="text-xs">
                  Sélectionnez la même dépense pour la compter une seule fois. Seuls les montants identiques
                  et les comptes compatibles sont proposés.
                </span>
              </label>
            )}
            <Button
              variant="outline"
              onClick={() => patch({ events: plan.events.filter((r) => r.id !== e.id) })}
            >
              Retirer de la simulation
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!accounts.length}
            onClick={() =>
              patch({
                events: [
                  ...plan.events,
                  {
                    id: crypto.randomUUID(),
                    label: "Flux ponctuel",
                    account: accounts[0].id,
                    kind: "exceptional",
                    amount: 0,
                    fees: 0,
                    reserved: false,
                    day: today,
                    building: "",
                    proof: "",
                    match: "",
                    pair: "",
                  },
                ],
              })
            }
          >
            Ajouter un flux
          </Button>
          {edit ? (
            <Button onClick={save}>Enregistrer les hypothèses</Button>
          ) : (
            <span>Simulation locale en lecture seule</span>
          )}
        </div>
      </fieldset>
      <p role="status">{message}</p>
    </details>
  );
}
