"use client";
import { AdvancePanel } from "./advance-panel";
import type { Terms } from "@/lib/treasury/advance";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { decideTreasuryArbitrage } from "@/actions/treasury";
import type { Decision, listDeals } from "@/lib/treasury/arbitrage";
import type { Entity } from "@/lib/treasury/model";
import { formatCurrency } from "@/lib/utils";

export type Deals = Awaited<ReturnType<typeof listDeals>>;
const statuses: Record<string, string> = {
  PROPOSED: "À valider",
  REFUSED: "Refusé",
  CANCELLED: "Annulé",
  APPROVED: "Validé · en attente des deux opérations",
  PARTIAL: "Rapprochement partiel",
  REVIEW: "Anomalie à vérifier",
  DONE: "Réalisé",
};
const stamp = (s: string) => new Date(s).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
function Item({ d, from, to }: { d: Deals[number]; from: Entity; to: Entity }) {
  const [sourceAccount, setSource] = useState(from.accounts[0]?.id ?? "");
  const [targetAccount, setTarget] = useState(to.accounts[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = ["APPROVED", "PARTIAL", "REVIEW"].includes(d.state);
  async function submit(
    action: Decision["action"],
    leg?: Decision["leg"],
    transactionId?: string,
    terms?: Terms,
    repayment?: Decision["repayment"],
    extra?: Pick<Decision, "policy" | "fixing" | "notice">,
  ) {
    setBusy(true);
    try {
      const result = await decideTreasuryArbitrage({
        id: d.id,
        action,
        sourceAccount,
        targetAccount,
        leg,
        transactionId,
        terms,
        repayment,
        ...extra,
      });
      if (!result.error) {
        window.location.reload();
        return;
      }
      setError(result.error);
    } catch {
      setError("Actualisez le suivi avant de réessayer.");
    }
    setBusy(false);
  }
  return (
    <article className="space-y-2 rounded-lg border p-3 text-sm">
      <h3 className="font-semibold">
        {from.name} → {to.name} · {formatCurrency(d.amount / 100)} · {statuses[d.state]}
      </h3>
      <p>
        Échéance {d.due.split("-").reverse().join("/")} · {d.scenario === "base" ? "Base" : "Dégradé"} ·
        Convention {d.convention}
      </p>
      {d.decidedAt && <p>Décision du {stamp(d.decidedAt)}</p>}
      <AdvancePanel
        d={d}
        busy={busy}
        onUpdate={(extra) =>
          submit(
            extra.policy ? "AUTOMATE" : extra.fixing ? "FIXING" : "NOTICE",
            undefined,
            undefined,
            undefined,
            undefined,
            extra,
          )
        }
        onTerms={(terms) => submit("TERMS", undefined, undefined, terms)}
        onLink={(pair) => submit("REPAY", undefined, undefined, undefined, pair)}
      />
      {d.state === "PROPOSED" &&
        (d.manage ? (
          <details>
            <summary className="cursor-pointer">Examiner la proposition enregistrée</summary>
            <p>
              Les conditions d’intérêts enregistrées doivent être identiques dans les deux sociétés. Sans
              conditions, le calcul restera en attente de confirmation après le versement.
            </p>
            <div className="my-3 flex flex-wrap gap-3">
              <label>
                Compte débité{" "}
                <select value={sourceAccount} onChange={(e) => setSource(e.target.value)}>
                  {from.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.bank} · {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Compte crédité{" "}
                <select value={targetAccount} onChange={(e) => setTarget(e.target.value)}>
                  {to.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.bank} · {a.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p>
              La validation inscrit les deux prévisions sans ordre bancaire. Vérifiez la convention et les
              pouvoirs de signature. La page sera rechargée, enregistrez vos simulations avant de décider.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button disabled={busy || !sourceAccount || !targetAccount} onClick={() => submit("APPROVE")}>
                Valider le suivi
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => submit("REFUSE")}>
                Refuser
              </Button>
            </div>
          </details>
        ) : (
          <p>Validation réservée aux gestionnaires des deux sociétés.</p>
        ))}
      {(open || d.state === "DONE") && (
        <>
          <p>
            {d.state === "DONE"
              ? "Référence de l’avance initiale"
              : "Référence bancaire à conserver dans le motif du virement"}{" "}
            <strong className="break-all">{d.id}</strong>
          </p>
          <p>
            Débit · {from.accounts.find((a) => a.id === d.sourceAccount)?.name} · {d.debit ?? "Attendu"}
            <br />
            Crédit · {to.accounts.find((a) => a.id === d.targetAccount)?.name} · {d.credit ?? "Attendu"}
          </p>
          {d.checkedAt && <p>Dernier contrôle le {stamp(d.checkedAt)}</p>}
          {d.completedAt && <p>Rapprochement terminé le {stamp(d.completedAt)}</p>}
          {open && (
            <p>
              Vérifiez les relevés avant toute opération. Un côté absent ou une anomalie ne justifie pas un
              nouvel ordre.
            </p>
          )}
          {open && d.manage && (
            <details>
              <summary className="cursor-pointer">La banque a omis la référence</summary>
              <p>
                Après contrôle du relevé, indiquez l’identifiant exact dans Sources et rapprochements.
                Vérifiez le sens, la date et le compte. La sélection est définitive.
              </p>
              {(["debit", "credit"] as const).map(
                (leg) =>
                  !d[leg] && (
                    <form
                      key={leg}
                      className="my-2 flex flex-wrap gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const id = String(new FormData(event.currentTarget).get("id")).trim();
                        if (id) void submit("LINK", leg, id);
                      }}
                    >
                      <label>
                        {leg === "debit" ? "Débit" : "Crédit"}{" "}
                        <input
                          className="rounded border p-2"
                          name="id"
                          required
                          placeholder="Identifiant de l’opération"
                        />
                      </label>
                      <Button type="submit" disabled={busy} variant="outline">
                        Confirmer le lien
                      </Button>
                    </form>
                  ),
              )}
            </details>
          )}
          {open && d.manage && (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => submit("CHECK")}>
                Vérifier les relevés importés
              </Button>
              {d.state === "APPROVED" && (
                <Button variant="outline" disabled={busy} onClick={() => submit("CANCEL")}>
                  Annuler le suivi sans mouvement
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
export function Arbitrages({ deals, entities }: { deals: Deals; entities: Entity[] }) {
  const find = (id: string) => entities.find((e) => e.id === id)!;
  return (
    <section id="arbitrages" className="space-y-3 rounded-xl border bg-card p-4">
      <h2 className="font-semibold">Suivi des arbitrages</h2>
      <p className="text-sm">
        Les propositions du contrôle quotidien utilisent les hypothèses enregistrées sur 12 mois. Un virement
        est réalisé lorsque les deux opérations bancaires concordent.
      </p>
      {!deals.length && <p className="text-sm">Aucun arbitrage enregistré sur ce périmètre.</p>}
      {deals.map((d) => (
        <Item key={d.id} d={d} from={find(d.sourceId)} to={find(d.targetId)} />
      ))}
    </section>
  );
}
