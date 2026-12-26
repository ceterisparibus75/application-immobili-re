"use client";
import { Collection, type SharedFile } from "./collection";
import { saveFolder } from "./save-folder";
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
  files: SharedFile[];
  collection?: boolean;
  brand?: { name: string; color: keyof typeof palette; logo?: string; contact?: string };
};

export function TransferAccess({ token }: { token: string }) {
  const [access, setAccess] = useState<Access>();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const folder = useRef<AbortController | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(
    () => () => {
      folder.current?.abort();
    },
    [],
  );
  async function save() {
    if (!access || busy || access.collection) return;
    const controller = new AbortController();
    folder.current = controller;
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      await saveFolder(
        access.files,
        async (fileId) => {
          const res = await fetch("/api/transfer/" + encodeURIComponent(token), {
            method: "POST",
            signal: controller.signal,
            cache: "no-store",
            referrerPolicy: "no-referrer",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "download", fileId, session: access.session }),
          });
          if (!res.ok) throw Error();
          return (await res.json()).url;
        },
        controller.signal,
      );
      setSaved(true);
    } catch {
      setError("Enregistrement interrompu. Vérifiez les fichiers déjà enregistrés avant de reprendre.");
    } finally {
      folder.current = null;
      setBusy(false);
    }
  }
  function reset() {
    folder.current?.abort();
    setSaved(false);
    setAccess(undefined);
    setCode("");
    setSent(false);
    setError("");
  }
  useEffect(() => {
    if (!access) return;
    const timeout = setTimeout(
      () => {
        reset();
        setError("Votre session a expiré. Demandez un nouveau code.");
      },
      30 * 60 * 1000,
    );
    return () => clearTimeout(timeout);
  }, [access]);
  async function request(action: "code" | "verify" | "download", fileId?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/transfer/" + encodeURIComponent(token), {
        method: "POST",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "verify" && { code }),
          ...(fileId && { fileId, session: access?.session }),
        }),
      });
      if (response.status === 401 && action === "download") {
        reset();
        setError("Votre session a expiré. Demandez un nouveau code.");
        return;
      }
      const result = await response.json();
      if (!response.ok || !result.ok) {
        if (action === "download" && response.status === 403) reset();
        setError(result.error || "Ce lien n’est plus disponible.");
        return;
      }
      if (action === "code") {
        setSent(true);
        setCode("");
      } else if (action === "verify" && result.session && Array.isArray(result.files)) {
        setAccess(result);
        setCode("");
      } else if (action === "download" && result.url) {
        const url = new URL(result.url);
        if (
          url.protocol !== "https:" &&
          !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))
        )
          throw new Error();
        const a = document.createElement("a");
        a.href = url.href;
        a.rel = "noreferrer";
        a.referrerPolicy = "no-referrer";
        document.body.append(a);
        a.click();
        a.remove();
      } else throw new Error();
    } catch {
      setError("La demande n’a pas abouti. Vérifiez votre connexion et réessayez.");
    } finally {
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
              {access.message && <p className="whitespace-pre-wrap break-words text-sm">{access.message}</p>}
              {access.collection ? (
                <Collection token={token} session={access.session} files={access.files} />
              ) : (
                <>
                  {access.files.some((f) => f.directory) && "showDirectoryPicker" in window && (
                    <Button disabled={busy} onClick={save}>
                      Enregistrer avec les dossiers
                    </Button>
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
                          aria-label={"Télécharger " + file.name}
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
                Le code envoyé à l’adresse du destinataire reste valable 10 minutes.
              </p>
              <label className="block space-y-2 text-sm font-medium">
                <span>Code à 6 chiffres</span>
                <Input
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
                <Button type="button" variant="ghost" disabled={busy} onClick={() => request("code")}>
                  Renvoyer le code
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
                Recevoir un code par e-mail
              </Button>
            </>
          )}
          {busy && (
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
