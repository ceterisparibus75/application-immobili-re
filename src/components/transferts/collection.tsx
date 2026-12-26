"use client";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { accept, fileInput, selectionIssue, uploadFile } from "./upload";
import { isBankDocument } from "@/lib/bank-document";
import { fileKey, relativeName } from "@/lib/transfer-details";
import { formatFileSize } from "@/lib/file-size";

export type SharedFile = { id: string; name: string; directory?: string; size: number; uploaded?: boolean };

export function collectionPlan(entries: SharedFile[], selected: File[], capacity = 2e9) {
  const reserved = new Map(entries.map((entry) => [fileKey(entry), entry]));
  const used = entries.reduce((sum, entry) => sum + entry.size, 0);
  const added = selected.filter((item) => !reserved.has(fileKey(fileInput(item))));
  const projected = used + added.reduce((sum, item) => sum + item.size, 0);
  const blocked = new Map<File, string>();
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of selected) {
    const meta = fileInput(item);
    const key = fileKey(meta);
    const match = reserved.get(key);
    const invalid = selectionIssue([item], [], capacity);
    if (match?.uploaded) blocked.set(item, "Déjà déposé à cet emplacement.");
    else if (invalid) blocked.set(item, invalid);
    else if (isBankDocument({ fileName: meta.name, storagePath: meta.directory }))
      blocked.set(item, "Document bancaire exclu de la collecte.");
    else if (match && match.size !== item.size)
      blocked.set(item, "Pour reprendre le dépôt, sélectionnez le fichier d’origine de même taille.");
    else if (seen.has(key)) duplicates.add(key);
    else seen.add(key);
  }
  const issue =
    blocked.values().next().value ||
    selectionIssue(selected, [], capacity) ||
    (selected.length ? selectionIssue(added, entries, capacity - used) : "");
  return { issue, used, projected, count: entries.length + added.length, blocked, duplicates };
}

export function Collection({
  files,
  token,
  session,
  maxBytes = 2e9,
  onAccessLost,
}: {
  files: SharedFile[];
  token: string;
  session: string;
  maxBytes?: number;
  onAccessLost?: (expired: boolean) => void;
}) {
  const capacity = [2e9, 10e9, 25e9].includes(maxBytes) ? maxBytes : 2e9;
  const [entries, setEntries] = useState(files);
  const [selected, setSelected] = useState<File[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; total: number }>();
  const control = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      control.current?.abort();
    },
    [],
  );
  const { issue, used, projected, count, blocked, duplicates } = collectionPlan(entries, selected, capacity);
  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const list = event.target.files;
    if (busy || !list?.length) return;
    setNotice("");
    if (selected.length + list.length > 50) {
      setError("Cet ajout dépasserait 50 fichiers. Aucun fichier de cet ajout n’a été sélectionné.");
    } else {
      const incoming = Array.from(list);
      setSelected((items) => [...items, ...incoming]);
      setError("");
    }
    event.target.value = "";
  }

  async function post(data: object, controller: AbortController) {
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort("timeout"), 30000);
    try {
      const res = await fetch("/api/transfer/" + encodeURIComponent(token), {
        method: "POST",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, session }),
        signal,
      });
      if (res.status === 401 || res.status === 403) {
        onAccessLost?.(res.status === 401);
        throw Error("Accès interrompu.");
      }
      const result = await res.json();
      if (!res.ok || !result.ok) throw Error(result.error || "Demande indisponible.");
      return result;
    } finally {
      clearTimeout(timeout);
    }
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
    const total = selected.reduce((sum, item) => sum + item.size, 0);
    let completed = 0;
    let confirming = "";
    setProgress({ sent: 0, total });
    try {
      for (const [index, file] of selected.entries()) {
        signal.throwIfAborted();
        const meta = fileInput(file);
        setNotice("Fichier " + (index + 1) + " sur " + selected.length + " · " + relativeName(meta));
        const { fileId, grant } = await post({ action: "reserve", file: meta }, controller);
        const offset = completed;
        mark({ ...meta, id: fileId });
        await uploadFile(file, grant, signal, (sent) =>
          setProgress({ sent: offset + Math.min(file.size, sent), total }),
        );
        signal.throwIfAborted();
        confirming = relativeName(meta);
        setNotice("Confirmation en cours · " + confirming);
        await post({ action: "confirm", fileId }, controller);
        confirming = "";
        completed += file.size;
        setProgress({ sent: completed, total });
        mark({ ...meta, id: fileId, uploaded: true });
        setSelected((items) => items.filter((item) => item !== file));
      }
      setNotice(
        "Dépôt confirmé · " +
          selected.length +
          " fichier(s) · " +
          formatFileSize(completed) +
          ". Les fichiers seront analysés avant leur remise au gestionnaire.",
      );
    } catch {
      setNotice("");
      setError(
        confirming
          ? "Confirmation en attente pour " +
              confirming +
              ". Cliquez sur « Vérifier le dépôt » avant de renvoyer le fichier."
          : signal.reason === "timeout"
            ? "Le serveur ne répond pas. Votre sélection est conservée. Relancez le dépôt."
            : signal.aborted
              ? "Dépôt suspendu. Vérifiez le dépôt avant de le reprendre."
              : "Dépôt interrompu ou refusé. Vérifiez le dépôt avant de reprendre avec le même fichier. Les documents bancaires ne sont pas acceptés.",
      );
    } finally {
      setBusy(false);
      setProgress(undefined);
      control.current = null;
    }
  }
  async function verify(file: SharedFile) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("Vérification en cours · " + relativeName(file));
    const controller = new AbortController();
    control.current = controller;
    try {
      await post({ action: "confirm", fileId: file.id }, controller);
      mark({ ...file, uploaded: true });
      setSelected((items) => items.filter((item) => fileKey(fileInput(item)) !== fileKey(file)));
      setNotice("Dépôt confirmé.");
    } catch {
      setNotice("");
      setError(
        controller.signal.reason === "timeout"
          ? "Vérification sans réponse. Réessayez « Vérifier le dépôt » avant de renvoyer le fichier."
          : "Confirmation impossible. Reprenez le dépôt avec le fichier d’origine ou demandez un nouveau code.",
      );
    } finally {
      setBusy(false);
      control.current = null;
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <p>
        Déposez jusqu’à 50 fichiers et {capacity / 1e9} Go au total, avec 2 Go maximum par fichier. PDF, Word,
        JPEG, PNG et WebP. Les documents bancaires sont exclus.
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
          onChange={addFiles}
        />
      </label>
      <label className="block cursor-pointer font-medium text-primary underline focus-within:ring-2">
        Ajouter un dossier et ses sous-dossiers
        <input
          type="file"
          className="sr-only"
          multiple
          {...{ webkitdirectory: "" }}
          disabled={busy}
          onChange={addFiles}
        />
      </label>
      <p className="text-muted-foreground">
        Les sélections s’ajoutent à la liste. Vérifiez les noms des dossiers et les pièces avant de déposer.
      </p>
      {!!selected.length && (
        <p>
          {selected.length} fichier(s) · {formatFileSize(selected.reduce((n, f) => n + f.size, 0))}
        </p>
      )}
      {!busy && selected.length > 0 && (
        <ul className="max-h-72 divide-y overflow-auto">
          {selected.map((item, index) => (
            <li key={index} className="flex items-center justify-between gap-2 py-1">
              <span className="break-all">
                {relativeName(fileInput(item))} · {formatFileSize(item.size)}
                {blocked.has(item) ? (
                  <span className="block text-destructive">Bloqué · {blocked.get(item)}</span>
                ) : duplicates.has(fileKey(fileInput(item))) ? (
                  <span className="block text-destructive">
                    Même chemin. Choisissez la version à conserver. Modifié le{" "}
                    {new Date(item.lastModified).toLocaleString("fr-FR")}
                  </span>
                ) : null}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={"Retirer " + relativeName(fileInput(item))}
                onClick={() => {
                  setSelected((items) => items.filter((_, i) => i !== index));
                  setNotice("");
                  setError("");
                }}
              >
                Retirer
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!busy && selected.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setSelected([]);
            setNotice("");
            setError("");
          }}
        >
          Vider la sélection
        </Button>
      )}
      {!busy && blocked.size > 0 && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setSelected((items) => items.filter((item) => !blocked.has(item)));
            setError("");
            setNotice("Sélection mise à jour. Aucun fichier envoyé.");
          }}
        >
          Retirer les fichiers bloqués ({blocked.size})
        </Button>
      )}
      {busy ? (
        <>
          {progress && (
            <div>
              <progress
                className="w-full"
                value={progress.sent}
                max={progress.total}
                aria-label="Progression du dépôt"
              />
              <p className="tabular-nums">
                {formatFileSize(progress.sent)} sur {formatFileSize(progress.total)}
              </p>
            </div>
          )}
          <Button variant="outline" onClick={() => control.current?.abort()}>
            Suspendre
          </Button>
        </>
      ) : (
        <Button disabled={!selected.length || !!issue} onClick={start}>
          Déposer les fichiers
        </Button>
      )}
      {notice && (
        <p className="break-all" role="status">
          {notice}
        </p>
      )}
      {(issue || error) && (
        <div role="alert" className="break-all text-destructive">
          {error && <p>{error}</p>}
          {issue && <p>{blocked.size ? "Vérifiez les fichiers bloqués avant le dépôt." : issue}</p>}
        </div>
      )}
    </div>
  );
}
