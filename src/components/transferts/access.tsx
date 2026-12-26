"use client";
import { Collection, type SharedFile } from "./collection";
import { downloadUrl, saveFolder, type FolderProgress } from "./save-folder";
import { relativeName, palette } from "@/lib/transfer-details";
import Image from "next/image";
import { useEffect, useState, useRef } from "react";
import { Download, FileText, LockKeyhole, MailCheck } from "lucide-react";
import { formatFileSize } from "@/lib/file-size";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Access = {
  title: string;
  message?: string;
  session: string;
  endsAt: number;
  files: SharedFile[];
  collection?: boolean;
  maxBytes?: number;
  brand?: { name: string; color: keyof typeof palette; logo?: string; contact?: string };
};

async function sendRequest(
  token: string,
  action: "code" | "verify" | "download",
  code: string,
  signal: AbortSignal,
  fileId?: string,
  session?: string,
) {
  const started = Date.now();
  const response = await fetch("/api/transfer/" + encodeURIComponent(token), {
    method: "POST",
    signal,
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action,
      ...(action === "verify" && { code }),
      ...(fileId && { fileId, session }),
    }),
  });
  const result = response.status === 401 && action === "download" ? null : await response.json();
  return { response, result, started, received: Date.now() };
}

export function TransferAccess({ token }: { token: string }) {
  const [access, setAccess] = useState<Access>();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expiring, setExpiring] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const requestRef = useRef<AbortController | null>(null);
  const folder = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<FolderProgress>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(
    () => () => {
      requestRef.current?.abort();
      folder.current?.abort();
    },
    [],
  );
  async function save() {
    if (!access || busy || folder.current || access.collection) return;
    const controller = new AbortController();
    folder.current = controller;
    setBusy(true);
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      await saveFolder(
        access.files,
        async (fileId) => {
          const timer = setTimeout(() => controller.abort("timeout"), 30000);
          try {
            const res = await fetch("/api/transfer/" + encodeURIComponent(token), {
              method: "POST",
              signal: controller.signal,
              cache: "no-store",
              referrerPolicy: "no-referrer",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "download", fileId, session: access.session }),
            });
            controller.signal.throwIfAborted();
            if (res.status === 401 || res.status === 403) {
              reset();
              setError(
                res.status === 401
                  ? "Votre session a expiré. Demandez un nouveau code."
                  : "Ce transfert n’est plus disponible.",
              );
              throw Error();
            }
            if (!res.ok) throw Error();
            const result = await res.json();
            if (!result.ok || !result.url) throw Error();
            return result.url;
          } finally {
            clearTimeout(timer);
          }
        },
        controller.signal,
        progress,
        (step) => {
          if (folder.current === controller) setProgress(step);
        },
      );
      if (folder.current === controller) {
        setProgress(undefined);
        setSaved(true);
      }
    } catch (error) {
      if (folder.current !== controller) return;
      if (controller.signal.reason === "timeout")
        setError("Délai dépassé. Vérifiez votre connexion puis reprenez l’enregistrement.");
      else if (!controller.signal.aborted && !(error instanceof DOMException && error.name === "AbortError"))
        setError(
          "Enregistrement interrompu. Vérifiez la connexion et le dossier de destination avant de réessayer.",
        );
    } finally {
      if (folder.current === controller) {
        folder.current = null;
        setSaving(false);
        setBusy(false);
      }
    }
  }
  function reset() {
    requestRef.current?.abort();
    setExpiring(false);
    setResendAt(0);
    setSeconds(0);
    folder.current?.abort();
    folder.current = null;
    setProgress(undefined);
    setSaving(false);
    setBusy(false);
    setSaved(false);
    setAccess(undefined);
    setCode("");
    setSent(false);
    setError("");
  }
  useEffect(() => {
    if (!sent || access || !resendAt) return;
    const interval = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) clearInterval(interval);
    }, 1000);
    return () => clearInterval(interval);
  }, [access, sent, resendAt]);
  useEffect(() => {
    if (!access) return;
    const { endsAt } = access;
    function check() {
      const left = endsAt - Date.now();
      if (left <= 0) {
        reset();
        setError("Votre session a expiré. Demandez un nouveau code si le lien est encore valide.");
      } else setExpiring(left <= 120000);
    }
    const remaining = access.endsAt - Date.now();
    const warning = setTimeout(check, Math.max(0, remaining - 120000));
    const timeout = setTimeout(check, Math.max(0, remaining));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(warning);
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", check);
    };
  }, [access]);
  async function request(action: "code" | "verify" | "download", fileId?: string) {
    if (busy || requestRef.current || (action === "code" && seconds > 0)) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const timeout = setTimeout(() => controller.abort("timeout"), 30000);
    setBusy(true);
    setError("");
    try {
      const { response, result, started, received } = await sendRequest(
        token,
        action,
        code,
        controller.signal,
        fileId,
        access?.session,
      );
      if (controller.signal.aborted) return;
      if (response.status === 401 && action === "download") {
        reset();
        setError("Votre session a expiré. Demandez un nouveau code.");
        return;
      }

      if (!response.ok || !result.ok) {
        if (action === "download" && response.status === 403) reset();
        setError(result.error || "Ce lien n’est plus disponible.");
        return;
      }
      if (action === "code") {
        setSent(true);
        setResendAt(received + 30000);
        setSeconds(30);
        setCode("");
      } else if (action === "verify" && result.session && Array.isArray(result.files)) {
        const duration = Number.isFinite(result.validForMs) ? Math.min(1800000, result.validForMs) : 1800000;
        const endsAt = started + duration;
        if (endsAt <= received) {
          reset();
          setError("Ce transfert est arrivé à échéance.");
          return;
        }
        setAccess({ ...result, endsAt });
        setCode("");
      } else if (action === "download" && result.url) {
        const a = document.createElement("a");
        a.href = downloadUrl(result.url);
        a.rel = "noreferrer";
        a.referrerPolicy = "no-referrer";
        document.body.append(a);
        a.click();
        a.remove();
      } else throw new Error();
    } catch {
      if (controller.signal.reason === "timeout") {
        setError("Délai dépassé. Vérifiez votre messagerie ou votre connexion avant de réessayer.");
      } else if (!controller.signal.aborted)
        setError("La demande n’a pas abouti. Vérifiez votre connexion et réessayez.");
    } finally {
      clearTimeout(timeout);
      requestRef.current = null;
      setBusy(false);
    }
  }
  return (
    <main className="min-h-dvh bg-muted/40 px-4 py-10 sm:py-20">
      <div className="mx-auto max-w-xl">
        <div className="mb-5 flex items-center gap-2 font-semibold text-[var(--color-brand-deep)]">
          <LockKeyhole className="size-5" />
          MyGestia <span className="text-sm font-normal text-muted-foreground">· Transfert privé</span>
        </div>
        <section className="space-y-5 rounded-2xl border bg-card p-5 shadow-sm sm:p-8" aria-busy={busy}>
          {access ? (
            <>
              {access.brand && (
                <div
                  style={{ borderColor: palette[access.brand.color].color }}
                  className="flex flex-wrap items-center gap-3 border-l-4 pl-3"
                >
                  {access.brand.logo && (
                    <Image
                      src={access.brand.logo}
                      alt=""
                      width={64}
                      height={48}
                      unoptimized
                      className="max-h-12 object-contain"
                    />
                  )}
                  <div className="min-w-0 break-words">
                    <p className="font-semibold">{access.brand.name}</p>
                    {access.brand.contact && (
                      <a className="text-sm underline" href={"mailto:" + access.brand.contact}>
                        {access.brand.contact}
                      </a>
                    )}
                  </div>
                </div>
              )}
              <h1 className="break-words text-2xl font-semibold">{access.title}</h1>
              <p className="text-sm text-muted-foreground">
                Fin de session au plus tard à {new Date(access.endsAt).toLocaleTimeString("fr-FR")}, heure
                locale.
              </p>
              {expiring && (
                <p role="status" className="text-sm text-warning">
                  La session se termine dans moins de deux minutes.
                </p>
              )}
              {access.message && <p className="whitespace-pre-wrap break-words text-sm">{access.message}</p>}
              {access.collection ? (
                <Collection
                  token={token}
                  session={access.session}
                  maxBytes={access.maxBytes}
                  files={access.files}
                  onAccessLost={(expired) => {
                    reset();
                    setError(
                      expired
                        ? "Votre session a expiré. Demandez un nouveau code si le lien est encore valide."
                        : "Cette collecte n’est plus disponible. Contactez le gestionnaire.",
                    );
                  }}
                />
              ) : (
                <>
                  {access.files.some((f) => f.directory) && "showDirectoryPicker" in window && (
                    <div className="space-y-2 text-sm">
                      {progress && (
                        <div role="status" className="break-all">
                          <p>
                            {progress.completed} sur {access.files.length} fichiers enregistrés
                          </p>
                          <progress
                            aria-label="Fichiers enregistrés"
                            className="w-full"
                            value={progress.completed}
                            max={access.files.length}
                          />
                          {saving && access.files[progress.completed] && (
                            <p>{relativeName(access.files[progress.completed])}</p>
                          )}
                          {!saving && (
                            <p>
                              Reprise dans le même dossier pendant cette session. Le fichier interrompu sera
                              repris depuis le début.
                            </p>
                          )}
                        </div>
                      )}
                      {saving ? (
                        <Button variant="outline" onClick={() => folder.current?.abort("pause")}>
                          Suspendre
                        </Button>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          <Button disabled={busy} onClick={save}>
                            {progress ? "Reprendre l’enregistrement" : "Enregistrer avec les dossiers"}
                          </Button>
                          {progress && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setProgress(undefined);
                                setError("");
                              }}
                            >
                              Oublier la reprise
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {saved && <p role="status">Dossiers enregistrés.</p>}
                  <ul className="divide-y border-y">
                    {access.files.map((file) => (
                      <li key={file.id} className="flex items-center gap-3 py-3">
                        <FileText className="size-5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-medium">{relativeName(file)}</p>
                          <p className="text-xs text-muted-foreground">{formatFileSize(file.size)}</p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={"Télécharger " + relativeName(file)}
                          disabled={busy}
                          onClick={() => request("download", file.id)}
                        >
                          <Download className="size-4" />
                          <span className="hidden sm:inline">Télécharger</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <Button variant="outline" disabled={busy} onClick={reset}>
                Fermer ma session
              </Button>
            </>
          ) : sent ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void request("verify");
              }}
            >
              <MailCheck className="size-7 text-primary" />
              <h1 className="text-2xl font-semibold">Consultez votre messagerie</h1>
              <p className="text-sm text-muted-foreground">
                Le code envoyé à l’adresse du destinataire reste valable au maximum 10 minutes, dans la limite
                de validité du lien.
              </p>
              <label className="block space-y-2 text-sm font-medium">
                <span>Code à 6 chiffres</span>
                <Input
                  disabled={busy}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  className="h-12 text-center tracking-[.45em] text-lg"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || code.length !== 6}>Accéder aux fichiers</Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy || seconds > 0}
                  onClick={() => request("code")}
                >
                  {seconds > 0 ? "Renvoyer le code dans " + seconds + " s" : "Renvoyer le code"}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <h1 className="text-2xl font-semibold">Accéder à mon transfert</h1>
              <p className="text-sm text-muted-foreground">
                Pour ouvrir ce transfert, confirmez votre accès à la boîte e-mail qui a reçu le lien.
              </p>
              <Button disabled={busy} onClick={() => request("code")}>
                {busy ? "Envoi du code…" : "Recevoir un code par e-mail"}
              </Button>
            </>
          )}
          {busy && !saving && (
            <p role="status" className="text-sm">
              Demande en cours…
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </section>
        <p className="mt-4 text-xs text-muted-foreground">
          Ce lien est personnel. Ne transférez ni le lien ni le code.
        </p>
      </div>
    </main>
  );
}
