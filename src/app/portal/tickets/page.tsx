"use client";

import { useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, createTicketSchema } from "@/validations/ticket";
import { TicketList } from "./ticket-list";

const empty = { subject: "", description: "", location: "", category: "MAINTENANCE", priority: "NORMALE" };
const receiptSchema = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]+$/), ticketNumber: z.string().trim().min(1) });
const uncertain = "Envoi non confirmé. Vérifiez la liste avant de renvoyer votre demande pour éviter un doublon.";
const field = "block min-h-11 w-full rounded-md border bg-background px-2 text-base";

export default function PortalTicketsPage() {
  const [revision, refresh] = useState(0);
  const [draft, setDraft] = useState(empty);
  const [receipt, setReceipt] = useState<z.infer<typeof receiptSchema> | null>(null);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState("");
  const sending = useRef(false);
  const attempt = useRef<string | null>(null);
  const dirty = Object.keys(empty).some(k => draft[k as keyof typeof empty] !== empty[k as keyof typeof empty]);
  function reset() {
    attempt.current = null;
    setDraft(empty);
    setError("");
    setInvalid("");
    setOpen(false);
  }
  function bind(key: keyof typeof empty) {
    return {
      name: key, value: draft[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        attempt.current = null;
        setDraft({ ...draft, [key]: e.target.value });
        if (invalid === key) { setInvalid(""); setError(""); }
      },
    };
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    const parsed = createTicketSchema.safeParse({
      ...draft, subject: draft.subject.trim(), description: draft.description.trim(), location: draft.location.trim() || null,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const key = String(issue.path[0]);
      setInvalid(key);
      setError(issue.message);
      const input = event.currentTarget.elements.namedItem(key);
      if (input instanceof HTMLElement) input.focus();
      return;
    }
    sending.current = true;
    setCreating(true);
    setError("");
    setReceipt(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch("/api/portal/tickets", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": attempt.current ??= crypto.randomUUID() },
        signal: controller.signal, body: JSON.stringify(parsed.data),
      });
      if (res.status === 401) {
        setError("Session expirée. Conservez votre texte avant de vous reconnecter.");
      } else if (res.status === 400) {
        const json = await res.json();
        setError(typeof json?.error === "string" && json.error ? json.error : "Vérifiez les informations saisies.");
      } else {
        if (res.status !== 201) throw new Error();
        const data = receiptSchema.parse((await res.json()).data);
        setReceipt(data);
        reset();
        refresh(i => i + 1);
      }
    } catch {
      setError(uncertain);
      refresh(i => i + 1);
    } finally {
      window.clearTimeout(timer);
      sending.current = false;
      setCreating(false);
    }
  }

  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Mes demandes</h1>
        <p className="text-muted-foreground">Signalez un problème ou contactez votre gestionnaire.</p>
      </div>
      <Dialog open={open} onOpenChange={value => { if (!sending.current) setOpen(value); }}>
        <DialogTrigger asChild><Button className="min-h-11">{dirty ? "Reprendre le brouillon" : "Nouvelle demande"}</Button></DialogTrigger>
        <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Nouvelle demande</DialogTitle>
            <DialogDescription>Fermer conserve votre saisie sur cette page. La quitter ou la recharger efface le brouillon.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} noValidate className="min-w-0 space-y-3">
            <fieldset disabled={creating} className="min-w-0 space-y-3">
              <label className="block">Sujet *
                <Input {...bind("subject")} required maxLength={200} className={field} aria-invalid={invalid === "subject"}
                  aria-describedby={invalid === "subject" ? "ticket-error" : undefined} placeholder="Ex. Fuite sous le lavabo" />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="min-w-0">Catégorie *
                  <select {...bind("category")} required className={field}>
                    {TICKET_CATEGORIES.map(k => <option key={k} value={k}>{TICKET_CATEGORY_LABELS[k]}</option>)}
                  </select>
                </label>
                <label className="min-w-0">Priorité
                  <select {...bind("priority")} className={field}>
                    {TICKET_PRIORITIES.map(k => <option key={k} value={k}>{TICKET_PRIORITY_LABELS[k]}</option>)}
                  </select>
                </label>
              </div>
              <label className="block">Localisation (facultatif)
                <Input {...bind("location")} maxLength={200} className={field} placeholder="Ex. Salle de bain" />
              </label>
              <label className="block">Description *
                <Textarea {...bind("description")} required rows={4} maxLength={5000} className="text-base"
                  aria-invalid={invalid === "description"} aria-describedby={invalid === "description" ? "ticket-error" : "ticket-count"}
                  placeholder="Depuis quand et dans quelles circonstances ?" />
              </label>
              <p className="text-xs" id="ticket-count">{draft.description.length} / 5 000 caractères</p>
            </fieldset>
            {error && <p id="ticket-error" role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>}
            {creating && <p role="status">Envoi en cours…</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {dirty && <Button disabled={creating} variant="ghost" type="button" onClick={reset}>Effacer le brouillon</Button>}
              <Button disabled={creating} variant="outline" type="button" onClick={() => setOpen(false)}>Fermer</Button>
              <Button type="submit" disabled={creating}>Envoyer</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
    {receipt && <p role="status" className="[overflow-wrap:anywhere]">Demande enregistrée. <a className="underline" href={`/portal/tickets/${receipt.id}`}>Consulter {receipt.ticketNumber}</a></p>}
    <TicketList revision={revision} />
  </div>;
}
