"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveChargeControl } from "@/actions/charge-preflight";

type Props = {
  societyId: string; id: string; finalized: boolean; version: number;
  buildings: { id: string; name: string; rendition?: string }[];
  expenses: { id: string; label: string; documentId?: string }[];
  contracts: string[];
  content: { label: string; doubts: string[]; blocks: string[]; key: string; resolved: boolean; pieces: string[] }[];
  external?: { day: string; documentId: string };
};

export function ChargeControlForm({ societyId, id, finalized, version, buildings, expenses, external, content, contracts }: Props) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function save(form: FormData) {
    const field = (key: string) => String(form.get(key) ?? "").trim();
    setBusy(true);
    try {
      const result = await saveChargeControl(societyId, id, {
        version,
        decisions: content.flatMap(c => field("review-" + c.key) ? [{ key: c.key, reason: field("review-" + c.key) }] : []),
        documents: expenses.flatMap(c => field(c.id) && field(c.id) !== c.documentId ? [{ chargeId: c.id, documentId: field(c.id) }] : []),
        remove: expenses.filter(c => c.documentId && !field(c.id)).map(c => c.id),
        renditions: buildings.flatMap(b => field("date-" + b.id) ? [{ buildingId: b.id, day: field("date-" + b.id) }] : []),
        external: field("day") || field("proof") ? { day: field("day"), documentId: field("proof") } : undefined,
      });
      if (result.error) toast.error(result.error);
      else {
        toast.success("Contrôle enregistré");
        router.refresh();
      }
    } catch { toast.error("Connexion interrompue. Vérifiez le contrôle avant de réessayer."); }
    finally { setBusy(false); }
  }
  if (!finalized && !buildings.length && !expenses.length && !content.length) return null;
  return <details className="mt-2 text-sm">
    <summary className="cursor-pointer font-medium text-primary">Vérifier les clauses, les justificatifs et les dates</summary>
    <form className="mt-3 space-y-3 rounded-lg border p-3" onSubmit={e => { e.preventDefault(); void save(new FormData(e.currentTarget)); }}>
      {content.length > 0 && <section className="space-y-2">
        <p className="font-medium">Contrôle du contenu par dépense</p>
        <div className="flex flex-wrap gap-3">
          {contracts.map((doc, i) => <a key={doc} className="text-primary underline" href={"/documents?documentId=" + encodeURIComponent(doc)} target="_blank" rel="noopener noreferrer">Contrat ou avenant {i + 1}</a>)}
        </div>
        {content.map(c => <div key={c.key} className="space-y-1 rounded-md bg-muted/50 p-3">
          <p className="font-medium">{c.label}</p>
          {c.pieces.map((doc, i) => <a key={doc} className="mr-3 text-primary underline" href={"/documents?documentId=" + encodeURIComponent(doc)} target="_blank" rel="noopener noreferrer">Justificatif {i + 1}</a>)}
          <p className={c.resolved ? "text-success" : "text-destructive"}>
            {c.blocks.length ? "Correction nécessaire" : c.resolved ? c.doubts.length ? "Relecture enregistrée" : "Aucun écart détecté" : "À relire"}
          </p>
          {[...c.blocks, ...c.doubts].map(item => <p key={item} className="text-xs">{item}</p>)}
          {!c.blocks.length && !c.resolved && <label className="block text-xs">
            Après vérification des originaux, indiquez la clause, la page et le calcul qui justifient cette imputation. Laissez vide en cas de doute.
            <textarea name={"review-" + c.key} className="mt-1 block w-full rounded-md border bg-background p-2 text-sm" rows={2} minLength={20} maxLength={1000} />
          </label>}
        </div>)}
      </section>}
      {expenses.length > 0 && <p>Collez le lien GED de la pièce de l’immeuble couvrant chaque dépense. Pour retirer un lien ajouté, effacez le champ. Pour une fusion, joignez un dossier réunissant tous les originaux.</p>}
      {expenses.map(c => <label key={c.id} className="block">{c.label}
        <Input name={c.id} defaultValue={c.documentId} placeholder="Lien ou identifiant GED de la pièce" />
      </label>)}
      {buildings.map(b => <label key={b.id} className="block">Reddition des charges de copropriété · {b.name}
        <Input type="date" name={"date-" + b.id} defaultValue={b.rendition} />
      </label>)}
      {finalized && <fieldset className="space-y-2">
        <legend className="font-medium">Communication hors MyGestia</legend>
        <p className="text-xs text-muted-foreground">Indiquez la date de communication au dernier titulaire et la preuve rattachée au bail couvrant tous les destinataires. Effacez les deux champs pour retirer cette preuve.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label>Date de communication<Input type="date" name="day" defaultValue={external?.day} /></label>
          <label>Preuve de communication<Input name="proof" placeholder="Lien ou identifiant GED" defaultValue={external?.documentId} /></label>
        </div>
      </fieldset>}
      <Button type="submit" disabled={busy} size="sm">{busy ? "Contrôle en cours…" : "Enregistrer et vérifier"}</Button>
    </form>
  </details>;
}
