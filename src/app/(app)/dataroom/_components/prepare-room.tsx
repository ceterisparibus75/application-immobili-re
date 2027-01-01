"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DOCUMENT_CATEGORIES } from "@/lib/document-categories";
import { roomLeaseInventory, roomProperties, readRoomDocument } from "@/actions/dataroom-preparation";
import { addDocumentsToDataroom, searchDocumentsForDataroom } from "@/actions/dataroom";
import { suggestSection } from "@/lib/dataroom-preparation";
import type { DataroomFull } from "./dataroom-detail";
import { documentFileHref } from "@/lib/document-current-version";

export function PrepareRoom({ societyId, id }: { societyId: string; id: string }) {
  const [pending, start] = useTransition();
  const [properties, setProperties] = useState<Awaited<ReturnType<typeof roomProperties>> | null>(null);
  const [buildings, setBuildings] = useState<string[]>([]);
  const [lots, setLots] = useState<string[]>([]);
  const [driveOnly, setDriveOnly] = useState(false);
  const [category, setCategory] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState<Awaited<ReturnType<typeof searchDocumentsForDataroom>> | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const reset = () => {
    setIds([]);
    setPage(null);
  };
  const run = (task: () => Promise<void>) =>
    start(async () => {
      try {
        await task();
      } catch {
        toast.error("Opération interrompue. Vérifiez la GED avant de réessayer.");
      }
    });
  const find = (cursor: string | null = null) =>
    run(async () => {
      if (from && to && from > to) {
        toast.error("Période incorrecte");
        return;
      }
      const result = await searchDocumentsForDataroom(societyId, id, {
        driveOnly,
        buildingIds: buildings,
        lotIds: lots,
        from,
        to,
        category,
        cursor,
      });
      setPage(result);
      setIds([]);
    });
  const add = async (selected: string[]) => {
    const result = await addDocumentsToDataroom(societyId, id, selected, true);
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    toast.success(result.data?.added + " pièce(s) ajoutée(s) en mode masqué");
    reset();
  };
  const uploadFiles = async (files: File[]) => {
    if (files.length > 20) {
      toast.error("20 fichiers maximum par dépôt");
      return;
    }
    for (const file of files) {
      const form = new FormData();
      form.append("file", file);
      form.append("societyId", societyId);
      const response = await fetch("/api/documents/upload", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) {
        toast.error(file.name + " · " + result.error);
        continue;
      }
      if (result.duplicateDetected) toast.warning("Doublon possible · " + file.name);
      await add([result.document.id]);
    }
  };
  const upload = (files: File[]) => run(() => uploadFiles(files));
  const inventory = () =>
    run(async () => {
      const rows = await roomLeaseInventory(societyId, id, buildings, lots);
      if (!rows.length) {
        toast.error("Aucun bail en cours ou en contentieux avec ce lot principal.");
        return;
      }
      const { leaseInventoryPdf } = await import("@/lib/dataroom-lease-pdf");
      const now = new Date();
      const data = await leaseInventoryPdf(rows, now);
      await uploadFiles([
        new File([new Uint8Array(data)], "Etat-locatif-" + now.toISOString().slice(0, 10) + ".pdf", {
          type: "application/pdf",
        }),
      ]);
    });
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Préparer le dossier</h2>
          <p className="text-muted-foreground">Les nouvelles pièces restent masquées jusqu’à publication.</p>
        </div>
        <Button
          disabled={pending}
          onClick={() =>
            properties ? setProperties(null) : run(async () => setProperties(await roomProperties(societyId, id)))
          }
        >
          {properties ? "Fermer la sélection" : "Sélectionner dans le patrimoine"}
        </Button>
      </div>
      <div className="flex items-center flex-wrap gap-3">
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={pending}
          onClick={() => {
            reset();
            setBuildings([]);
            setLots([]);
            setDriveOnly(true);
            setProperties([]);
          }}
        >
          Sélectionner les imports Drive
        </Button>
        <Link className="underline underline-offset-4" href="/documents/drive">
          Gérer les connexions cloud
        </Link>
        <p className="text-xs text-muted-foreground">
          Les PDF déjà importés dans la GED sont identifiés par le tag Drive.
        </p>
      </div>
      <label
        className="block cursor-pointer rounded-lg border border-dashed p-3 text-center text-muted-foreground hover:bg-muted"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!pending) upload(Array.from(e.dataTransfer.files));
        }}
      >
        {pending ? "Traitement…" : "Déposer ou choisir des fichiers · ajout à la GED et à la dataroom"}
        <input
          className="sr-only"
          type="file"
          multiple
          disabled={pending}
          onChange={(e) => {
            upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </label>
      {properties && (
        <fieldset disabled={pending} className="space-y-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={driveOnly}
              onChange={(e) => {
                reset();
                setDriveOnly(e.target.checked);
              }}
            />
            Pièces marquées Drive uniquement
          </label>
          {properties.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                Immeubles · tous par défaut
                <select
                  multiple
                  className="block w-full rounded border bg-background p-2"
                  value={buildings}
                  onChange={(e) => {
                    reset();
                    setBuildings(Array.from(e.target.selectedOptions, (o) => o.value));
                    setLots([]);
                  }}
                >
                  {properties.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Lots · limite la sélection aux lots choisis
                <select
                  multiple
                  className="block w-full rounded border bg-background p-2"
                  value={lots}
                  onChange={(e) => {
                    reset();
                    setLots(Array.from(e.target.selectedOptions, (o) => o.value));
                  }}
                >
                  {properties
                    .filter((b) => !buildings.length || buildings.includes(b.id))
                    .flatMap((b) =>
                      b.lots.map((l) => (
                        <option key={l.id} value={l.id}>
                          {b.name} · {l.number}
                        </option>
                      )),
                    )}
                </select>
              </label>
            </div>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <select
              className="h-9 max-w-full rounded border bg-background"
              aria-label="Catégorie GED"
              value={category}
              onChange={(e) => {
                reset();
                setCategory(e.target.value);
              }}
            >
              <option value="">Toutes les catégories</option>
              {DOCUMENT_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <label>
              Ajouté du
              <Input
                type="date"
                value={from}
                onChange={(e) => {
                  reset();
                  setFrom(e.target.value);
                }}
              />
            </label>
            <label>
              au
              <Input
                type="date"
                value={to}
                onChange={(e) => {
                  reset();
                  setTo(e.target.value);
                }}
              />
            </label>
            <Button onClick={() => find()}>Rechercher</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted p-3">
            <Button variant="outline" disabled={!buildings.length && !lots.length} onClick={inventory}>
              Générer l’état locatif PDF
            </Button>
            <span className="text-xs">
              Par lot principal sélectionné, sans nom de locataire. État actuel, indépendant des dates de dépôt.
              Ajout masqué dans la dataroom.
            </span>
          </div>
          {page && (
            <>
              <div className="max-h-64 overflow-auto">
                {!page.items.length && <p>Aucune pièce disponible sur cette page.</p>}
                {page.items.map((d) => (
                  <label key={d.id} className="flex gap-2 border-b py-2">
                    <input
                      type="checkbox"
                      checked={ids.includes(d.id)}
                      onChange={(e) => setIds(e.target.checked ? [...ids, d.id] : ids.filter((i) => i !== d.id))}
                    />
                    {d.fileName}
                    <span className="ml-auto text-muted-foreground">{suggestSection(d)}</span>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setIds(page.items.map((d) => d.id))}>
                  Cocher la page
                </Button>
                <Button disabled={!ids.length} onClick={() => run(() => add(ids))}>
                  Ajouter la sélection ({ids.length})
                </Button>
                {page.hasMore && (
                  <Button variant="outline" disabled={!!ids.length} onClick={() => find(page.nextCursor)}>
                    Page suivante
                  </Button>
                )}
              </div>
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}

export function RoomAssistant({
  societyId,
  room,
  doc,
  move,
}: {
  societyId: string;
  room: DataroomFull;
  doc: DataroomFull["documents"][number]["document"];
  move: (s: string) => void;
}) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [folder, setFolder] = useState("");
  const [pending, start] = useTransition();
  function ask(mode: "ocr" | "ask" | "privacy" | "classify") {
    start(async () => {
      setAnswer("");
      setFolder("");
      try {
        const result = await readRoomDocument(societyId, room.id, doc.id, mode, question);
        if (result.error) {
          if (mode === "ocr") setAnswer(result.error);
          toast.error(result.error);
          return;
        }
        setAnswer(result.answer ?? "");
        if (mode === "classify" && result.answer && result.answer.length <= 120) setFolder(result.answer.trim());
      } catch {
        const message = mode === "ocr"
          ? "Lecture interrompue. Vérifiez le texte de la pièce dans Documents avant toute nouvelle tentative."
          : "Lecture interrompue. Réessayez plus tard.";
        if (mode === "ocr") setAnswer(message);
        toast.error(message);
      }
    });
  }
  return (
    <div className="grid gap-4 text-sm lg:grid-cols-2">
      <div>
        {doc.mimeType === "application/pdf" && doc.storagePath ? (
          <iframe className="h-[55vh] w-full rounded border" title={doc.fileName} src={documentFileHref(doc)} />
        ) : (
          <a className="underline" target="_blank" rel="noopener noreferrer" href={documentFileHref(doc)}>
            Ouvrir la pièce
          </a>
        )}
      </div>
      <div className="space-y-3">
        <p>
          Chaque action envoie cette pièce au service IA de la GED et consomme une unité du quota. Vérifiez les
          réponses. Aucun masquage automatique.
        </p>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["ocr", "Indexer le scan (OCR)"],
              ["privacy", "Éléments à anonymiser"],
              ["classify", "Suggérer un dossier"],
            ] as const
          ).map(([m, label]) => (
            <Button key={m} variant="outline" size="sm" disabled={pending} onClick={() => ask(m)}>
              {label}
            </Button>
          ))}
        </div>
        <Input
          placeholder="Que prévoit ce document ?"
          maxLength={2000}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <Button disabled={pending || !question.trim()} onClick={() => ask("ask")}>
          Interroger cette pièce
        </Button>
        <p className="max-h-72 overflow-auto whitespace-pre-wrap break-words" role="status">
          {pending ? "Analyse en cours…" : answer}
        </p>
        {folder && <Button onClick={() => move(folder)}>Appliquer ce classement</Button>}
      </div>
    </div>
  );
}
