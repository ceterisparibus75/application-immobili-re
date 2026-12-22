"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { mergeCharges } from "@/actions/charge-merge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatCurrency } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

type Card = {
  invalid: boolean; id: string; description: string; supplier: string | null; category: string; recoverable: string;
  period: string; paid: boolean; invoiceId?: string; reference?: string | null;
  payment: string; files: (string | null)[];
};

export function MergeForm({ cards, token, amount, paid, blocked, drafts, count, societyId }: {
  cards: Card[]; token: string; amount: number; paid: boolean; blocked: string; drafts: number; count: number; societyId: string;
}) {
  const [preferred, choose] = useState("");
  const [validated, validate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = useConfirm();
  const router = useRouter();
  const selected = cards.find(c => c.id === preferred);
  const draftText = drafts ? `${drafts} décompte(s) en brouillon seront retirés et devront être recalculés.` : "";
  async function submit() {
    if (!selected || !validated || busy || blocked) return;
    if (!await confirm({ title: "Confirmer la fusion définitive ?",
      description: `Il restera une seule charge de ${formatCurrency(amount)} pour « ${selected.description} ». Les justificatifs et le règlement seront conservés. ${draftText}`,
      confirmLabel: "Confirmer la fusion" })) return;
    setBusy(true);
    try {
      const result = await mergeCharges(societyId, { first: cards[0].id, second: cards[1].id, preferred, validated, token });
      if ("id" in result && result.id) { router.replace("/charges/" + result.id); router.refresh(); return; }
      setError(result.error ?? "Actualisez la comparaison.");
    } catch { setError("Réponse interrompue. Vérifiez la liste des charges avant de réessayer."); }
    setBusy(false);
    validate(false);
  }
  return <div className="space-y-5">
    <fieldset disabled={busy || !!blocked}>
      <legend className="mb-3 font-medium">Choisissez le libellé, le fournisseur, la période et la catégorie à retenir</legend>
      <div className="grid gap-4 md:grid-cols-2">
        {cards.map((c, i) => <section key={c.id} className={`min-w-0 space-y-3 rounded-xl border bg-card p-5 ${preferred === c.id ? "border-primary ring-1 ring-primary" : ""}`}>
          <div className="flex items-center justify-between gap-2">
            <label className="flex cursor-pointer items-center gap-2 font-semibold">
              <input type="radio" disabled={c.invalid} name="ligne" checked={preferred === c.id} onChange={() => { choose(c.id); validate(false); }} />
              Retenir la ligne {i + 1}
            </label>
            <Badge variant={c.paid ? "success" : "warning"}>{c.paid ? "Réglée" : "Non réglée"}</Badge>
          </div>
          {c.invalid && <p className="text-sm text-warning">Cette catégorie appartient à un autre immeuble ou la période est invalide. Retenez l’autre ligne.</p>}
          <p className="break-words font-medium">{c.description}</p>
          <dl className="space-y-2 text-sm">
            {([["Fournisseur", "supplier"], ["Période", "period"], ["Catégorie", "category"], ["Part récupérable", "recoverable"], ["Règlement lié", "payment"]] as const).map(([label, key]) =>
              <div key={key} className={`rounded px-2 py-1 ${cards[0][key] !== cards[1][key] ? "bg-warning-soft" : "bg-muted/40"}`}>
                <dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{c[key] || "—"}</dd>
              </div>)}
          </dl>
          {c.invoiceId && <a className="block text-sm text-primary underline" target="_blank" rel="noopener noreferrer"
            href={"/banque/factures-fournisseurs/" + c.invoiceId}>Facture fournisseur {c.reference}</a>}
          {c.files.map((href, n) => href ? <a key={n} className="block text-sm text-primary underline" target="_blank" rel="noopener noreferrer" href={href}>
            {href.startsWith("/documents?") ? "Ouvrir dans la GED" : "Voir le justificatif"} {n + 1}</a> : <p key={n}>Lien indisponible</p>)}
          {!c.files.length && <p className="text-sm text-muted-foreground">Aucun justificatif lié</p>}
        </section>)}
      </div>
    </fieldset>
    {blocked ? <p role="alert" className="rounded-lg bg-warning-soft p-4">{blocked}</p> :
    <div className="space-y-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Après fusion · {formatCurrency(amount * 2)} → {formatCurrency(amount)}</h2>
      <p>Une charge {paid ? "réglée" : "non réglée"} · {count} justificatif(s) conservé(s)</p>
      {selected && <p>{selected.category} · {selected.period} · {selected.recoverable} récupérables avant répartition</p>}
      <p className="text-sm text-muted-foreground">Aucun paiement ni écriture comptable ne sera créé. Le statut de la facture fournisseur reste inchangé.</p>
      {cards.every(c => c.paid) && <p className="text-sm text-warning">Les deux lignes sont marquées réglées. Vérifiez qu’il n’y a eu qu’un seul paiement avant de fusionner.</p>}
      {draftText && <p className="font-medium text-warning">{draftText}</p>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={validated} disabled={!selected || busy}
        onChange={e => validate(e.target.checked)} />J’ai comparé les justificatifs et les règlements. Ces lignes représentent une seule dépense.</label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button disabled={!validated || busy || !selected} onClick={submit}>{busy ? "Fusion en cours…" : "Fusionner les deux charges"}</Button>
    </div>}
  </div>;
}
