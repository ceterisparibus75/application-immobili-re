"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { accept, fileInput, selectionIssue, uploadFile } from "./upload";
import { fileKey, relativeName } from "@/lib/transfer-details";
import { formatFileSize } from "@/lib/file-size";

export type SharedFile = { id: string; name: string; directory?: string; size: number; uploaded?: boolean };

const capacity = 2_000_000_000;
export function collectionPlan(entries: SharedFile[], selected: File[]) {
  const reserved = new Map(entries.map((entry) => [fileKey(entry), entry]));
  const used = entries.reduce((sum, entry) => sum + entry.size, 0);
  const added = selected.filter((item) => !reserved.has(fileKey(fileInput(item))));
  const projected = used + added.reduce((sum, item) => sum + item.size, 0);
  let issue = selectionIssue(selected, [], capacity);
  if (!issue) {
    for (const item of selected) {
      const match = reserved.get(fileKey(fileInput(item)));
      if (match?.uploaded) {
        issue = relativeName(match) + " a déjà été déposé. Retirez-le de la sélection.";
        break;
      }
      if (match && match.size !== item.size) {
        issue =
          "Pour reprendre " + relativeName(match) + ", sélectionnez le fichier d’origine de même taille.";
        break;
      }
    }
  }
  if (!issue && selected.length) {
    issue = selectionIssue(added, entries, capacity - used);
  }
  return { issue, used, projected, count: entries.length + added.length };
}

export function Collection({
  files,
  token,
  session,
}: {
  files: SharedFile[];
  token: string;
  session: string;
}) {
  const [entries, setEntries] = useState(files);
  const [selected, setSelected] = useState<File[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const control = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      control.current?.abort();
    },
    [],
  );
  const { issue, used, projected, count } = collectionPlan(entries, selected);
  async function post(data: object, signal: AbortSignal) {
    const res = await fetch("/api/transfer/" + encodeURIComponent(token), {
      method: "POST",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, session }),
      signal,
    });
    const result = await res.json();
    if (!res.ok || !result.ok) throw Error(result.error || "Demande indisponible.");
    return result;
  }
  function mark(file: SharedFile) {
    setEntries((items) => [...items.filter((e) => e.id !== file.id), file]);
  }
  async function start() {
    if (!selected.length || issue || busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    control.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      for (const file of selected) {
        const meta = fileInput(file);
        const { fileId, grant } = await post({ action: "reserve", file: meta }, signal);
        mark({ ...meta, id: fileId });
        setProgress(0);
        setNotice("Dépôt de " + file.name);
        await uploadFile(file, grant, signal, (sent) => setProgress(sent / file.size));
        await post({ action: "confirm", fileId }, signal);
        mark({ ...meta, id: fileId, uploaded: true });
        setSelected((items) => items.filter((item) => item !== file));
      }
      setNotice("Dépôt confirmé. Les fichiers seront analysés avant leur remise au gestionnaire.");
    } catch {
      setNotice("");
      setError(
        signal.aborted
          ? "Dépôt suspendu. Vérifiez le dépôt avant de le reprendre."
          : "Dépôt interrompu ou refusé. Vérifiez le dépôt avant de reprendre avec le même fichier. Les documents bancaires ne sont pas acceptés.",
      );
    } finally {
      setBusy(false);
      control.current = null;
    }
  }
  async function verify(file: SharedFile) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const controller = new AbortController();
    control.current = controller;
    try {
      await post({ action: "confirm", fileId: file.id }, controller.signal);
      mark({ ...file, uploaded: true });
      setSelected((items) => items.filter((item) => relativeName(fileInput(item)) !== relativeName(file)));
      setNotice("Dépôt confirmé.");
    } catch {
      setError(
        "Confirmation impossible. Reprenez le dépôt avec le fichier d’origine ou demandez un nouveau code.",
      );
    } finally {
      setBusy(false);
      control.current = null;
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <p>
        Déposez jusqu’à 50 fichiers et 2 Go au total. PDF, Word, JPEG, PNG et WebP. Les documents bancaires
        sont exclus.
      </p>
      <div className="space-y-1 rounded-lg border p-3" aria-live="polite">
        <p>
          {entries.length} / 50 emplacements utilisés · {formatFileSize(Math.max(0, capacity - used))}{" "}
          disponibles
        </p>
        <progress className="w-full" aria-label="Capacité réservée" value={used} max={capacity} />
        {entries.some((f) => !f.uploaded) && (
          <p>Les dépôts interrompus conservent leur place. Reprenez-les avec le fichier d’origine.</p>
        )}
        {!!selected.length && !issue && (
          <p>
            Après dépôt · {count} / 50 fichiers · {formatFileSize(capacity - projected)} disponibles
          </p>
        )}
      </div>
      {!!entries.length && (
        <ul className="divide-y border-y">
          {entries.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="break-all">{relativeName(file)}</span>
              {file.uploaded ? (
                "Déposé"
              ) : (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => verify(file)}>
                  Vérifier le dépôt
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <label className="block rounded-xl border border-dashed p-4 font-medium">
        Sélectionner mes fichiers
        <input
          type="file"
          multiple
          accept={accept}
          disabled={busy}
          className="block w-full pt-2"
          onChange={(event) => {
            setSelected(Array.from(event.target.files || []));
            setError("");
            setNotice("");
            event.target.value = "";
          }}
        />
      </label>
      {!!selected.length && (
        <p>
          {selected.length} fichier(s) · {formatFileSize(selected.reduce((n, f) => n + f.size, 0))}
        </p>
      )}
      {!busy && selected.length > 0 && (
        <ul className="divide-y">
          {selected.map((item, index) => (
            <li key={index} className="flex items-center justify-between gap-2 py-1">
              <span className="break-all">
                {relativeName(fileInput(item))} · {formatFileSize(item.size)}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={"Retirer " + item.name}
                onClick={() => {
                  setSelected((items) => items.filter((_, i) => i !== index));
                  setError("");
                }}
              >
                Retirer
              </Button>
            </li>
          ))}
        </ul>
      )}
      {busy ? (
        <>
          <progress className="w-full" value={progress} max={1} aria-label="Progression du dépôt" />
          <Button variant="outline" onClick={() => control.current?.abort()}>
            Suspendre
          </Button>
        </>
      ) : (
        <Button disabled={!selected.length || !!issue} onClick={start}>
          Déposer les fichiers
        </Button>
      )}
      {notice && <p role="status">{notice}</p>}
      {(issue || error) && (
        <p role="alert" className="text-destructive">
          {issue || error}
        </p>
      )}
    </div>
  );
}
