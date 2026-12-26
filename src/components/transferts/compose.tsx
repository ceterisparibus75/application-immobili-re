"use client";
import { useState } from "react";
import Link from "next/link";
import { UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { formatFileSize } from "@/lib/file-size";
import { Textarea } from "@/components/ui/textarea";

import type { createTransfer, getTransferSources } from "@/actions/transfers";
import { accept, addresses, selectionIssue } from "./upload";

type Sources = Awaited<ReturnType<typeof getTransferSources>>;
type Draft = Parameters<typeof createTransfer>[1];
type Props = {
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

export function Compose({ maxDays, maxBytes, sources, room, initialIds, busy, prepare }: Props) {
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(Math.min(14, maxDays));
  const [building, setBuilding] = useState("");
  const [unit, setUnit] = useState("");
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
    if (issue || !totalFiles) return setError(issue || "Sélectionnez au moins un fichier.");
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
        documentIds: ids,
        files: files.map((f) => ({ name: f.name, size: f.size, mime: f.type })),
      },
      files,
    );
  }
  return (
    <form
      className="min-w-0 rounded-2xl border bg-card p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onChange={() => setError("")}
    >
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{room ? "Depuis la dataroom" : "Nouveau transfert"}</h2>
          <span className="text-xs text-muted-foreground">
            50 fichiers · {(maxBytes / 1e9).toLocaleString("fr-FR") + " Go"} maximum
          </span>
        </div>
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
        {!room && (
          <>
            <label
              className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-dashed border-primary/40 bg-muted/40 p-4 text-center text-sm hover:bg-muted focus-within:ring-2 focus-within:ring-primary"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!busy) setFiles([...files, ...e.dataTransfer.files]);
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
                  setFiles([...files, ...Array.from(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
            </label>
            {files.length > 0 && (
              <ul className="max-h-44 divide-y overflow-auto text-sm">
                {files.map((file, i) => (
                  <li className="flex items-center gap-2 py-1" key={i}>
                    <span className="min-w-0 flex-1 break-words">{file.name}</span>
                    <span className="text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      type="button"
                      aria-label={"Retirer " + file.name}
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
        <details open={room || initialIds.length ? true : undefined} className="rounded-lg border p-3 text-sm">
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
            Destinataires
            <Textarea
              required
              rows={2}
              placeholder="Jusqu’à 20 adresses séparées par une virgule"
              value={emails}
              onChange={(e) => setEmails(e.target.value)}
            />
          </label>
        )}
        <label className={field}>
          Message facultatif
          <Textarea maxLength={2000} rows={2} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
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
      </fieldset>
    </form>
  );
}
