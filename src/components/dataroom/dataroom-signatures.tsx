"use client";
import { useEffect, useState } from "react";
import { ShieldCheck, RefreshCw, FileSignature } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { standardAgreements, mergeKeys } from "@/lib/dataroom-signature-templates";
import {
  signatureDesk,
  prepareAgreement,
  configureAgreement,
  downloadAgreement,
  recheckAgreement,
} from "@/actions/dataroom-signatures";

type Desk = Awaited<ReturnType<typeof signatureDesk>>;
type Settings = Pick<NonNullable<Desk["policy"]>, "templateId" | "order" | "additional" | "exceptions">;
const select = "block h-9 w-full rounded-md border bg-background px-2";
const status: Record<string, string> = {
  CREATING: "À vérifier",
  SENT: "Envoyé",
  DELIVERED: "Ouvert",
  COMPLETED: "Signé",
  DECLINED: "Refusé",
  VOIDED: "Annulé",
};
const parts = { original: "Original", signed: "Signé", certificate: "Certificat" } as const;
function savePdf(base64: string, name: string) {
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(atob(base64), (s) => s.charCodeAt(0))], { type: "application/pdf" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name + ".pdf";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function DataroomSignatures({ societyId, dataroomId }: { societyId: string; dataroomId: string }) {
  const [desk, setDesk] = useState<Desk>();
  const [settings, setSettings] = useState<Settings>({
    templateId: "",
    order: "sequential",
    additional: [],
    exceptions: [],
  });
  const [all, setAll] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [title, setTitle] = useState("Accord de confidentialité");
  const [body, setBody] = useState<string>(standardAgreements["Accord de confidentialité"]);
  const [pdf, setPdf] = useState<File | null>(null);
  const [confirm, setConfirm] = useState<"apply" | "remove" | null>(null);
  useEffect(() => {
    let stale = false;
    signatureDesk(societyId, dataroomId, all, offset)
      .then((result) => {
        if (stale) return;
        setDesk(result);
        setSettings(
          result.policy ?? {
            templateId: result.templates[0]?.id ?? "",
            order: "sequential",
            additional: [],
            exceptions: [],
          },
        );
        setConfirm(null);
      })
      .catch(() => {
        if (!stale) setError("Accès réservé aux gestionnaires ou dossier indisponible.");
      });
    return () => {
      stale = true;
    };
  }, [societyId, dataroomId, all, offset, revision]);
  async function run(
    task: () => Promise<void>,
    failure = "Action non confirmée. Actualisez le dossier puis réessayez.",
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  function prepare(persist: boolean) {
    void run(async () => {
      const data = new FormData();
      data.set("title", title);
      data.set("text", body);
      if (pdf) data.set("pdf", pdf);
      const result = await prepareAgreement(societyId, data, persist);
      if (result.preview) savePdf(result.preview, "apercu-accord");
      if (result.id) {
        const next = await signatureDesk(societyId, dataroomId, all, offset);
        setDesk(next);
        setSettings((s) => ({ ...s, templateId: result.id! }));
        setConfirm(null);
        setNotice("Modèle ajouté à la bibliothèque. Appliquez-le au dossier pour exiger sa signature.");
      }
    }, "Vérifiez le titre, le texte (15 à 12 000 caractères), les champs et le PDF aplati sans annotations de 650 ko maximum.");
  }
  const update = (patch: Partial<Settings>) => {
    setConfirm(null);
    setSettings({ ...settings, ...patch });
  };
  return (
    <section className="space-y-5 rounded-xl border bg-card p-5 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <FileSignature size={18} />
          Accords et signatures DocuSign
        </h2>
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={busy}
          onClick={() => {
            setError("");
            setRevision((r) => r + 1);
          }}
        >
          <RefreshCw />
          Actualiser
        </Button>
      </header>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!desk && !error && <p>Chargement des signatures…</p>}
      {desk && (
        <>
          <div className="space-y-1 rounded-lg bg-muted/50 p-3">
            <p className="font-medium">
              {desk.broken
                ? "Configuration invalide, accès bloqué"
                : desk.policy
                  ? "DocuSign exigé sur invitation"
                  : desk.nda
                    ? "Signature simple MyGestia"
                    : "DocuSign désactivé"}
            </p>
            <p>
              {!desk.allowed
                ? "La signature nécessite Dataroom Business ou Enterprise."
                : desk.mode
                  ? "Compte DocuSign · " + desk.mode
                  : "Connecteur indisponible. Vous pouvez préparer vos modèles. Aucun envoi DocuSign ne sera effectué."}
            </p>
          </div>
          {desk.allowed && (
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer font-semibold">Nouveau modèle de la société</summary>
              <div className="mt-4 grid gap-3">
                <p>
                  Ces exemples sont à adapter et à faire valider avant utilisation. Le texte personnalisé suit le PDF
                  facultatif.
                </p>
                <label>
                  Exemple
                  <select
                    className={select}
                    defaultValue={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setBody(standardAgreements[e.target.value as keyof typeof standardAgreements]);
                    }}
                  >
                    {Object.keys(standardAgreements).map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Titre
                  <Input value={title} maxLength={90} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <label>
                  Texte
                  <Textarea rows={6} value={body} maxLength={12000} onChange={(e) => setBody(e.target.value)} />
                </label>
                <div className="flex flex-wrap gap-1">
                  {mergeKeys.map((key) => (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      key={key}
                      onClick={() => setBody(body + " {{" + key + "}}")}
                    >
                      {key}
                    </Button>
                  ))}
                </div>
                <label>
                  PDF aplati sans annotations · 40 pages et 650 ko maximum
                  <Input type="file" accept="application/pdf" onChange={(e) => setPdf(e.target.files?.[0] ?? null)} />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" type="button" disabled={busy} onClick={() => prepare(false)}>
                    Aperçu de démonstration
                  </Button>
                  <Button type="button" disabled={busy} onClick={() => prepare(true)}>
                    Enregistrer le modèle
                  </Button>
                </div>
              </div>
            </details>
          )}
          {desk.allowed && desk.templates.length > 0 && (
            <div className="space-y-3">
              <label>
                Modèle à faire signer
                <select
                  className={select}
                  value={settings.templateId}
                  onChange={(e) => update({ templateId: e.target.value })}
                >
                  {!desk.templates.some((t) => t.id === settings.templateId) && (
                    <option value={settings.templateId}>Modèle actuel</option>
                  )}
                  {desk.templates.map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.title} · {new Date(t.createdAt).toLocaleString("fr-FR")}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="space-y-2">
                <legend className="font-medium">Groupes soumis à DocuSign</legend>
                {desk.groups.map((g) => (
                  <label key={g.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={!settings.exceptions.includes(g.id)}
                      onChange={(e) =>
                        update({
                          exceptions: e.target.checked
                            ? settings.exceptions.filter((id) => id !== g.id)
                            : [...settings.exceptions, g.id],
                        })
                      }
                    />
                    {g.name}
                  </label>
                ))}
                <p className="text-xs text-muted-foreground">
                  Les groupes décochés restent soumis au réglage général du dossier (
                  {desk.nda ? "signature simple" : "aucune signature"}). Toute nouvelle invitation reste soumise au mot
                  de passe et au code e-mail.
                </p>
              </fieldset>
              <label>
                Circuit de signature
                <select
                  className={select}
                  value={settings.order}
                  onChange={(e) => update({ order: e.target.value as Settings["order"] })}
                >
                  <option value="sequential">Invité puis contresignataires dans l’ordre</option>
                  <option value="parallel">Tous en parallèle</option>
                </select>
              </label>
              {settings.additional.map((s, i) => (
                <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" key={i}>
                  <Input
                    aria-label={"Nom du contresignataire " + (i + 1)}
                    placeholder="Prénom et nom"
                    value={s.name}
                    onChange={(e) =>
                      update({
                        additional: settings.additional.map((a, j) => (j === i ? { ...a, name: e.target.value } : a)),
                      })
                    }
                  />
                  <Input
                    aria-label={"E-mail du contresignataire " + (i + 1)}
                    placeholder="Adresse e-mail"
                    type="email"
                    value={s.email}
                    onChange={(e) =>
                      update({
                        additional: settings.additional.map((a, j) => (j === i ? { ...a, email: e.target.value } : a)),
                      })
                    }
                  />
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => update({ additional: settings.additional.filter((_, j) => i !== j) })}
                  >
                    Retirer
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  type="button"
                  disabled={settings.additional.length >= 3}
                  onClick={() => update({ additional: [...settings.additional, { name: "", email: "" }] })}
                >
                  Ajouter un contresignataire
                </Button>
                <Button
                  type="button"
                  disabled={busy || !desk.mode || !desk.groups.some((g) => !settings.exceptions.includes(g.id))}
                  onClick={() => setConfirm("apply")}
                >
                  Exiger DocuSign
                </Button>
              </div>
            </div>
          )}
          {(desk.policy || desk.broken) && (
            <Button variant="outline" type="button" onClick={() => setConfirm("remove")}>
              Désactiver DocuSign
            </Button>
          )}
          {confirm && (
            <div className="space-y-3 rounded-lg border p-4">
              <p>
                {confirm === "apply"
                  ? "Cette version impose une nouvelle signature. Chaque contresignataire recevra le document nominatif par e-mail pour chaque invitation ayant démarré la signature."
                  : "L’obligation DocuSign sera supprimée. Le réglage général de signature du dossier s’appliquera."}{" "}
                Le lien général sera suspendu. Les enveloppes déjà envoyées resteront chez DocuSign.
              </p>
              <Button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await configureAgreement(
                      societyId,
                      dataroomId,
                      desk.version,
                      confirm === "apply" ? settings : null,
                    );
                    setConfirm(null);
                    setRevision((r) => r + 1);
                    setNotice("Configuration enregistrée.");
                  })
                }
              >
                Confirmer
              </Button>{" "}
              <Button type="button" variant="ghost" onClick={() => setConfirm(null)}>
                Annuler
              </Button>
            </div>
          )}
          <div className="space-y-3 border-t pt-4">
            <h3 className="flex items-center gap-2 font-semibold">
              <ShieldCheck size={16} />
              Coffre de preuves DocuSign
            </h3>
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={all}
                onChange={(e) => {
                  setOffset(0);
                  setAll(e.target.checked);
                }}
              />
              Tous les dossiers de la société, y compris supprimés
            </label>
            {!desk.proofs.length && <p className="text-muted-foreground">Aucune enveloppe à afficher.</p>}
            {desk.proofs.map((row) => (
              <article key={row.id} className="space-y-2 rounded-lg border p-3">
                <p className="font-medium">
                  {row.title} · {status[row.status] ?? row.status}
                </p>
                <p>
                  {row.signer} · {row.email} · {new Date(row.completedAt ?? row.createdAt).toLocaleString("fr-FR")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {(["original", "signed", "certificate"] as const).map((part) =>
                    part === "original" || row.status === "COMPLETED" ? (
                      <Button
                        type="button"
                        key={part}
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          run(async () =>
                            savePdf(await downloadAgreement(societyId, row.id, part), parts[part] + "-" + row.id),
                          )
                        }
                      >
                        {parts[part]}
                      </Button>
                    ) : null,
                  )}
                  {["CREATING", "SENT", "DELIVERED"].includes(row.status) && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !desk.mode}
                      onClick={() =>
                        run(async () => {
                          await recheckAgreement(societyId, row.id);
                          setRevision((r) => r + 1);
                        })
                      }
                    >
                      Vérifier le statut
                    </Button>
                  )}
                </div>
                <details className="break-all text-xs">
                  <summary className="cursor-pointer">Traçabilité</summary>
                  <p>Enveloppe · {row.envelopeId ?? "En création"}</p>
                  <p>Dossier · {row.dataroomId}</p>
                  <p>Original SHA-256 · {row.originalHash}</p>
                  {row.signedHash && <p>PDF signé SHA-256 · {row.signedHash}</p>}
                  {row.certificateHash && <p>Certificat SHA-256 · {row.certificateHash}</p>}
                  <pre className="whitespace-pre-wrap">{JSON.stringify(row.history, null, 2)}</pre>
                </details>
              </article>
            ))}
            {(offset > 0 || desk.more) && (
              <div className="flex gap-2">
                <Button variant="outline" type="button" disabled={!offset} onClick={() => setOffset(offset - 20)}>
                  Précédent
                </Button>
                <Button variant="outline" type="button" disabled={!desk.more} onClick={() => setOffset(offset + 20)}>
                  Suivant
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
