"use client";
import { useState, useEffect } from "react";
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
  const [query, search] = useState("");
  const [sent, directory] = useState(false);
  const [after, next] = useState<string | null>(null);
  const [clock, tick] = useState(0);
  useEffect(() => {
    if (!rooms?.length) return;
    const cleanup = setTimeout(
      () => {
        set(undefined);
        next(null);
        search("");
      },
      30 * 60 * 1000,
    );
    const refresh = () => tick(Date.now());
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      clearTimeout(cleanup);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [rooms]);
  const shown = rooms
    ?.filter((r) => +new Date(r.until) > clock && r.name.toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a, b) => +new Date(a.until) - +new Date(b.until));
  async function load(mode: "list" | "forget" | "sent", cursor?: string) {
    if (busy) return;
    wait(true);
    fail(false);
    set(undefined);
    search("");
    next(null);
    try {
      const response = await fetch("/api/dataroom/" + token + "/portfolio", {
        method: "POST",
        headers: { ...headers, "x-portfolio": mode, ...(cursor ? { "x-after": cursor } : {}) },
        cache: "no-store",
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      tick(Date.now());
      directory(mode === "sent");
      next(data.after || null);
      set(data.rooms);
    } catch {
      set(undefined);
      next(null);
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
          "Consultez toutes vos invitations envoyées ou créez une liste de favoris en ajoutant chaque dossier après son ouverture. Ce navigateur retient jusqu’à 12 favoris pendant 30 minutes. Chaque dossier garde ses contrôles d’accès.",
          "Browse your invitations or add rooms to your favourites after opening them. This browser remembers up to 12 favourites for 30 minutes. Each room retains its own access checks.",
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="h-auto whitespace-normal"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => void load("sent")}
        >
          {tr(
            "Toutes mes invitations actives dans cette société",
            "All my active invitations with this company",
          )}
        </Button>
        <Button
          className="h-auto whitespace-normal"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => void load("list")}
        >
          {tr("Ajouter ce dossier et afficher ma liste", "Add this room and show my list")}
        </Button>
        <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void load("forget")}>
          {tr("Effacer ma liste", "Clear list")}
        </Button>
      </div>
      {error && <p role="alert">{tr("Accès à la liste indisponible.", "Room list unavailable.")}</p>}
      {sent && rooms && (
        <p className="my-2">
          {tr(
            "Invitations envoyées à votre adresse, par date d’expiration sur cette page. Chaque ouverture exige les contrôles du dossier.",
            "Invitations sent to your address, ordered by expiry on this page. Each room retains its own access checks.",
          )}
        </p>
      )}
      {!!rooms?.length && (
        <label className="mt-2 block">
          {tr("Rechercher sur cette page", "Search this page")}
          <input
            type="search"
            className="block w-full rounded border bg-background p-2"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      )}
      {rooms && !shown?.length && (sent || rooms.length > 0) && (
        <p role="status">{tr("Aucune invitation sur cette page.", "No invitations on this page.")}</p>
      )}
      {!sent && rooms?.length === 0 && <p role="status">{tr("Liste effacée.", "List cleared.")}</p>}
      <ul className="divide-y">
        {shown?.map((r) => (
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
      {after && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void load("sent", after)}
        >
          {tr("Page suivante", "Next page")}
        </Button>
      )}
    </details>
  );
}
