"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Split } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatCurrency as eur, formatDate } from "@/lib/utils";
import { matchesSearch, splitBalance, type Supplement } from "@/lib/supplier-split";
import { supplierEntries, reconcileSupplierSplit } from "@/actions/supplier-split";
import type { getSupplierInvoicesToReconcile } from "@/actions/bank-reconciliation-queries";

export type Bills = Awaited<ReturnType<typeof getSupplierInvoicesToReconcile>>;
type Entries = Awaited<ReturnType<typeof supplierEntries>>;

export function SupplierSplit({ societyId, bankAccountId, bank, invoices, done }: {
  societyId: string; bankAccountId: string;
  bank: { id: string; amount: number; label: string; transactionDate: Date };
  invoices: Bills; done: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const [entries, setEntries] = useState<Entries>([]);
  const [entryId, choose] = useState("");
  const [query, search] = useState("");
  const [ids, select] = useState<string[]>([]);
  const [extras, edit] = useState<Supplement[]>([]);
  const [proof, setProof] = useState("");
  const confirm = useConfirm();
  const eligible = invoices.filter(i => i.status === "VALIDATED" && i.currency === "EUR" && !i.paymentStatus
    && !i.hasTransfer && !i.bankJournalEntryId && !i.paymentExecutedAt && !i.paymentScheduledAt && (!i.bankAccountId || i.bankAccountId === bankAccountId)
    && i.supplierName?.trim() && (i.amountTTC ?? 0) > 0 && (i.amountTTC ?? 0) <= -bank.amount);
  const selected = eligible.filter(i => ids.includes(i.id));
  const supplier = selected[0]?.supplierName?.trim().toLowerCase();
  const visible = eligible.filter(i => ids.includes(i.id) || ((!supplier || i.supplierName?.trim().toLowerCase() === supplier)
    && matchesSearch(query, [i.supplierName, i.invoiceNumber], i.amountTTC!)));
  const entry = entries.find(e => e.id === entryId);
  const balance = splitBalance(bank.amount, selected.map(i => i.amountTTC!), extras);
  function load() {
    start(async () => {
      try {
        setEntries(await supplierEntries(societyId, bank.id));
        choose("");
        setOpen(true);
      } catch { toast.error("Impossible de charger le journal de banque."); }
    });
  }
  async function submit() {
    if (!entry || !balance.valid) return;
    if (!await confirm({ title: "Confirmer le rapprochement de " + eur(-bank.amount) + " ?",
        description: <span className="block max-h-[45vh] overflow-y-auto break-words">{[bank.label, entry.bank + " · " + entry.supplier, ...selected.map(i =>
          [i.supplierName, i.invoiceNumber, eur(i.amountTTC!)].join(" · ")), ...extras.map(e => e.label + " " + e.amount + " €"),
          proof, "Les factures et leurs charges seront soldées. Aucun virement ne sera émis."].join(" — ")}</span>,
        confirmLabel: "Confirmer le rapprochement" })) return;
    start(async () => {
      try {
        const result = await reconcileSupplierSplit(societyId, {
          transactionId: bank.id, bankAccountId, entryId, entryVersion: entry.version,
          amount: bank.amount, label: bank.label, date: bank.transactionDate.toISOString(),
          invoices: selected.map(i => ({ id: i.id, version: i.updatedAt.toISOString() })), extras, proof,
        });
        if (result.error) return void toast.error(result.error);
        toast.success("Débit rapproché et factures soldées");
        setOpen(false);
        done();
      } catch { toast.error("Vérifiez l’historique avant de réessayer."); }
    });
  }
  return <>
    <Button className="w-full" variant="outline" disabled={busy} onClick={load}>
      <Split className="h-4 w-4" />Ventiler un débit fournisseur
    </Button>
    <Dialog open={open} onOpenChange={v => { if (!busy) setOpen(v); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto">
        <DialogTitle>Ventiler {eur(-bank.amount)}</DialogTitle>
        <DialogDescription>{formatDate(bank.transactionDate)} · {bank.label}</DialogDescription>
        <fieldset disabled={busy} className="space-y-4 min-w-0 text-sm">
          <legend className="font-semibold">1. Vérifiez le compte et le bénéficiaire</legend>
          {!entries.length ? <p>Aucune écriture de banque disponible à cette date et pour ce montant. La ventilation nécessite une écriture BQUE en brouillon non liée, du même jour et du même montant.</p> :
          entries.map(e => <label key={e.id} className="flex items-center gap-2 rounded-lg border p-3">
            <input type="radio" name="entry" checked={entryId === e.id} onChange={() => choose(e.id)} />
            <span>{e.bank} → {e.supplier}<br/>{e.label}</span>
          </label>)}
          <h3 className="font-semibold">2. Cochez les factures du même fournisseur</h3>
          <Input type="search" placeholder="Fournisseur, numéro ou montant" aria-label="Filtrer les factures" value={query} onChange={e => search(e.target.value)}/>
          <div className="max-h-44 overflow-y-auto divide-y">
            {!visible.length && <p>Aucune facture éligible dans cette sélection. Vérifiez le filtre, le compte et le montant de la facture, qui ne doit pas dépasser le débit.</p>}
            {visible.map(i => <div key={i.id} className="flex items-center gap-2 py-2">
              <label className="flex flex-1 items-center gap-2">
                <input type="checkbox" checked={ids.includes(i.id)} disabled={!ids.includes(i.id) && ids.length >= 50}
                  onChange={e => select(e.target.checked ? [...ids, i.id] : ids.filter(id => id !== i.id))}/>
                <span>{i.supplierName} · {i.invoiceDate && formatDate(i.invoiceDate)}<br/>{eur(i.amountTTC!)}</span>
              </label>
              <Link target="_blank" className="text-primary underline" href={"/banque/factures-fournisseurs/" + i.id}>{i.invoiceNumber || "Voir la facture"}</Link>
            </div>)}
          </div>
          <h3 className="font-semibold">3. Justifiez les éventuels compléments</h3>
          <p className="text-xs text-muted-foreground">Ces lignes expliquent le débit sans créer de charge ni d’écriture comptable.</p>
          {extras.map((row, index) => <div key={index} className="flex gap-2">
            <Input placeholder="Ex. Régularisation 2024" aria-label="Motif" maxLength={100} value={row.label}
              onChange={e => edit(extras.map((x,n) => n === index ? {...row,label:e.target.value} : x))}/>
            <Input className="w-28" inputMode="decimal" placeholder="0,00 €" aria-label="Montant en euros" value={row.amount}
              onChange={e => edit(extras.map((x,n) => n === index ? {...row,amount:e.target.value} : x))}/>
            <Button variant="ghost" aria-label="Retirer ce complément" onClick={() => edit(extras.filter((_,n) => n !== index))}>×</Button>
          </div>)}
          <Button size="sm" variant="outline" disabled={extras.length >= 20} onClick={() => edit([...extras,{label:"",amount:""}])}>+ Ajouter un complément</Button>
          <Input placeholder="Référence du justificatif (obligatoire)" aria-label="Référence du justificatif" maxLength={200} value={proof} onChange={e => setProof(e.target.value)}/>
          <div aria-live="polite" className="rounded-lg bg-muted p-3 tabular-nums">
            Factures {eur(balance.billed/100)} · Compléments {eur(balance.added/100)}
            <p className={balance.remaining ? "text-warning" : "text-success"}>{balance.remaining < 0 ? "Dépassement" : "Reste à affecter"} · {eur(Math.abs(balance.remaining)/100)}</p>
          </div>
          <Button className="w-full" disabled={busy || !entry || !balance.valid || proof.trim().length < 4} onClick={submit}>Vérifier et rapprocher</Button>
        </fieldset>
      </DialogContent>
    </Dialog>
  </>;
}
