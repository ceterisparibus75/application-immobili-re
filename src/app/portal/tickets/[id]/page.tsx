"use client";

import Link from "next/link";
import { useState, useEffect, useRef } from "react";
import { useParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Loader2, Send, User, Headset } from "lucide-react";
import { z } from "zod";
import {
  TICKET_CATEGORY_LABELS, TICKET_CATEGORIES, TICKET_STATUSES, TICKET_PRIORITIES,
} from "@/validations/ticket";
import { TicketPriorityBadge, TicketStatusBadge } from "@/components/ui/status-badge";

const detailSchema = z.object({
  id: z.string(), ticketNumber: z.string(), subject: z.string(), location: z.string().nullish(),
  createdAt: z.string().datetime({ offset: true }), status: z.enum(TICKET_STATUSES),
  priority: z.enum(TICKET_PRIORITIES), category: z.enum(TICKET_CATEGORIES),
  messages: z.array(z.object({
    id: z.string(), createdAt: z.string().datetime({ offset: true }), authorType: z.string(),
    authorName: z.string(), content: z.string(),
  })),
});
type Ticket = z.infer<typeof detailSchema>;

export default function PortalTicketDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <Conversation key={id} ticketId={id} />;
}

function Conversation({ ticketId }: { ticketId: string }) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const attempt = useRef<string | null>(null);
  const [newMessage, setNewMessage] = useState("");
  const conversation = useRef<HTMLDivElement>(null);

  function reload() {
    setTicket(null);
    setError("");
    refresh(i => i + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
      setError("Délai dépassé. La conversation n’a pas pu être chargée.");
    }, 15000);
    async function read() {
      try {
        const res = await fetch(`/api/portal/tickets/${encodeURIComponent(ticketId)}`, { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (res.status === 404) return setError("Demande introuvable.");
        if (res.status === 401) return setError("Session expirée.");
        if (!res.ok) throw new Error();
        const data = detailSchema.parse((await res.json()).data);
        if (data.id !== ticketId) throw new Error();
        if (!controller.signal.aborted) setTicket(data);
      } catch {
        if (!controller.signal.aborted) setError("Impossible de charger la conversation.");
      } finally {
        window.clearTimeout(timer);
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [ticketId, revision]);

  useEffect(() => {
    const box = conversation.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [ticket]);

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!newMessage.trim() || !ticket || ticket.status === "FERME" || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setNotice("");
    setConfirmed(false);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(`/api/portal/tickets/${encodeURIComponent(ticketId)}/messages`, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "Idempotency-Key": attempt.current ??= crypto.randomUUID() },
        body: JSON.stringify({ content: newMessage.trim() }),
      });
      if (res.status === 400) return setNotice("Réponse refusée. Vérifiez le texte et l’état de la demande.");
      if (res.status === 401) return setNotice("Session expirée. Conservez votre réponse avant de vous reconnecter.");
      if (res.status !== 201) throw new Error();
      z.object({ id: z.string().trim().min(1) }).parse((await res.json()).data);
      attempt.current = null;
      setNewMessage("");
      setConfirmed(true);
      reload();
    } catch {
      setNotice("Envoi non confirmé. Actualisez la conversation avant de renvoyer votre réponse.");
    } finally {
      window.clearTimeout(timer);
      sendingRef.current = false;
      setSending(false);
    }
  }

  const acknowledgement = confirmed && <p role="status">Réponse enregistrée.</p>;
  if (!ticket) return <div className="space-y-3">
    {acknowledgement}
    {error ? <><p role="alert">{error}</p><Button onClick={reload}>Réessayer</Button></> :
      <p role="status">Chargement de la conversation…</p>}
    <Link className="block underline" href="/portal/tickets">Retour aux demandes</Link>
  </div>;

  const isClosed = ticket.status === "FERME";

  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      {/* Header */}
      <div className="flex items-start gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/portal/tickets">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-mono text-muted-foreground">
              {ticket.ticketNumber}
            </span>
            <TicketStatusBadge status={ticket.status} />
            <TicketPriorityBadge status={ticket.priority} className="text-xs" />
          </div>
          <h1 className="text-xl font-bold tracking-tight mt-1">{ticket.subject}</h1>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground mt-1">
            <span>{TICKET_CATEGORY_LABELS[ticket.category] ?? ticket.category}</span>
            {ticket.location && <span>- {ticket.location}</span>}
            <span>Créée le {new Date(ticket.createdAt).toLocaleDateString("fr-FR")}</span>
          </div>
        </div>
      </div>

      {/* Messages */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Conversation</CardTitle>
        </CardHeader>
        <CardContent>
          <div ref={conversation} role="region" aria-label="Messages" tabIndex={0} className="space-y-4 max-h-[60vh] overflow-y-auto pr-2">
            {ticket.messages.map((msg) => {
              const isTenant = msg.authorType === "TENANT";
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${isTenant ? "justify-end" : "justify-start"}`}
                >
                  {!isTenant && (
                    <div className="flex-shrink-0 h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center">
                      <Headset className="h-4 w-4 text-primary" />
                    </div>
                  )}
                  <div
                    className={`max-w-[75%] rounded-lg px-4 py-3 ${
                      isTenant
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span className="text-xs font-medium">
                        {msg.authorName}
                      </span>
                      <span className="text-xs opacity-70">
                        {new Date(msg.createdAt).toLocaleString("fr-FR", {
                          day: "2-digit",
                          month: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                  </div>
                  {isTenant && (
                    <div className="flex-shrink-0 h-8 w-8 rounded-full bg-primary flex items-center justify-center">
                      <User className="h-4 w-4 text-primary-foreground" />
                    </div>
                  )}
                </div>
              );
            })}

          </div>

          {acknowledgement}
          {notice && <p role="alert">{notice}</p>}
          <Button type="button" variant="outline" className="mt-3 whitespace-normal" disabled={sending} onClick={() => {
            setNotice(""); reload();
          }}>Actualiser la conversation</Button>
          {isClosed && newMessage && <p className="whitespace-pre-wrap">Brouillon non envoyé · {newMessage}</p>}
          {!isClosed ? (
            <form onSubmit={handleSendMessage} className="mt-4 flex gap-2">
              <Textarea
                value={newMessage}
                onChange={(e) => { attempt.current = null; setNewMessage(e.target.value); }}
                aria-label="Votre réponse" disabled={sending} placeholder="Écrivez votre message…"
                rows={2}
                className="flex-1 resize-none"
                maxLength={5000}
              />
              <Button aria-label="Envoyer"
                type="submit"
                size="icon"
                disabled={sending || !newMessage.trim()}
                className="self-end"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </Button>
            </form>
          ) : (
            <div className="mt-4 rounded-md bg-muted p-3 text-sm text-muted-foreground text-center">
              Cette demande est fermée. Vous ne pouvez plus y répondre.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
