"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ShieldCheck, LockKeyhole, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { demoFiles, initialDemo, sampleGuests, stepDemo, type DemoRole, type DemoEvent } from "@/lib/dataroom-demo";
const labels = {
  draft: "À inviter",
  sent: "Code envoyé",
  verified: "Signature attendue",
  signed: "Accès ouvert",
  refused: "Signature refusée",
  revoked: "Révoqué",
};
export function DemoRoomClient() {
  const [room, setRoom] = useState(initialDemo);
  const [role, setRole] = useState<DemoRole>(0);
  const [code, setCode] = useState("");
  const [opened, setOpened] = useState<number | null>(null);
  const [purged, setPurged] = useState(false);
  const visit = room.visits[role];
  const files = demoFiles(visit, role);
  const selected = files.find((f) => f.id === opened);
  function purge() {
    setRoom(initialDemo());
    setCode("");
    setOpened(null);
    setRole(0);
    setPurged(true);
  }
  useEffect(() => {
    const timer = setTimeout(purge, 15 * 60 * 1000);
    return () => clearTimeout(timer);
  }, [room]);
  function act(event: DemoEvent) {
    setRoom((r) => stepDemo(r, event));
    setPurged(false);
    setOpened(event.type === "read" ? event.id : null);
    setCode("");
  }
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link href="/dataroom" className="inline-flex items-center gap-2 text-sm">
        <ArrowLeft size={16} />
        Datarooms
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[var(--color-brand-deep)] p-6 text-white">
        <div>
          <p className="text-xs uppercase tracking-widest">Démonstration locale</p>
          <h1 className="mt-1 text-2xl font-bold">Résidence Les Tilleuls</h1>
          <p className="mt-2 text-sm">8 lots · 3 profils fictifs · 4 pièces de démonstration</p>
        </div>
        <Button variant="secondary" onClick={purge}>
          <RotateCcw />
          Effacer la simulation
        </Button>
      </header>
      <p className="text-sm text-muted-foreground">
        Aucun envoi d’e-mail, aucune signature réelle, aucune écriture dans la GED. Les données simulées s’effacent au
        rechargement ou après 15 minutes sans action.
      </p>
      {purged && <p role="status">Toutes les invitations, signatures et consultations simulées ont été effacées.</p>}
      <div className="grid gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="space-y-4 rounded-xl border bg-card p-5">
          <h2 className="text-lg font-semibold">1. Gestionnaire</h2>
          <p className="text-sm text-muted-foreground">
            Choisissez un groupe et invitez son représentant. Comparez les pièces disponibles après signature.
          </p>
          {sampleGuests.map((g, i) => (
            <button
              type="button"
              aria-pressed={i === role}
              key={g.email}
              className="block w-full rounded-lg border p-3 text-left aria-pressed:border-primary aria-pressed:bg-primary/5"
              onClick={() => {
                setRole(i as DemoRole);
                setCode("");
                setOpened(null);
              }}
            >
              <span className="block font-medium">{g.role}</span>
              <span className="break-all text-sm">{g.email}</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {labels[room.visits[i].status]} · Pièces vues {room.visits[i].views.length}
              </span>
            </button>
          ))}
          {["draft", "revoked", "refused"].includes(visit.status) ? (
            <Button onClick={() => act({ role, type: "invite" })}>Simuler l’invitation</Button>
          ) : (
            <Button variant="outline" onClick={() => act({ role, type: "revoke" })}>
              Révoquer l’accès
            </Button>
          )}
        </section>
        <section className="space-y-4 rounded-xl border bg-card p-5">
          <h2 className="text-lg font-semibold">2. Visiteur · {sampleGuests[role].name}</h2>
          {visit.status !== "signed" && (
            <p className="flex items-center gap-2 text-sm">
              <LockKeyhole size={16} />
              Documents masqués
            </p>
          )}
          {visit.status === "draft" && <p>En attente d’une invitation du gestionnaire.</p>}
          {visit.status === "sent" && (
            <div className="space-y-3">
              <p>
                Le code de la boîte de réception fictive est <strong>000123</strong>.
              </p>
              <label>
                Code de démonstration
                <Input
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                />
              </label>
              {code.length === 6 && code !== "000123" && <p role="alert">Code incorrect.</p>}
              <Button disabled={code !== "000123"} onClick={() => act({ type: "verify", role, code })}>
                Vérifier le code
              </Button>
            </div>
          )}
          {visit.status === "verified" && (
            <div className="space-y-4 rounded-lg border p-4">
              <h3 className="font-semibold">Accord fictif de confidentialité</h3>
              <p>
                Dans cet exercice, {sampleGuests[role].name} consulte les données de la résidence sans les diffuser.
                Cette simulation ne crée aucun engagement et n’appelle pas DocuSign.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => act({ role, type: "sign" })}>Simuler la signature</Button>
                <Button variant="outline" onClick={() => act({ role, type: "refuse" })}>
                  Refuser
                </Button>
              </div>
            </div>
          )}
          {(visit.status === "refused" || visit.status === "revoked") && (
            <p>{labels[visit.status]}. Une nouvelle invitation est nécessaire.</p>
          )}
          {visit.status === "signed" && (
            <>
              <p className="flex items-center gap-2 text-sm">
                <ShieldCheck size={18} />
                Signature simulée · {visit.views.length} / {files.length} pièces consultées
              </p>
              {files.map((f) => (
                <Button
                  variant="outline"
                  key={f.id}
                  className="w-full justify-start whitespace-normal"
                  onClick={() => act({ type: "read", id: f.id, role })}
                >
                  {f.name}
                </Button>
              ))}
              {selected && (
                <article className="space-y-4 rounded-md border bg-background p-6">
                  <p className="text-xs uppercase tracking-widest text-muted-foreground">
                    Exemple · {sampleGuests[role].role}
                  </p>
                  <h3 className="font-semibold">{selected.name}</h3>
                  <p>{selected.text}</p>
                </article>
              )}
            </>
          )}
        </section>
      </div>
      <section className="space-y-2 rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Journal local · 20 dernières actions</h2>
        {room.events.length ? (
          <ol>
            {room.events.map((event, i) => (
              <li className="border-b py-2 text-sm" key={i}>
                {event}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">Aucune action simulée.</p>
        )}
      </section>
    </div>
  );
}
