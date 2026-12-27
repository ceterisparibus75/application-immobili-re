"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { MailCheck } from "lucide-react";
import { useSociety } from "@/providers/society-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { registeredReason, type PostalSource } from "@/lib/postal/rules";
import type {
  postalOrder,
  postalHistory,
  postalStatus,
} from "@/actions/postal";

const euro = (n: number) =>
  (n / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
function download(pdf: string) {
  const blob = new Blob([Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0))], {
    type: "application/pdf",
  });
  const link = document.createElement("a");
  link.download = "courrier.pdf";
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

type Preview = NonNullable<Awaited<ReturnType<typeof postalOrder>>["preview"]>;
export function PostalButton({
  societyId,
  source,
}: {
  societyId: string;
  source: PostalSource;
}) {
  const reason = registeredReason(source);
  const [enabled, setEnabled] = useState<boolean | "manual">();
  const [payer, setPayer] = useState("");
  const [mode, setMode] = useState(reason ? "LRAR" : "ECOPLI");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [annex, setAnnex] = useState<File>();
  const [checked, setChecked] = useState(false);
  function reset() {
    setPreview(undefined);
    setError("");
    setChecked(false);
  }
  async function order() {
    setBusy(true);
    setError("");
    try {
      const { postalOrder } = await import("@/actions/postal");
      const result = await postalOrder(
        societyId,
        {
          source,
          mode: reason ? "LRAR" : mode,
          ...(enabled === "manual" ? { payer } : {}),
        },
        annex,
        preview?.token,
      );
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
      if (result.error) {
        reset();
        setError(result.error);
      } else setPreview(result.preview);
    } catch {
      setError(
        "Opération interrompue. Vérifiez le suivi postal avant de reprendre.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setEnabled(undefined);
          void import("@/actions/postal")
            .then((m) => m.postalEnabled())
            .then(setEnabled)
            .catch(() => setEnabled(false));
        }
        reset();
        setAnnex(undefined);
        setPayer("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          type="button"
          variant={reason ? "default" : "outline"}
        >
          <MailCheck className="mr-1 size-4" />
          {reason ? "Envoyer en LRAR" : "Envoi postal"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Envoi postal individuel</DialogTitle>
          <DialogDescription>
            Impression noir et blanc, recto verso. Paiement par carte avant
            transmission.
          </DialogDescription>
        </DialogHeader>
        {!enabled && (
          <p role="status">
            {enabled === false
              ? "Envoi postal en attente d’activation. Aucun paiement ne sera demandé."
              : "Vérification de la disponibilité…"}
          </p>
        )}
        {enabled === "manual" && (
          <div className="space-y-1 text-sm">
            <label>
              Profil fiscal du payeur
              <select
                className="block w-full border rounded-md p-2"
                value={payer}
                disabled={busy}
                onChange={(e) => {
                  reset();
                  setPayer(e.target.value);
                }}
              >
                <option value="">Choisir le profil du payeur</option>
                <option value="PART_FR">Particulier en métropole</option>
                <option value="PART_RE">Particulier à La Réunion</option>
                <option value="PRO_FR">
                  Professionnel assujetti en métropole
                </option>
                <option value="PRO_RE">
                  Professionnel assujetti à La Réunion
                </option>
              </select>
            </label>
            <p>
              Choisissez le profil du client facturé, indépendamment du
              destinataire du courrier. Pour un achat professionnel, indiquez le
              territoire de l’établissement bénéficiaire. Une adresse de
              facturation Stripe située dans un autre territoire bloquera
              l’envoi après paiement.
            </p>
          </div>
        )}
        {reason && <p className="rounded-md bg-muted p-3 text-sm">{reason}</p>}
        <label className="text-sm">
          Affranchissement
          <select
            className="block w-full border rounded-md p-2"
            disabled={busy || !!reason}
            value={reason ? "LRAR" : mode}
            onChange={(e) => {
              reset();
              setMode(e.target.value);
            }}
          >
            <option value="ECOPLI">Lettre simple</option>
            <option value="LRAR">Recommandé avec accusé de réception</option>
          </select>
        </label>
        <label className="text-sm">
          Annexes réunies en un PDF (3 Mo maximum)
          <input
            className="block w-full my-2"
            disabled={busy}
            type="file"
            accept="application/pdf"
            onChange={(e) => {
              reset();
              setAnnex(e.target.files?.[0]);
            }}
          />
        </label>
        {preview && (
          <div className="space-y-3 text-sm">
            {preview.environment === "test" && (
              <strong>
                Simulation Stripe et MySendingBox · aucun envoi réel
              </strong>
            )}
            {(["from", "to"] as const).map((key) => (
              <p key={key}>
                <b>{key === "from" ? "Expéditeur" : "Destinataire"}</b> ·{" "}
                {Object.values(preview.addresses[key])
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            ))}
            <Button
              type="button"
              variant="outline"
              onClick={() => download(preview.pdf)}
            >
              Relire le PDF complet ({preview.pages} p.)
            </Button>
            <p className="font-semibold">
              {euro(preview.quotedCents)} HT ·{" "}
              {preview.vat ? (
                <>
                  TVA {(preview.vat.basisPoints / 100).toLocaleString("fr-FR")}{" "}
                  % ({euro(preview.vat.tax)}) · {euro(preview.vat.gross)} TTC
                </>
              ) : (
                "taxes calculées par Stripe avant paiement"
              )}
            </p>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
              />
              J’ai vérifié le profil fiscal du payeur, le PDF, les adresses, les
              mentions, les délais et les annexes. Le paiement déclenchera
              l’envoi.
            </label>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button
          type="button"
          disabled={
            !enabled ||
            busy ||
            (enabled === "manual" && !payer) ||
            (!!preview && !checked)
          }
          onClick={order}
        >
          {busy
            ? "Préparation…"
            : preview
              ? "Continuer vers Stripe"
              : "Voir le pli et le tarif"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

type History = Awaited<ReturnType<typeof postalHistory>>;
const labels: Record<string, string> = {
  PENDING: "Paiement à vérifier",
  SENDING: "Transmission à vérifier",
  CHECK: "Payé · contacter le support avant tout renvoi",
  SENT: "Transmis au prestataire",
};
const proofLabels = {
  filing_proof: "Dépôt",
  delivery_proof: "Accusé de réception",
  return_to_sender_proof: "Retour",
};
function PostalRow({
  row,
  societyId,
}: {
  row: History["rows"][number];
  societyId: string;
}) {
  const [status, setStatus] =
    useState<Awaited<ReturnType<typeof postalStatus>>>();
  const [error, setError] = useState(false);
  async function check(file?: Parameters<typeof postalStatus>[2]) {
    setError(false);
    try {
      const { postalStatus } = await import("@/actions/postal");
      const result = await postalStatus(societyId, row.id, file);
      if (result.pdf) download(result.pdf);
      else setStatus(result);
    } catch {
      setError(true);
    }
  }
  return (
    <div className="border-t py-3 text-sm">
      <strong>
        {row.recipient} · {row.mode === "LRAR" ? "LRAR" : "Simple"}{" "}
        {row.environment === "test" ? "· TEST" : ""}
      </strong>
      <p>
        {new Date(row.createdAt).toLocaleDateString("fr-FR")} ·{" "}
        {row.priceCents
          ? euro(row.priceCents) + " TTC"
          : euro(row.quotedCents) + " HT"}{" "}
        {row.state === "PENDING" && row.fiscal && (
          <>· {euro(row.fiscal.gross)} TTC · {row.fiscal.payer.startsWith("PRO_") ? "Professionnel" : "Particulier"} {row.fiscal.payer.endsWith("_RE") ? "La Réunion" : "Métropole"} · Pour changer de profil, laissez expirer le paiement puis recréez le pli. </>
        )}
        · {status?.label ?? labels[row.state]} {status?.tracking}
        {row.state === "SENT" &&
          (row.documentId
            ? " · Classé dans Documents"
            : " · Classement en attente")}
      </p>
      <div className="flex flex-wrap gap-3">
        <button className="underline" onClick={() => check()}>
          Actualiser le suivi
        </button>
        <button className="underline" onClick={() => check("pdf")}>
          PDF
        </button>
        {status?.url && (
          <a className="underline" href={status.url}>
            Reprendre le paiement
          </a>
        )}
        {status?.proofs?.map((key) => (
          <button key={key} className="underline" onClick={() => check(key)}>
            {proofLabels[key]}
          </button>
        ))}
      </div>
      {error && <span role="alert">Suivi ou document indisponible.</span>}
    </div>
  );
}
export function PostalHistory() {
  const { activeSociety } = useSociety();
  const [history, setHistory] = useState<History>();
  const [revision, setRevision] = useState(false);
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState("");
  const returned = useRef(false);
  const [notice, setNotice] = useState("");
  const load = useCallback(
    async (index: number, rev: boolean) => {
      if (!activeSociety) return;
      setScope(activeSociety.id);
      setBusy(true);
      setError("");
      setHistory(undefined);
      setPage(index);
      setRevision(rev);
      try {
        const { postalHistory } = await import("@/actions/postal");
        setHistory(await postalHistory(activeSociety.id, index, rev));
      } catch {
        setError("Suivi indisponible. Vérifiez vos droits dans cette société.");
      } finally {
        setBusy(false);
      }
    },
    [activeSociety],
  );
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!activeSociety || returned.current || !params.has("postal")) return;
    const timer = window.setTimeout(() => {
      returned.current = true;
      setNotice(
        params.get("postal") === "annule"
          ? "Paiement interrompu. Actualisez le suivi pour reprendre le paiement du pli."
          : "Retour de Stripe. La confirmation du paiement et la transmission peuvent prendre quelques instants. Actualisez le suivi avant tout nouvel envoi.",
      );
      void load(0, params.get("suivi") === "revision");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeSociety, load]);
  return (
    <section className="space-y-2">
      {notice && (
        <p role="status" className="rounded-md bg-muted p-3 text-sm">
          {notice}
        </p>
      )}
      <div className="flex gap-2 flex-wrap">
        <Button
          disabled={busy}
          variant="outline"
          onClick={() => load(0, false)}
        >
          Suivi postal des courriers
        </Button>
        <Button disabled={busy} variant="outline" onClick={() => load(0, true)}>
          Suivi des demandes triennales
        </Button>
      </div>
      {scope === activeSociety?.id && (
        <>
          {busy ? "Chargement…" : error}
          {history && (
            <div className="rounded-lg border p-4">
              <h2 className="font-semibold">
                {revision ? "Demandes triennales" : "Courriers"} · page{" "}
                {page + 1}
              </h2>
              {!history.rows.length && <p>Aucun pli.</p>}
              {history.rows.map((row) => (
                <PostalRow key={row.id} societyId={scope} row={row} />
              ))}
              {page > 0 && (
                <Button
                  variant="ghost"
                  onClick={() => load(page - 1, revision)}
                >
                  Précédent
                </Button>
              )}
              {history.more && (
                <Button
                  variant="ghost"
                  onClick={() => load(page + 1, revision)}
                >
                  Suivant
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
