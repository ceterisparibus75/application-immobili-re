"use client";
import { useEffect, useState } from "react";
import { participantProgress } from "@/lib/dataroom-workspace";
import { GuestAssistant } from "./guest-assistant";
import { Button } from "@/components/ui/button";

type Entry = { documentId: string; updatedAt: string; note: string; reviewed: boolean; favorite: boolean };
type Data = { personal: Entry[]; tracking: boolean; assistantScope?: string; searchable: string[] };
type Piece = { id: string; fileName: string; previewEnabled?: boolean };
type Props = { token: string; headers: Record<string, string>; documents: Piece[]; en: boolean };
class ClosedSession extends Error {}
async function request(url: string, headers: Record<string, string>, payload: unknown) {
  const result = await fetch(url, {
    headers: { ...headers, "Content-Type": "application/json" },
    method: "POST",
    body: JSON.stringify(payload),
  });
  if ([401, 403, 404, 410].includes(result.status))
    throw new ClosedSession("Session expirée ou accès retiré.");
  const data = await result.json();
  if (!result.ok) throw Error(data.error || "Opération impossible");
  return data;
}
function jump(id: string) {
  document.getElementById("piece-" + id)?.scrollIntoView({ block: "center", behavior: "smooth" });
}
function monitorActivity(pulse: () => void) {
  let active = performance.now();
  const update = () => {
    active = performance.now();
  };
  const beat = () => {
    if (document.visibilityState === "visible" && document.hasFocus() && performance.now() - active < 45000)
      pulse();
  };
  window.addEventListener("scroll", update);
  window.addEventListener("keydown", update);
  window.addEventListener("pointerdown", update);
  beat();
  const timer = setInterval(beat, 20000);
  return () => {
    clearInterval(timer);
    window.removeEventListener("scroll", update);
    window.removeEventListener("keydown", update);
    window.removeEventListener("pointerdown", update);
  };
}
export function GuestWorkspace(props: Props) {
  return <ScopedWorkspace key={JSON.stringify([props.token, props.headers])} {...props} />;
}
function ScopedWorkspace({ token, headers, documents, en }: Props) {
  const url = "/api/dataroom/" + encodeURIComponent(token) + "/workspace";
  const [data, setData] = useState<Data>();
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState("");
  const [mode, setMode] = useState("all");
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState(false);
  const translate = (fr: string, eng: string) => (en ? eng : fr);
  const serialized = JSON.stringify(headers);
  useEffect(() => {
    let alive = true;
    const start = Date.now();
    let end = Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function check() {
      if (alive && Date.now() >= end) {
        setData(undefined);
        setError(en ? "Session expired. Reload your room." : "Session expirée. Rechargez votre dossier.");
      }
    }
    request(url, JSON.parse(serialized), { kind: "load" })
      .then((x) => {
        if (!alive) return;
        end = start + (Number.isFinite(x.validForMs) ? x.validForMs : 0);
        if (Date.now() >= end) return check();
        timer = setTimeout(check, end - Date.now());
        document.addEventListener("visibilitychange", check);
        setData(x);
      })
      .catch(() => {
        if (alive) setError("Espace personnel indisponible.");
      });
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [url, serialized, en]);
  const entries = new Map(data?.personal.map((d) => [d.documentId, d]));
  const shown = documents.filter(
    (d) =>
      mode === "all" || (mode === "favorite" ? entries.get(d.id)?.favorite : !entries.get(d.id)?.reviewed),
  );
  const id = shown.find((d) => d.id === chosen)?.id ?? shown[0]?.id;
  const current = entries.get(id);
  useEffect(() => {
    if (!record || !id || !data?.tracking) return;
    return monitorActivity(() => {
      void request(url, JSON.parse(serialized), { kind: "pulse", documentId: id }).catch((error) => {
        setRecord(false);
        if (error instanceof ClosedSession) setData(undefined);
      });
    });
  }, [data?.tracking, record, id, url, serialized]);
  if (!data) return error ? <p role="alert">{error}</p> : null;
  const progress = participantProgress(documents.length, data.personal.filter((p) => p.reviewed).length);
  async function submit(form: FormData) {
    setBusy(true);
    setError("");
    try {
      const entry: Entry = await request(url, headers, {
        kind: "save",
        documentId: id,
        note: form.get("note"),
        favorite: form.has("favorite"),
        reviewed: form.has("reviewed"),
        revision: current?.updatedAt ?? null,
      });
      setData((prev) =>
        prev
          ? { ...prev, personal: [...prev.personal.filter((e) => e.documentId !== entry.documentId), entry] }
          : prev,
      );
    } catch (err) {
      if (err instanceof ClosedSession) setData(undefined);
      setError(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <details
        onToggle={(event) => {
          if (!event.currentTarget.open) setRecord(false);
        }}
      >
        <summary className="cursor-pointer font-semibold">
          {translate("Mon audit privé", "My private review")} · {progress} %
        </summary>
        <progress value={progress} max={100} className="mt-3 h-2 w-full accent-primary" />
        <p className="my-2 text-muted-foreground">
          {translate(
            "Vos notes et favoris ne sont pas transmis au gestionnaire. Ils sont liés à votre invitation.",
            "Notes and bookmarks are private to this invitation.",
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <select
            className="rounded border p-2"
            aria-label="Filtre personnel"
            value={mode}
            onChange={(e) => setMode(e.target.value)}
          >
            <option value="all">{translate("Tout", "All")}</option>
            <option value="favorite">{translate("Favoris", "Bookmarks")}</option>
            <option value="todo">{translate("À examiner", "To review")}</option>
          </select>
          <select
            aria-label="Pièce à examiner"
            className="min-w-0 flex-1 rounded border p-2"
            value={id ?? ""}
            onChange={(e) => setChosen(e.target.value)}
          >
            {shown.map((d) => (
              <option key={d.id} value={d.id}>
                {d.fileName}
              </option>
            ))}
          </select>
        </div>
        {id ? (
          <form
            key={id + (current?.updatedAt ?? "")}
            className="mt-3 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(new FormData(e.currentTarget));
            }}
          >
            <textarea
              aria-label="Note privée"
              className="w-full rounded border p-2"
              name="note"
              maxLength={3000}
              placeholder={translate("Note privée", "Private note")}
              defaultValue={current?.note}
            />
            <div className="flex flex-wrap items-center gap-3">
              <label>
                <input name="favorite" type="checkbox" defaultChecked={current?.favorite} />{" "}
                {translate("Favori", "Bookmark")}
              </label>
              <label>
                <input name="reviewed" type="checkbox" defaultChecked={current?.reviewed} />{" "}
                {translate("Vérifié", "Reviewed")}
              </label>
              <Button disabled={busy} size="sm">
                {translate("Enregistrer", "Save")}
              </Button>
              <Button size="sm" type="button" variant="outline" onClick={() => jump(id)}>
                {translate("Aller à la pièce", "Go to file")}
              </Button>
            </div>
          </form>
        ) : (
          <p>{translate("Aucun résultat", "No results")}</p>
        )}
        {data.tracking && (
          <label className="mt-3 block">
            <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} />{" "}
            {translate(
              "Partager avec le gestionnaire une estimation de mon temps actif sur la pièce sélectionnée pendant cette session.",
              "Share estimated active time on the selected file with the manager for this session.",
            )}
          </label>
        )}
      </details>
      {!!data.searchable.length && data.assistantScope && (
        <GuestAssistant
          key={data.assistantScope}
          token={token}
          url={url}
          headers={headers}
          en={en}
          scope={data.assistantScope}
          jump={jump}
          documents={documents.filter((d) => data.searchable.includes(d.id))}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
