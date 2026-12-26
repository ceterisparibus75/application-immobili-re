"use client";
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { getTransferBrand } from "@/actions/transfers";
import { UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { formatFileSize } from "@/lib/file-size";
import { Textarea } from "@/components/ui/textarea";

import type { createTransfer, getTransferSources } from "@/actions/transfers";
import { palette, relativeName } from "@/lib/transfer-details";
import { accept, addresses, selectionIssue, fileInput } from "./upload";

type Sources = Awaited<ReturnType<typeof getTransferSources>>;
type Draft = Parameters<typeof createTransfer>[1];
type Props = {
  societyId?: string;
  maxDays: number;
  maxBytes: number;
  sources: Sources;
  room?: string;
  initialIds: string[];
  busy: boolean;
  prepare: (data: Draft, files: File[]) => void;
};
const field = "flex min-w-0 flex-col gap-1.5 text-sm font-medium";
function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id];
}

export function Compose({ societyId, maxDays, maxBytes, sources, room, initialIds, busy, prepare }: Props) {
  const [collection, setCollection] = useState(false);
  const [color, setColor] = useState<keyof typeof palette>("lagoon");
  const [showLogo, setShowLogo] = useState(false);
  const [contact, setContact] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof getTransferBrand>>>();
  const [loading, setLoading] = useState(false);
  const [custom, setCustom] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(Math.min(14, maxDays));
  const [building, setBuilding] = useState("");
  const [unit, setUnit] = useState("");
  function append(incoming: FileList | null) {
    if (!incoming?.length || busy) return;
    if (files.length + ids.length + incoming.length > 50) {
      setError("Cet ajout dépasserait 50 fichiers. Votre sélection précédente est conservée.");
      return;
    }
    setError("");
    setFiles([...files, ...Array.from(incoming)]);
  }
  const [files, setFiles] = useState<File[]>([]);
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState(() =>
    sources.documents.filter((d) => initialIds.includes(d.id)).map((d) => d.id),
  );
  const [invites, setInvites] = useState<string[]>([]);
  const [emails, setEmails] = useState("");
  const [error, setError] = useState("");
  const selected = sources.documents.filter((d) => ids.includes(d.id));
  const totalFiles = selected.length + files.length;
  const localSize = files.reduce((size, f) => size + f.size, 0);
  const knownSize = selected.reduce((size, doc) => size + (doc.size ?? 0), localSize);
  const issue =
    selectionIssue(files, selected, maxBytes) ||
    (knownSize > maxBytes ? "Le volume cumulé dépasse le plafond du transfert." : "");
  const filtered = sources.documents.filter(
    (d) => d.name.toLowerCase().includes(query.trim().toLowerCase()) || ids.includes(d.id),
  );
  const missing = initialIds.filter((id) => !sources.documents.some((d) => d.id === id)).length;
  const options = (items: { id: string; name: string }[], placeholder: string) => [
    { value: "", label: placeholder },
    ...items.map((item) => ({ value: item.id, label: item.name })),
  ];
  function submit() {
    const recipients = room ? [] : addresses(emails);
    if (!title.trim()) return setError("Indiquez le titre du transfert.");
    if (!room && recipients.some((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)))
      return setError("Vérifiez les adresses e-mail.");
    if ((room ? invites : recipients).length < 1 || (room ? invites : recipients).length > 20)
      return setError("Choisissez entre 1 et 20 destinataires.");
    if (collection && recipients.length !== 1) return setError("Indiquez une seule adresse par demande.");
    if (!collection && (issue || !totalFiles)) return setError(issue || "Sélectionnez au moins un fichier.");
    setError("");
    prepare(
      {
        title: title.trim(),
        message: message.trim(),
        days,
        emails: recipients,
        buildingId: building || undefined,
        unitId: unit || undefined,
        dataroomId: room,
        invitationIds: room ? invites : undefined,
        collection,
        presentation: custom ? { color, showLogo, contact: contact.trim() || undefined } : undefined,
        documentIds: collection ? [] : ids,
        files: collection ? [] : files.map(fileInput),
      },
      collection ? [] : files,
    );
  }
  return (
    <form
      className="min-w-0 rounded-2xl border bg-card p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onChangeCapture={() => setError("")}
    >
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{room ? "Depuis la dataroom" : "Nouveau transfert"}</h2>
          <span className="text-xs text-muted-foreground">
            50 fichiers · {(maxBytes / 1e9).toLocaleString("fr-FR") + " Go"} maximum
          </span>
        </div>
        {!room && !initialIds.length && (
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 text-sm">
            {["Envoyer", "Demander des fichiers"].map((item, i) => (
              <button
                type="button"
                key={item}
                aria-pressed={collection === !!i}
                className="rounded-lg p-2 aria-pressed:bg-card aria-pressed:shadow-sm"
                onClick={() => {
                  setCollection(!!i);
                  setEmails("");
                  setError("");
                }}
              >
                {item}
              </button>
            ))}
          </div>
        )}
        {collection && (
          <p className="text-sm text-muted-foreground">
            Un seul déposant par lien. Après vérification par code e-mail, il pourra déposer des documents
            pendant 48 h, dans la limite de 2 Go par fichier. Importez les pièces vérifiées dans la GED avant
            l’échéance.
          </p>
        )}
        {room && (
          <div className="space-y-2 rounded-lg bg-muted p-3 text-sm">
            Sélectionnez les pièces accessibles à tous les invités choisis. Les droits, les signatures et les
            versions seront vérifiés avant chaque téléchargement. L’expiration la plus proche s’applique.
            <Link className="block text-primary underline" href="/transferts">
              Créer un transfert indépendant
            </Link>
          </div>
        )}
        <label className={field}>
          Titre
          <Input
            placeholder="Ex. Plans et diagnostics"
            maxLength={140}
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {!room && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={field}>
              Immeuble
              <NativeSelect
                options={options(sources.buildings, "Sans immeuble")}
                value={building}
                onChange={(e) => {
                  setBuilding(e.target.value);
                  setUnit("");
                }}
              />
            </label>
            <label className={field}>
              Lot
              <NativeSelect
                options={options(
                  sources.units.filter((u) => u.buildingId === building),
                  "Sans lot",
                )}
                value={unit}
                disabled={!building}
                onChange={(e) => setUnit(e.target.value)}
              />
            </label>
          </div>
        )}
        {!room && !collection && (
          <>
            <label
              className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-dashed border-primary/40 bg-muted/40 p-4 text-center text-sm hover:bg-muted focus-within:ring-2 focus-within:ring-primary"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                append(e.dataTransfer.files);
              }}
            >
              <UploadCloud className="size-6 text-primary" />
              <span className="font-medium">Déposez ou sélectionnez vos fichiers</span>
              <span className="text-xs text-muted-foreground">
                PDF, JPEG, PNG, WebP, DOC ou DOCX · 2 Go par fichier
              </span>
              <input
                aria-label="Fichiers à déposer"
                type="file"
                className="sr-only"
                multiple
                accept={accept}
                onChange={(e) => {
                  append(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            <label className="block cursor-pointer text-sm font-medium text-primary underline focus-within:ring-2">
              Ajouter un dossier et ses sous-dossiers
              <input
                type="file"
                className="sr-only"
                multiple
                {...{ webkitdirectory: "" }}
                onChange={(e) => {
                  append(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            {files.length > 0 && (
              <ul className="max-h-44 divide-y overflow-auto text-sm">
                {files.map((file, i) => (
                  <li className="flex items-center gap-2 py-1" key={i}>
                    <span className="min-w-0 flex-1 break-words">{relativeName(fileInput(file))}</span>
                    <span className="text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      type="button"
                      aria-label={"Retirer " + relativeName(fileInput(file))}
                      onClick={() => setFiles(files.filter((_, idx) => idx !== i))}
                    >
                      <X />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {!collection && (
          <details
            open={room || initialIds.length ? true : undefined}
            className="rounded-lg border p-3 text-sm"
          >
            <summary className="cursor-pointer font-medium">
              {room ? "Pièces de la dataroom" : "Ajouter depuis la GED"} ({ids.length})
            </summary>
            {missing > 0 && (
              <p role="alert" className="mt-2 text-destructive">
                {missing} pièce(s) de la sélection initiale indisponible(s). Vérifiez la liste.
              </p>
            )}
            <Input
              className="my-2"
              aria-label="Rechercher une pièce"
              placeholder="Rechercher une pièce"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="max-h-48 overflow-auto">
              {filtered.map((doc) => (
                <label key={doc.id} className="flex items-start gap-2 py-1">
                  <input
                    className="mt-1"
                    type="checkbox"
                    checked={ids.includes(doc.id)}
                    onChange={() => setIds(toggle(ids, doc.id))}
                  />
                  <span className="min-w-0 break-words">{doc.name}</span>
                </label>
              ))}
              {!filtered.length && <p>Aucune pièce disponible.</p>}
            </div>
          </details>
        )}
        {room ? (
          <fieldset className="max-h-40 overflow-auto text-sm">
            <legend className="font-medium">Invitations de la dataroom</legend>
            {sources.invitations.map((invite) => (
              <label key={invite.id} className="flex items-center gap-2 py-1">
                <input
                  type="checkbox"
                  checked={invites.includes(invite.id)}
                  onChange={() => setInvites(toggle(invites, invite.id))}
                />
                <span className="min-w-0 break-words">{invite.email}</span>
              </label>
            ))}
            {!sources.invitations.length && <p>Aucune invitation disponible.</p>}
          </fieldset>
        ) : (
          <label className={field}>
            {collection ? "Adresse du déposant" : "Destinataires"}
            <Textarea
              required
              rows={2}
              placeholder={collection ? "Une adresse e-mail" : "Jusqu’à 20 adresses séparées par une virgule"}
              value={emails}
              onChange={(e) => setEmails(e.target.value)}
            />
          </label>
        )}
        <label className={field}>
          Message facultatif
          <Textarea maxLength={2000} rows={2} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        {collection && (
          <fieldset className="space-y-2 rounded-lg border p-3 text-sm">
            <legend className="px-1 font-medium">Ajouter une liste de pièces au message</legend>
            <div className="flex flex-wrap gap-2">
              {[
                "Baux et avenants",
                "État locatif à jour",
                "Plans des lots",
                "Diagnostics en cours de validité",
                "Justificatifs de charges",
              ].map((piece) => (
                <Button
                  key={piece}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    message.split("\n").includes("• " + piece) || message.length + piece.length + 3 > 2000
                  }
                  onClick={() =>
                    setMessage((old) => [old.trimEnd(), "• " + piece].filter(Boolean).join("\n"))
                  }
                >
                  {piece}
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Relisez la liste dans le message avant de préparer la demande. Les documents bancaires sont
              exclus.
            </p>
          </fieldset>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} />
          Personnaliser la page après vérification
        </label>
        {custom && (
          <div
            className="space-y-3 rounded-xl border-l-4 bg-muted/40 p-3 text-sm"
            style={{ borderColor: palette[color].color }}
          >
            <p>La raison sociale sera visible après saisie du code.</p>
            <section
              aria-label="Aperçu de la page après vérification"
              className="space-y-2 rounded-lg border bg-card p-3 break-words"
            >
              <p className="text-xs font-medium text-muted-foreground">Aperçu après saisie du code</p>
              <p className="rounded px-3 py-2 text-white" style={{ backgroundColor: palette[color].color }}>
                {showLogo && preview?.logo && (
                  <Image
                    src={preview.logo}
                    width={72}
                    height={48}
                    alt=""
                    className="mb-2 rounded bg-white object-contain p-1"
                    unoptimized
                  />
                )}
                {preview?.name ?? "Votre société"}
              </p>
              <p className="font-semibold">
                {title.trim() || (collection ? "Demande de fichiers" : "Votre transfert")}
              </p>
              {message && <p className="whitespace-pre-wrap">{message}</p>}
              {societyId && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading}
                  onClick={async () => {
                    setLoading(true);
                    try {
                      setPreview(await getTransferBrand(societyId, showLogo));
                    } catch {
                      setError("Aperçu de la société indisponible.");
                    } finally {
                      setLoading(false);
                    }
                  }}
                >
                  {loading ? "Chargement…" : "Actualiser l’aperçu de la société"}
                </Button>
              )}
              {contact.trim() && <p className="break-all">{contact.trim()}</p>}
            </section>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} />
              Afficher le logo de la société si disponible
            </label>
            <label className={field}>
              Couleur
              <NativeSelect
                value={color}
                options={Object.entries(palette).map(([value, c]) => ({ value, label: c.name }))}
                onChange={(e) => setColor(e.target.value as keyof typeof palette)}
              />
            </label>
            <label className={field}>
              E-mail de contact facultatif
              <Input
                type="email"
                maxLength={254}
                value={contact}
                onChange={(e) => setContact(e.target.value)}
              />
            </label>
          </div>
        )}
        {!collection && (
          <label className={field}>
            Durée à partir de la préparation
            <NativeSelect
              options={[7, 14, 30]
                .filter((d) => d <= maxDays)
                .map((d) => ({ label: d + " jours", value: String(d) }))}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
          </label>
        )}
        {collection ? (
          <>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button className="w-full">Préparer la demande</Button>
          </>
        ) : (
          <div className="space-y-2 border-t pt-4 text-sm">
            <p>
              {totalFiles} fichier{totalFiles > 1 ? "s" : ""} · {formatFileSize(knownSize)}
              {selected.some((d) => !d.size) ? " + pièces de taille inconnue" : ""}
            </p>
            <progress
              aria-label="Volume sélectionné"
              className="block h-1.5 w-full accent-primary"
              max={maxBytes}
              value={knownSize}
            />
            <p className="text-xs text-muted-foreground">
              Les fichiers seront vérifiés avant diffusion. Confirmez ensuite l’envoi dans le suivi.
            </p>
            {(issue || error) && (
              <p role="alert" className="break-words text-destructive">
                {issue || error}
              </p>
            )}
            <Button disabled={!!issue || !totalFiles} className="w-full">
              Préparer le transfert
            </Button>
          </div>
        )}
      </fieldset>
    </form>
  );
}
