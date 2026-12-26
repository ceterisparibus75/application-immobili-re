"use client";
import { useState, useTransition } from "react";
import { Folder, FolderOpen, FolderUp, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addDocumentsToDataroom } from "@/actions/dataroom";
import { folderDocuments } from "@/actions/dataroom-vision";
import { batchRoomDocuments } from "@/actions/dataroom-preparation";
import { collectDrop, relativeName, selectLocalFiles, type FolderSelection } from "@/lib/folder-import";
import { folderCounts, localFolder, roomFolder } from "@/lib/dataroom-folders";
type Props = { societyId: string; dataroomId: string };
const dragged = "application/x-mygestia-document";
type Row = Awaited<ReturnType<typeof folderDocuments>>[number];

export function FolderTree({ societyId, dataroomId }: Props) {
  const [pending, start] = useTransition();
  const [rows, setRows] = useState<Row[]>();
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState("");
  const [active, setActive] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [queue, setQueue] = useState<File[]>([]);
  const [ready, setReady] = useState("");
  const [message, setMessage] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const filtered = (rows ?? []).filter(
    (r) =>
      (!active || r.section === active || r.section.startsWith(active + "/")) &&
      r.name.toLowerCase().includes(filter.toLowerCase()),
  );
  async function refresh() {
    setRows(await folderDocuments(societyId, dataroomId));
    setIds([]);
    setActive("");
    setTarget("");
  }
  function run(task: () => Promise<void>) {
    if (pending) return;
    setMessage("");
    start(async () => {
      try {
        await task();
      } catch {
        setMessage("Opération non confirmée. Vérifiez la GED et actualisez le dossier avant de recommencer.");
      }
    });
  }
  function move() {
    const section = roomFolder(target);
    if (!section || !ids.length) return;
    run(async () => {
      await batchRoomDocuments(societyId, dataroomId, { kind: "move", section, ids, prepareHidden: true });
      await refresh();
      setMessage(ids.length + " pièce(s) déplacée(s) et masquée(s). Vérifiez les droits avant publication.");
    });
  }
  function stage(selection: FolderSelection) {
    const ignored = [...selection.ignored];
    const accepted = selection.files.filter((f) => {
      const path = relativeName(f);
      if (!localFolder(path) || f.size > 4000000) {
        ignored.push(path);
        return false;
      }
      return true;
    });
    setIssues(ignored);
    setQueue(accepted.length > 100 ? [] : accepted);
    setMessage(
      accepted.length > 100
        ? "Plus de 100 fichiers. Divisez le dossier."
        : accepted.length + " fichier(s) en attente de confirmation.",
    );
  }
  async function upload() {
    const list = [...queue];
    setQueue([]);
    let n = 0;
    const failures = [...issues];
    for (const [index, file] of list.entries()) {
      const name = relativeName(file);
      setReady("Import " + (index + 1) + " / " + list.length + " · " + name);
      const form = new FormData();
      form.append("file", file);
      form.append("societyId", societyId);
      try {
        const response = await fetch("/api/documents/upload", { method: "POST", body: form });
        if (!response.ok) {
          failures.push(name + " · dépôt refusé");
          continue;
        }
        const result = await response.json();
        if (result.duplicateDetected) failures.push(name + " · doublon possible dans la GED");
        const added = await addDocumentsToDataroom(
          societyId,
          dataroomId,
          [result.document.id],
          true,
          localFolder(name)!,
        );
        if (!added.success || !added.data?.added)
          failures.push(name + " · dans la GED, ajout au dossier non confirmé");
        else n++;
      } catch {
        failures.push(name + " · vérifiez la GED avant toute reprise");
      }
    }
    setReady("");
    setIssues(failures);
    await refresh();
    setMessage(n + " pièce(s) ajoutée(s) en mode masqué.");
  }
  return (
    <div className="space-y-3 rounded-xl border p-4 text-sm">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h3 className="font-semibold">Arborescence et import de dossiers</h3>
        <Button size="sm" type="button" disabled={pending} variant="outline" onClick={() => run(refresh)}>
          {rows ? "Actualiser" : "Organiser les dossiers"}
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {rows && (
        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <div className="grid md:grid-cols-[minmax(12rem,1fr)_2fr] gap-3">
            <div className="overflow-auto max-h-72 rounded-lg border p-2">
              <button className="block p-1 font-semibold" type="button" onClick={() => setActive("")}>
                Tout le dossier ({rows.length})
              </button>
              {folderCounts(rows).map(([folder, count]) => {
                const Icon = active === folder ? FolderOpen : Folder;
                return (
                  <button
                    type="button"
                    key={folder}
                    className="flex w-full items-center gap-1 rounded py-1 px-2 text-left hover:bg-accent aria-pressed:bg-muted"
                    aria-pressed={active === folder}
                    style={{ paddingLeft: 8 + Math.min(5, folder.split("/").length - 1) * 14 }}
                    title={folder}
                    onClick={() => setActive(folder)}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes(dragged)) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = e.dataTransfer.getData(dragged);
                      if (pending || !rows.some((r) => r.id === id)) return;
                      if (!ids.includes(id)) setIds([id]);
                      setTarget(folder);
                      setMessage("Vérifiez la sélection puis confirmez le déplacement.");
                    }}
                  >
                    <Icon className="size-4 shrink-0 text-amber-600" />
                    <span className="truncate">{folder.split("/").at(-1)}</span>
                    <span className="text-muted-foreground ml-auto">{count}</span>
                  </button>
                );
              })}
            </div>
            <div className="space-y-2 min-w-0">
              <Input
                aria-label="Filtrer les fichiers"
                placeholder="Rechercher dans ce dossier"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <div className="max-h-60 overflow-auto divide-y">
                {filtered.map((r) => (
                  <label
                    key={r.id}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData(dragged, r.id)}
                    className="flex gap-2 items-center py-2 cursor-grab"
                  >
                    <GripVertical className="size-4 text-muted-foreground" />
                    <input
                      type="checkbox"
                      checked={ids.includes(r.id)}
                      disabled={ids.length >= 100 && !ids.includes(r.id)}
                      onChange={(e) => setIds(e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id))}
                    />
                    <span className="truncate" title={r.section + " / " + r.name}>
                      {r.name}
                    </span>
                    {r.hidden && <span className="text-xs text-muted-foreground">Masquée</span>}
                  </label>
                ))}
                {!filtered.length && <p className="p-3 text-muted-foreground">Aucun document.</p>}
              </div>
            </div>
          </div>
          <p className="text-muted-foreground">
            Glissez une pièce vers un dossier ou sélectionnez des pièces et saisissez le chemin de destination. Les
            pièces déplacées seront masquées.
          </p>
          <div className="flex gap-2 flex-wrap">
            <Input
              className="flex-1 min-w-40"
              aria-label="Dossier de destination"
              placeholder="Ex. Baux / Commerce"
              maxLength={120}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
            <Button type="button" variant="outline" disabled={!ids.length} onClick={() => setIds([])}>
              Désélectionner
            </Button>
            <Button type="button" disabled={!ids.length || !roomFolder(target)} onClick={move}>
              Déplacer et masquer ({ids.length})
            </Button>
          </div>
          <label
            className="flex items-center gap-3 p-4 rounded-lg border border-dashed cursor-pointer hover:bg-muted"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!pending && e.dataTransfer.types.includes("Files")) {
                const selection = collectDrop(e.dataTransfer, false);
                run(async () => stage(await selection));
              }
            }}
          >
            <FolderUp className="size-5 shrink-0" />
            <span>
              Choisir ou déposer un dossier local · 100 fichiers de 4 Mo maximum chacun
              <br />
              <span className="text-muted-foreground">
                Les sous-dossiers sont conservés dans la dataroom. Les pièces sont déposées dans la GED puis
                ajoutées en mode masqué.
              </span>
            </span>
            <input
              type="file"
              multiple
              {...{ webkitdirectory: "" }}
              className="sr-only"
              onChange={(e) => {
                stage(selectLocalFiles(Array.from(e.target.files ?? []), false));
                e.target.value = "";
              }}
            />
          </label>
          {queue.length > 0 && (
            <>
              <ul className="max-h-32 overflow-auto text-xs">
                {queue.map((f, i) => (
                  <li className="break-all" key={i}>
                    {relativeName(f)}
                  </li>
                ))}
              </ul>
              <div className="flex gap-2">
                <Button type="button" onClick={() => run(upload)}>
                  Importer {queue.length} fichier(s)
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setQueue([]);
                    setIssues([]);
                    setMessage("");
                  }}
                >
                  Annuler
                </Button>
              </div>
            </>
          )}
          {ready && (
            <p role="status" className="break-all">
              {ready}
            </p>
          )}
          {issues.length > 0 && (
            <details>
              <summary>Fichiers ignorés ou à vérifier ({issues.length})</summary>
              <ul className="max-h-48 overflow-auto">
                {issues.map((s, i) => (
                  <li className="break-all" key={i}>
                    {s}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </fieldset>
      )}
    </div>
  );
}
