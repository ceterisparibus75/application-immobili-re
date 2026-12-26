"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";

type Entry = { id: string; current: boolean; name: string; until: string };
export function CommercialPortal({
  token,
  headers,
  en,
}: {
  token: string;
  headers: Record<string, string>;
  en: boolean;
}) {
  const [rooms, set] = useState<Entry[]>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const tr = (fr: string, english: string) => (en ? english : fr);
  async function load(mode: "list" | "forget") {
    if (busy) return;
    wait(true);
    fail(false);
    set(undefined);
    try {
      const response = await fetch("/api/dataroom/" + token + "/portfolio", {
        method: "POST",
        headers: { ...headers, "x-portfolio": mode },
        cache: "no-store",
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      set(data.rooms);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <details className="rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        {tr("Mes dossiers acquéreur", "My buyer workspace")}
      </summary>
      <p className="my-3 text-muted-foreground">
        {tr(
          "Ajoutez chaque dossier après son ouverture. Ce navigateur retient jusqu’à 12 invitations vérifiées pendant 30 minutes pour cette adresse et cette société. Chaque dossier garde ses contrôles d’accès.",
          "Add each room after opening it. This browser remembers up to 12 verified invitations for this email and company for 30 minutes. Each room still requires its own access checks.",
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="button" disabled={busy} onClick={() => void load("list")}>
          {tr("Ajouter ce dossier et afficher ma liste", "Add this room and show my list")}
        </Button>
        <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void load("forget")}>
          {tr("Effacer ma liste", "Clear list")}
        </Button>
      </div>
      {error && <p role="alert">{tr("Accès à la liste indisponible.", "Room list unavailable.")}</p>}
      {rooms?.length === 0 && <p role="status">{tr("Liste effacée.", "List cleared.")}</p>}
      <ul className="divide-y">
        {rooms?.map((r) => (
          <li className="flex flex-wrap items-center justify-between gap-2 py-3" key={r.id}>
            <span className="break-all">
              {r.name} · {tr("Fin le ", "Expires ")}
              {new Date(r.until).toLocaleDateString(en ? "en-GB" : "fr-FR")}
            </span>
            {r.current ? (
              <strong>{tr("Dossier ouvert", "Current room")}</strong>
            ) : (
              <a
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline"
                href={"/dataroom/share/i-" + r.id}
              >
                {tr("Ouvrir", "Open")}
              </a>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
