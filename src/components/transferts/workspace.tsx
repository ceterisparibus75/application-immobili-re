"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { RefreshCw, Send } from "lucide-react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { formatFileSize } from "@/lib/file-size";
import {
  downloadCollectedFile,
  importCollectedFile,
  createTransfer,
  confirmTransferUpload,
  getTransfers,
  getTransferUpload,
  sendTransfer,
  revokeTransfer,
  type getTransferSources,
} from "@/actions/transfers";
import { relativeName, proposedCategory, gedCategories, gedLimit } from "@/lib/transfer-details";
import { TransferUsage } from "./usage";
import { Compose } from "./compose";
import { accept, uploadFile, matchResumeFiles, fileInput } from "./upload";

type Data = Awaited<ReturnType<typeof getTransfers>>;
type Row = Data["rows"][number];
type Upload = { id: string; file: File };
type Props = {
  societyId: string;
  initial: Data;
  sources: Awaited<ReturnType<typeof getTransferSources>> | null;
  room?: string;
  initialIds: string[];
};
const date = (v: Date) =>
  new Date(v).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" });
function label(row: Row, expired: boolean) {
  if (row.status === "REVOKED") return "Révoqué";
  if (expired) return "Expiré";
  if (row.files.some((f) => f.status === "REJECTED")) return "Fichier refusé";
  if (row.collection)
    return !row.recipients[0]?.sentAt
      ? "Demande à envoyer"
      : !row.files.length
        ? "En attente de dépôt"
        : row.files.every((f) => f.status === "CLEAN")
          ? "Documents reçus"
          : "Collecte en cours";
  if (row.files.some((f) => f.status !== "CLEAN")) return "En attente";
  if (row.status === "DRAFT") return "Prêt à envoyer";
  if (row.recipients.some((r) => !r.revokedAt && !r.sentAt)) return "Envoi incomplet";
  return "Envoyé";
}

function fold(text: string) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function canSend(row: Row) {
  return row.collection || (row.files.length > 0 && row.files.every((f) => f.status === "CLEAN"));
}

function ResumePicker({ folder = false, choose }: { folder?: boolean; choose: (files: FileList | null) => Promise<void> }) {
  return (
    <label className="cursor-pointer text-xs text-primary underline focus-within:ring-2">
      {folder ? "Reprendre un dossier" : "Reprendre plusieurs fichiers"}
      <input
        type="file"
        multiple
        {...(folder ? { webkitdirectory: "" } : { accept })}
        className="sr-only"
        onChange={(e) => {
          void choose(e.target.files);
          e.target.value = "";
        }}
      />
    </label>
  );
}

function pendingUploads(row: Row) {
  if (row.collection || row.status !== "DRAFT") return [];
  return row.files.filter((f) => !f.documentId && f.status === "PENDING" && !f.uploaded);
}

function matches(row: Row, scope: string, query: string, now: number, enabled: boolean) {
  const end = +new Date(row.expiresAt);
  const active = row.status !== "REVOKED" && end > now;
  if (scope === "history" && active) return false;
  if (scope !== "all" && scope !== "history" && !active) return false;
  if (scope === "soon" && end - now > 48 * 3600000) return false;
  if (scope === "collect" && !row.collection) return false;
  if (scope === "send" && row.collection) return false;
  if (scope === "resume" && !pendingUploads(row).length) return false;
  if (scope === "rejected" && !row.files.some((f) => f.status === "REJECTED")) return false;
  if (
    scope === "ready" &&
    (!row.recipients.some((r) => !r.sentAt && !r.revokedAt) || !enabled || !canSend(row))
  )
    return false;
  return (
    !query ||
    fold(row.title).includes(query) ||
    row.recipients.some((r) => fold(r.email).includes(query)) ||
    row.files.some((f) => fold(relativeName(f)).includes(query))
  );
}

export function Transfers({ societyId, initial, sources, room, initialIds }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  const [tags, setTags] = useState<Record<string, string>>({});
  const [data, setData] = useState(initial);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all");
  function resetSearch() {
    setQuery("");
    setScope("all");
  }
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [key, setKey] = useState(0);
  const [progress, setProgress] = useState<{ id: string; name: string; sent: number; total: number }>();

  const [paused, setPaused] = useState<{ id: string; queue: Upload[] }>();
  const [now, setNow] = useState(() => new Date().getTime());
  const needle = fold(query.trim());
  const visible = data.rows.filter((row) => matches(row, scope, needle, now, data.enabled));
  const tracking = useRef<HTMLElement>(null);
  const controller = useRef<AbortController | null>(null);
  const confirm = useConfirm();
  const pending = data.rows.some(
    (r) =>
      r.status === "DRAFT" &&
      +new Date(r.expiresAt) > now &&
      (r.files.some((f) => f.status === "PENDING") || (r.collection && !!r.recipients[0]?.sentAt)),
  );
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const upcoming = data.rows.reduce((next, row) => {
      if (row.status === "REVOKED") return next;
      const end = +new Date(row.expiresAt);
      const soon = end - 48 * 3600000;
      return Math.min(next, soon > now ? soon : end > now ? end : Infinity);
    }, Infinity);
    const clock = Number.isFinite(upcoming)
      ? setTimeout(tick, Math.min(2147483647, Math.max(1, upcoming - Date.now())))
      : undefined;
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(clock);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [data.rows, now]);
  useEffect(() => {
    if (busy || !pending) return;
    let stopped = false;
    let refreshing = false;
    const interval = setInterval(async () => {
      if (document.hidden || refreshing) return;
      refreshing = true;
      try {
        const fresh = await getTransfers(societyId);
        if (!stopped) {
          setData(fresh);
          setError((previous) => (previous === "Actualisation automatique indisponible." ? "" : previous));
          setNow(new Date().getTime());
        }
      } catch {
        if (!stopped) setError("Actualisation automatique indisponible.");
      } finally {
        refreshing = false;
      }
    }, 25000);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [societyId, pending, busy]);
  async function refresh() {
    try {
      const fresh = await getTransfers(societyId);
      setData(fresh);
      setPaused((old) => {
        if (!old) return old;
        const row = fresh.rows.find((r) => r.id === old.id);
        if (!fresh.enabled || !row || +new Date(row.expiresAt) <= new Date().getTime()) return undefined;
        const pending = new Set(pendingUploads(row).map((file) => file.id));
        const queue = old.queue.filter((f) => pending.has(f.id));
        return queue.length ? { id: old.id, queue } : undefined;
      });
      setNow(new Date().getTime());
    } catch {
      setError("Actualisation impossible. Vérifiez le suivi avant de recommencer.");
    }
  }
  async function run(task: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch {
      setError(failure);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  async function upload(id: string, queue: Upload[]) {
    const abort = new AbortController();
    controller.current = abort;
    setPaused(undefined);
    let index = 0;
    let unconfirmed = false;
    try {
      for (const entry of queue) {
        abort.signal.throwIfAborted();
        const { file } = entry;
        const update = (sent: number) =>
          setProgress({ id: entry.id, name: relativeName(fileInput(file)), sent, total: file.size });
        update(0);
        const grant = await getTransferUpload(societyId, id, entry.id);
        await uploadFile(file, grant, abort.signal, update);
        try {
          await confirmTransferUpload(societyId, id, entry.id);
          setData((old) => ({
            ...old,
            rows: old.rows.map((row) =>
              row.id !== id
                ? row
                : {
                    ...row,
                    files: row.files.map((file) =>
                      file.id === entry.id ? { ...file, uploaded: true } : file,
                    ),
                  },
            ),
          }));
        } catch {
          unconfirmed = true;
        }
        index++;
      }
      if (unconfirmed) {
        setNotice("");
        setError("Un dépôt reste à confirmer. Utilisez Vérifier le dépôt avant de le reprendre.");
      } else setNotice("Dépôt terminé. Après analyse, confirmez l’envoi dans le suivi.");
    } catch {
      setNotice("");
      setPaused({ id, queue: queue.slice(index) });
      if (abort.signal.aborted) setNotice("Dépôt suspendu. Vous pouvez reprendre avec le même fichier.");
      else setError("Dépôt interrompu. Vérifiez le suivi et reprenez les fichiers manquants.");
    } finally {
      controller.current = null;
      setProgress(undefined);
    }
  }
  function prepare(draft: Parameters<typeof createTransfer>[1], files: File[]) {
    tracking.current?.scrollIntoView?.({ block: "start" });
    void run(async () => {
      const result = await createTransfer(societyId, draft);
      resetSearch();
      setKey((k) => k + 1);
      setNotice(
        draft.collection
          ? "Demande prête. Confirmez son envoi dans le suivi."
          : "Brouillon créé. Les fichiers doivent être vérifiés avant l’envoi.",
      );
      if (files.length) {
        await refresh();
        await upload(
          result.id,
          files.map((file, i) => ({ file, id: result.uploadIds[i] })),
        );
      }
    }, "Préparation impossible. Vérifiez les fichiers, les droits et les destinataires dans la société active.");
  }
  async function resumeSelection(row: Row, files: FileList | null) {
    if (!files?.length || busy || paused) return;
    if (files.length > 50) {
      setError("Choisissez le dossier d’origine ou une sélection de 50 fichiers au maximum.");
      return;
    }
    const expected = pendingUploads(row);
    const queue = matchResumeFiles(expected, files);
    if (!queue.length) {
      setError("Aucune correspondance unique. Vérifiez le dossier d’origine, les noms, les tailles et les formats.");
      return;
    }
    const ok = await confirm({
      title: "Reprendre les dépôts de " + row.title + " ?",
      description: (
        <span className="block max-h-64 overflow-auto break-all">
          {queue.map(({ id, file }) => <span key={id} className="block">{relativeName(fileInput(file))} · {formatFileSize(file.size)}</span>)}
          {files.length - queue.length} fichier(s) ignoré(s). {expected.length - queue.length} dépôt(s) sans correspondance.
          Vérifiez les originaux. Les chemins, tailles et formats correspondent, le contenu n’a pas été comparé.
        </span>
      ),
      confirmLabel: "Reprendre ces fichiers",
      destructive: false,
    });
    if (!ok) return;
    await run(async () => {
      const fresh = await getTransfers(societyId);
      const current = fresh.rows.find((r) => r.id === row.id);
      if (!fresh.enabled || !current || +new Date(current.expiresAt) <= new Date().getTime()) throw Error();
      const remaining = pendingUploads(current);
      const filtered = queue.filter(({ id, file }) => remaining.some((f) =>
        f.id === id && relativeName(f) === relativeName(fileInput(file)) && f.size === file.size && f.mime === file.type,
      ));
      if (!filtered.length) return setNotice("Aucun fichier sélectionné ne reste à déposer. Consultez le suivi.");
      await upload(row.id, filtered);
    }, "Reprise impossible. Vérifiez le brouillon et les accès.");
  }
  function verifyAll(row: Row) {
    const files = pendingUploads(row);
    void run(async () => {
      const confirmed = new Set<string>();
      for (const file of files) {
        setNotice("Vérification du dépôt · " + relativeName(file));
        try {
          await confirmTransferUpload(societyId, row.id, file.id);
          confirmed.add(file.id);
        } catch {
          // Un fichier peut être absent ou incomplet alors que les autres sont déposés.
        }
      }
      setPaused((old) => {
        if (old?.id !== row.id) return old;
        const queue = old.queue.filter((f) => !confirmed.has(f.id));
        return queue.length ? { id: row.id, queue } : undefined;
      });
      setNotice(confirmed.size + " / " + files.length + " dépôt(s) confirmé(s) sans renvoi.");
      if (confirmed.size < files.length)
        setError("Vérifiez les fichiers encore à confirmer dans le suivi avant de reprendre.");
    }, "Vérification interrompue. Actualisez le suivi.");
  }
  function verifyDeposit(row: Row, id: string) {
    void run(async () => {
      await confirmTransferUpload(societyId, row.id, id);
      if (paused?.id === row.id) {
        const queue = paused.queue.filter((item) => item.id !== id);
        setPaused(queue.length ? { id: row.id, queue } : undefined);
      }
      setNotice("Dépôt confirmé. Analyse antivirus en attente.");
    }, "Dépôt non confirmé. Reprenez avec le fichier d’origine ou réessayez plus tard.");
  }
  function resume(row: Row, source: Row["files"][number], file?: File) {
    if (!file) return;
    if (file.name.trim() !== source.name || file.size !== source.size || file.type !== source.mime) {
      setError("Pour reprendre, choisissez le même fichier (nom, taille et format identiques).");
      return;
    }
    void run(() => upload(row.id, [{ id: source.id, file }]), "Reprise impossible.");
  }
  async function importAndCheck(row: Row, fileId: string, category: string) {
    try {
      await importCollectedFile(societyId, row.id, fileId, category);
      return "confirmed";
    } catch {
      // Ne pas répéter une copie si seule la réponse de l’action a été perdue.
      const fresh = await getTransfers(societyId);
      setData(fresh);
      const current = fresh.rows.find((r) => r.id === row.id);
      if (
        !fresh.enabled || !current?.collection || current.status !== "DRAFT" ||
        +new Date(current.expiresAt) <= new Date().getTime() ||
        !current.recipients.some((r) => r.sentAt && !r.revokedAt) ||
        !current.files.some((f) => f.id === fileId && f.imported && f.status === "CLEAN")
      ) throw Error();
      return "reconciled";
    }
  }
  async function batchImport(row: Row, files: Row["files"]) {
    const items = files.map((file) => ({ file, category: tags[file.id] ?? proposedCategory(file.name) }));
    if (
      !items.length ||
      busy ||
      !(await confirm({
        title: "Importer dans la GED ?",
        description: (
          <span className="block max-h-64 overflow-auto break-all">
            {items.map(({ file, category }) => (
              <span key={file.id} className="block">
                {relativeName(file)} · {gedCategories[category as keyof typeof gedCategories]}
              </span>
            ))}
            Chaque copie conservera les rattachements de la collecte. Les copies terminées resteront dans la
            GED en cas d’interruption.
          </span>
        ),
        confirmLabel: "Importer la sélection",
        destructive: false,
      }))
    )
      return;
    await run(async () => {
      let done = 0;
      let reconciled = 0;
      for (const { file, category } of items) {
        setNotice("Import GED · " + done + " / " + items.length + " · " + relativeName(file));
        try {
          if ((await importAndCheck(row, file.id, category)) === "reconciled") reconciled++;
        } catch {
          setNotice(done + " copie(s) confirmée(s).");
          setError(
            "Arrêt sur " + relativeName(file) + ". Vérifiez la GED et la collecte avant de reprendre.",
          );
          return;
        }
        setPicked((old) => old.filter((id) => id !== file.id));
        done++;
      }
      setNotice(done + " copie(s) importée(s) dans la GED." + (reconciled
        ? " Dont " + reconciled + " retrouvée(s) après actualisation. Vérifiez leur classement."
        : ""));
    }, "Import interrompu. Vérifiez la GED avant de reprendre.");
  }
  async function act(row: Row, mode: "send" | "revoke", person?: Row["recipients"][number]) {
    const revoke = mode === "revoke";
    const audience =
      person?.email ??
      row.recipients
        .filter((r) => !r.revokedAt && (revoke || !r.sentAt))
        .map((r) => r.email)
        .join(", ");
    const ok = await confirm({
      title: revoke
        ? "Révoquer l’accès ?"
        : person?.sentAt
          ? "Remplacer le lien précédent ?"
          : row.collection
            ? "Envoyer la demande de fichiers ?"
            : "Envoyer les liens personnels ?",
      description: (
        <span className="block break-words">
          {row.title} · {row.files.length} fichier(s)
          <br />
          {audience}
          <br />
          {revoke
            ? "Les copies déjà téléchargées resteront chez les destinataires."
            : person?.sentAt
              ? "Le lien et le code précédents ne fonctionneront plus."
              : row.collection
                ? "Cette personne pourra déposer des fichiers pendant la durée restante de la demande."
                : "Vérifiez les fichiers et les adresses. Chaque destinataire recevra son propre lien."}
        </span>
      ),
      confirmLabel: revoke ? "Révoquer" : "Envoyer",
      destructive: revoke,
    });
    if (!ok) return;
    void run(
      async () => {
        if (revoke) {
          await revokeTransfer(societyId, row.id, person?.id);
          if (paused?.id === row.id && !person) setPaused(undefined);
        } else await sendTransfer(societyId, row.id, person?.id);
        setNotice(revoke ? "Accès révoqué." : "Envoi effectué.");
      },
      revoke
        ? "Révocation non confirmée. Vérifiez le suivi."
        : "Envoi non confirmé. Vérifiez les droits et relancez uniquement les destinataires en attente.",
    );
  }
  return (
    <div className="space-y-4">
      {!data.enabled ? (
        <p className="rounded-xl border bg-muted p-4 text-sm">
          Les transferts ne sont pas activés pour cette société. Les accès existants restent révocables.
        </p>
      ) : (
        !sources && (
          <p role="alert">
            Sources indisponibles.{" "}
            <Link className="underline" href="/transferts">
              Retour aux transferts
            </Link>
          </p>
        )
      )}
      {data.enabled && <TransferUsage rows={data.rows} now={now} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        {sources && data.enabled && (
          <Compose
            key={key}
            societyId={societyId}
            sources={sources}
            maxDays={data.maxDays}
            maxBytes={data.maxBytes}
            busy={busy || !!paused}
            initialIds={key ? [] : initialIds}
            room={room}
            prepare={prepare}
          />
        )}
        <section ref={tracking} aria-label="Suivi des transferts" className="min-w-0 scroll-mt-24 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Suivi des transferts</h2>
            <Button
              disabled={busy}
              size="sm"
              variant="outline"
              onClick={() => run(async () => {}, "Actualisation impossible.")}
            >
              <RefreshCw />
              Actualiser
            </Button>
          </div>
          {notice && (
            <p role="status" className="rounded-lg bg-info-soft p-3 text-sm text-info">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          {progress && (
            <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
              <p className="break-words">
                {progress.name} · {formatFileSize(progress.sent)} sur {formatFileSize(progress.total)}
              </p>
              <progress
                className="w-full accent-primary"
                aria-label="Dépôt"
                max={progress.total}
                value={progress.sent}
              />
              <Button size="sm" variant="outline" onClick={() => controller.current?.abort()}>
                Mettre en pause
              </Button>
            </div>
          )}
          {paused && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
              <p className="basis-full">{paused.queue.length} fichier(s) en attente</p>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => run(() => upload(paused.id, paused.queue), "Reprise impossible.")}
              >
                Reprendre le dépôt
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setPaused(undefined)}>
                Reprendre plus tard
              </Button>
            </div>
          )}
          {(data.rows.length > 0 || scope !== "all" || query) && (
            <div className="space-y-2 rounded-xl border bg-card p-3 text-sm">
              <Input
                type="search"
                aria-label="Rechercher un transfert"
                placeholder="Titre, adresse, dossier ou fichier"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <select
                  className="max-w-full rounded-md border bg-background p-2"
                  aria-label="Filtrer les transferts"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                >
                  <option value="all">Tous les transferts</option>
                  <option value="send">Envois actifs</option>
                  <option value="collect">Collectes actives</option>
                  <option value="ready">Envois à confirmer</option>
                  <option value="soon">Échéance sous 48 h</option>
                  <option value="resume">Dépôts à reprendre ou à confirmer</option>
                  <option value="rejected">Fichiers refusés</option>
                  <option value="history">Expirés ou révoqués</option>
                </select>
                <span aria-live="polite">
                  {visible.length} / {data.rows.length} affichés
                </span>
                {(scope !== "all" || query) && (
                  <Button type="button" size="sm" variant="ghost" onClick={resetSearch}>
                    Effacer les filtres
                  </Button>
                )}
              </div>
              {scope === "history" && (
                <p>Les 100 derniers transferts expirés ou révoqués encore conservés.</p>
              )}
            </div>
          )}
          {!!data.rows.length && !visible.length && <p>Aucun transfert ne correspond à ces filtres.</p>}
          {!data.rows.length && (
            <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
              Vos brouillons et vos envois apparaîtront ici.
            </p>
          )}
          {visible.map((row) => {
            const expired = +new Date(row.expiresAt) <= now;
            const active = row.status !== "REVOKED" && !expired;
            const missing = active && data.enabled ? pendingUploads(row) : [];
            const eligible =
              active && data.enabled && row.collection
                ? row.files.filter((f) => !f.imported && f.status === "CLEAN" && f.size <= gedLimit)
                : [];
            const batch = eligible.filter((f) => picked.includes(f.id));
            const sendable = data.enabled && active && canSend(row);
            const unsent = row.recipients.filter((r) => !r.revokedAt && !r.sentAt);
            return (
              <article key={row.id} className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="break-words font-semibold">
                      {row.collection ? "Collecte · " : ""}
                      {row.title}
                    </h3>
                    <p className="text-xs text-muted-foreground">Échéance le {date(row.expiresAt)} · Paris</p>
                  </div>
                  <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium">
                    {label(row, expired)}
                  </span>
                </div>
                <details open={active && row.status === "DRAFT" ? true : undefined}>
                  <summary className="cursor-pointer text-xs font-medium">
                    {row.files.length} fichier(s) ·{" "}
                    {formatFileSize(row.files.reduce((n, f) => n + f.size, 0))}
                  </summary>
                  {!!missing.length && !busy && (
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      {missing.length > 1 && (
                        <Button type="button" size="sm" variant="outline" onClick={() => verifyAll(row)}>
                          Vérifier les dépôts sans renvoi ({missing.length})
                        </Button>
                      )}
                      {!paused && missing.some((f) => f.directory) && (
                        <ResumePicker folder choose={(files) => resumeSelection(row, files)} />
                      )}
                      {!paused && missing.filter((f) => !f.directory).length > 1 && (
                        <ResumePicker choose={(files) => resumeSelection(row, files)} />
                      )}
                    </div>
                  )}
                  {eligible.length > 1 && (
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <label className="flex gap-2">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={eligible.length === batch.length}
                          onChange={(e) => {
                            const ids = eligible.map((f) => f.id);
                            setPicked(
                              e.target.checked
                                ? [...new Set([...picked, ...ids])]
                                : picked.filter((id) => !ids.includes(id)),
                            );
                          }}
                        />
                        Tout sélectionner pour la GED ({eligible.length})
                      </label>
                      <Button
                        size="sm"
                        disabled={busy || !batch.length}
                        onClick={() => batchImport(row, batch)}
                      >
                        Importer la sélection ({batch.length})
                      </Button>
                    </div>
                  )}
                  <ul className="mt-1 divide-y">
                    {row.files.map((file) => (
                      <li key={file.id} className="flex flex-wrap items-center gap-2 py-2">
                        {eligible.length > 1 && eligible.includes(file) && (
                          <input
                            type="checkbox"
                            disabled={busy}
                            aria-label={"Sélection GED " + relativeName(file)}
                            checked={picked.includes(file.id)}
                            onChange={(e) =>
                              setPicked(
                                e.target.checked
                                  ? [...picked, file.id]
                                  : picked.filter((id) => id !== file.id),
                              )
                            }
                          />
                        )}
                        <span className="min-w-0 flex-1 break-words">{relativeName(file)}</span>
                        <span className="text-xs text-muted-foreground">
                          {file.status === "CLEAN"
                            ? "Vérifié"
                            : file.status === "REJECTED"
                              ? "Refusé"
                              : file.uploaded
                                ? "Analyse antivirus en attente"
                                : progress?.id === file.id
                                  ? "Dépôt en cours"
                                  : "Dépôt à confirmer"}
                        </span>
                        {active && data.enabled && row.collection && file.status === "CLEAN" && (
                          <div className="flex basis-full flex-wrap items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                run(async () => {
                                  const link = document.createElement("a");
                                  link.href = await downloadCollectedFile(societyId, row.id, file.id);
                                  link.referrerPolicy = "no-referrer";
                                  link.click();
                                }, "Le téléchargement est indisponible.")
                              }
                            >
                              Télécharger
                            </Button>
                            {file.imported ? (
                              <span>Importé dans la GED</span>
                            ) : file.size > gedLimit ? (
                              <span className="text-xs">Import GED limité à 50 Mio</span>
                            ) : (
                              <>
                                <label className="text-xs">
                                  Classement proposé
                                  <select
                                    className="ml-1 rounded border bg-card p-1"
                                    disabled={busy}
                                    value={tags[file.id] ?? proposedCategory(file.name)}
                                    onChange={(e) => setTags({ ...tags, [file.id]: e.target.value })}
                                  >
                                    {Object.entries(gedCategories).map(([v, n]) => (
                                      <option key={v} value={v}>
                                        {n}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <Button
                                  size="sm"
                                  disabled={busy}
                                  onClick={() =>
                                    run(async () => {
                                      const result = await importAndCheck(
                                        row,
                                        file.id,
                                        tags[file.id] ?? proposedCategory(file.name),
                                      );
                                      setPicked((old) => old.filter((id) => id !== file.id));
                                      setNotice(result === "reconciled"
                                        ? "Copie retrouvée après actualisation. Vérifiez son classement dans la GED."
                                        : "Copie importée dans la GED de la société.");
                                    }, "Import non confirmé. Vérifiez le classement, le statut de la collecte et la GED.")
                                  }
                                >
                                  Importer dans la GED
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                        {active &&
                          !row.collection &&
                          data.enabled &&
                          row.status === "DRAFT" &&
                          !file.documentId &&
                          file.status === "PENDING" &&
                          !file.uploaded &&
                          !busy && (
                            <>
                              <Button
                                variant="outline"
                                type="button"
                                size="sm"
                                onClick={() => verifyDeposit(row, file.id)}
                              >
                                Vérifier le dépôt
                              </Button>
                              {!paused && (
                                <label className="cursor-pointer text-xs text-primary underline focus-within:ring-2">
                                  Reprendre
                                  <input
                                    type="file"
                                    accept={accept}
                                    aria-label={"Reprendre " + file.name}
                                    className="sr-only"
                                    onChange={(e) => {
                                      resume(row, file, e.target.files?.[0]);
                                      e.target.value = "";
                                    }}
                                  />
                                </label>
                              )}
                            </>
                          )}
                      </li>
                    ))}
                  </ul>
                </details>
                <ul className="divide-y border-t">
                  {row.recipients.map((r) => (
                    <li className="flex flex-wrap items-center gap-2 py-2" key={r.id}>
                      <div className="min-w-0 flex-1 basis-40">
                        <p className="break-words">{r.email}</p>
                        <p className="text-xs text-muted-foreground">
                          {r.revokedAt
                            ? "Révoqué le " + date(r.revokedAt)
                            : r.sentAt
                              ? "Envoyé le " + date(r.sentAt)
                              : "Non envoyé"}{" "}
                          {row.collection ? "" : "· " + r.downloads + " accès au téléchargement"}
                          {r.lastDownloadAt ? " · dernier le " + date(r.lastDownloadAt) : ""}
                        </p>
                      </div>
                      {active && !r.revokedAt && (
                        <>
                          {sendable && (row.status === "READY" || (row.collection && r.sentAt)) && (
                            <Button
                              disabled={busy}
                              variant="outline"
                              size="sm"
                              onClick={() => act(row, "send", r)}
                            >
                              {r.sentAt ? "Relancer" : "Réessayer"}
                            </Button>
                          )}
                          <Button
                            disabled={busy}
                            variant="ghost"
                            className="text-destructive"
                            size="sm"
                            onClick={() => act(row, "revoke", r)}
                          >
                            Révoquer
                          </Button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                {active && (
                  <div className="flex flex-wrap gap-2">
                    {sendable && unsent.length > 0 && (
                      <Button disabled={busy} size="sm" onClick={() => act(row, "send")}>
                        <Send />
                        {row.collection
                          ? "Envoyer la demande"
                          : row.status === "DRAFT"
                            ? "Envoyer les liens"
                            : "Relancer les envois manquants"}
                      </Button>
                    )}
                    <Button disabled={busy} size="sm" variant="outline" onClick={() => act(row, "revoke")}>
                      {row.collection
                        ? "Fermer la collecte"
                        : row.status === "DRAFT"
                          ? "Annuler le brouillon"
                          : "Tout révoquer"}
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      </div>
    </div>
  );
}
