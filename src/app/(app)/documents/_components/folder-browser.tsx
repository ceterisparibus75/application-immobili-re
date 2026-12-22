"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight, Folder, FolderOpen, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { collectDrop, queueDrop } from "@/lib/folder-import";
import { cn } from "@/lib/utils";

export type Branch = {
  label: string;
  path: string;
  children: Map<string, Branch>;
  count: number;
};

export function buildFolders(paths: string[][]) {
  const root: Branch = { label: "Documents", path: "", count: paths.length, children: new Map() };
  const lookup = new Map([["", root]]);
  for (const parts of paths) {
    let current = root;
    for (const label of parts) {
      const path = current.path + "/" + encodeURIComponent(label);
      let child = current.children.get(label);
      if (!child) {
        child = { label, path, count: 0, children: new Map() };
        current.children.set(label, child);
        lookup.set(path, child);
      }
      child.count++;
      current = child;
    }
  }
  return lookup;
}

export function childrenOf(node: Branch) {
  return [...node.children.values()].sort((a, b) => a.label.localeCompare(b.label, "fr", { numeric: true }));
}

export function FolderTree({ node, active, go }: { node: Branch; active: string; go: (path: string) => void }) {
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? (active === node.path || active.startsWith(node.path + "/"));
  return <div>
    <div className={cn("flex items-center rounded-md text-sm hover:bg-muted", active === node.path && "bg-primary/10 font-medium text-primary")}>
      {node.children.size ? <button className="p-1" aria-expanded={open} aria-label={`Déplier ou replier ${node.label}`} onClick={() => setExpanded(!open)}>
        <ChevronRight className={cn("h-3 w-3", open && "rotate-90")} /></button> : <span className="w-5" />}
      <button className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 text-left" title={node.label}
        aria-current={active === node.path ? "location" : undefined} onClick={() => { setExpanded(true); go(node.path); }}>
        {open ? <FolderOpen className="h-4 w-4 shrink-0 text-amber-600" /> : <Folder className="h-4 w-4 shrink-0 fill-amber-200 text-amber-600" />}
        <span className="flex-1 truncate">{node.label}</span><span className="text-xs text-muted-foreground">{node.count}</span>
      </button>
    </div>
    {open && <div className="ml-3 border-l pl-1">{childrenOf(node).map(child =>
      <FolderTree key={child.path} node={child} active={active} go={go} />)}</div>}
  </div>;
}

export function FolderBar({ node, go, canBack, canForward, move }: {
  node: Branch; go: (path: string) => void; canBack: boolean; canForward: boolean; move: (step: number) => void;
}) {
  const parts = node.path.split("/");
  return <nav aria-label="Chemin du dossier" className="flex items-center gap-1 border-b bg-muted/20 px-3 py-2 text-sm">
    <Button size="icon" variant="ghost" aria-label="Précédent" disabled={!canBack} onClick={() => move(-1)}><ArrowLeft className="h-4 w-4" /></Button>
    <Button size="icon" variant="ghost" aria-label="Suivant" disabled={!canForward} onClick={() => move(1)}><ArrowRight className="h-4 w-4" /></Button>
    <Button size="icon" variant="ghost" aria-label="Dossier parent" disabled={!node.path} onClick={() => go(parts.slice(0, -1).join("/"))}><ArrowUp className="h-4 w-4" /></Button>
    <div className="flex flex-1 flex-wrap items-center rounded-md border bg-background px-2">
      {parts.map((p, i) => <button key={i} className="flex max-w-full items-center gap-1 rounded px-1 py-1.5 hover:bg-muted"
        onClick={() => go(parts.slice(0, i + 1).join("/"))}>
        {i > 0 && <ChevronRight className="h-3 w-3 shrink-0" />}<span className="truncate">{i ? decodeURIComponent(p) : "Documents"}</span>
      </button>)}
    </div>
  </nav>;
}

export function ExplorerDrop({ canLeave, societyId, tenantId, children }: {
  canLeave: () => boolean; societyId: string; tenantId?: string; children: React.ReactNode;
}) {
  const router = useRouter();
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div className={cn("flex min-h-0 flex-1 flex-col", over && "ring-2 ring-inset ring-primary bg-primary/5")}
    onDragOver={e => { e.preventDefault(); setOver(true); }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
    onDrop={async e => {
      e.preventDefault();
      setOver(false);
      if (busy) return;
      const warning = "Enregistrez ou fermez la fiche en cours avant de déposer un dossier.";
      if (!canLeave()) { setError(warning); return; }
      setBusy(true);
      setError("");
      try {
        const selection = await collectDrop(e.dataTransfer, false);
        if (!selection.files.length) { setError("Aucun fichier compatible. Essayez « Choisir un dossier » dans Ajouter un document."); return; }
        if (!canLeave()) { setError(warning); return; }
        const params = new URLSearchParams({ drop: queueDrop(societyId, selection) });
        if (tenantId) params.set("tenantId", tenantId);
        router.push("/documents/nouveau?" + params);
      } catch { setError("Lecture impossible. Utilisez le sélecteur de dossier."); }
      finally { setBusy(false); }
    }}>
    {children}
    <div className="flex items-center gap-2 border-t px-4 py-2 text-xs text-muted-foreground" role="status">
      <Upload className="h-4 w-4" />{error || (busy ? "Lecture des dossiers…" : "Déposez des fichiers ou dossiers ici, puis vérifiez leur classement avant l’import.")}
    </div>
  </div>;
}
