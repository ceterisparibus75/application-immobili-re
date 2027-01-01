"use client";

import { readActiveSocietyCookie } from "@/lib/active-society-cookie";
import { VersionReview } from "./version-review";
import { classificationIssue } from "@/lib/document-classification";
import { quotedCsvText } from "@/lib/export-csv";

function PlainArea({ children }: { children: React.ReactNode }) { return <>{children}</>; }
import { documentFolders } from "@/lib/document-folders";
import { buildFolders, childrenOf, ExplorerDrop, FolderBar, FolderTree } from "./folder-browser";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import Link from "next/link";
import { cn, formatCurrency } from "@/lib/utils";
import {
  FileText, FileSpreadsheet, FileArchive, FileImage, File, Grid3X3,
  Search, X, Loader2, Tag, Clock, AlertTriangle,
  FolderOpen, Building2, List, ArrowUpDown, ArrowUp, ArrowDown,
  Download, Trash2, FileDown, Maximize2, Database, Save,
  History, Upload, Sparkles,
} from "lucide-react";
import { DOCUMENT_CATEGORIES, DOCUMENT_CATEGORY_GROUPS, TENANT_INSURANCE_HINT } from "@/lib/document-categories";
import { reloadDocuments, updateDocument, deleteDocument, bulkUpdateCategory } from "@/actions/document";
import { addDocumentToDataroom, addDocumentsToDataroom } from "@/actions/dataroom";
import { PortalShare } from "./portal-share";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { AiBadge } from "./ai-badge";
import { AiReadingError } from "./ai-reading-error";
import { aiReadingErrorLabel, isAiReadingStalled } from "@/lib/document-ai-retry";
import { DocumentChat } from "./document-chat";
import { currentDocumentAiReading, currentDocumentFile, documentFileHref, latestDocumentAiReading } from "@/lib/document-current-version";
import { Checkbox } from "@/components/ui/checkbox";
import { formatFileSize } from "@/lib/file-size";

// ─── Types ─────────────────────────────────────────────────────────────────────────────────
type DocumentVersion = {
  id: string;
  fileName: string;
  versionNumber: number;
  createdAt: Date | string;
  fileUrl: string;
  storagePath: string | null;
  mimeType?: string | null;
  aiSummary?: string | null;
  aiTags?: string[];
  aiStatus?: string | null;
  aiRetryCount?: number;
  fileSize?: number | null;
};

type DocumentItem = {
  linkedCharges?: { id: string; description: string; amount: number; building: { name: string } }[];
  id: string;
  fileName: string;
  fileUrl: string;
  fileSize: number | null;
  mimeType: string | null;
  category: string | null;
  description: string | null;
  expiresAt: Date | null;
  storagePath: string | null;
  aiSummary: string | null;
  aiTags: string[];
  aiStatus: string | null;
  /** Lectures IA échouées d'affilée (src/lib/document-ai-retry.ts). */
  aiRetryCount?: number;
  aiAnalyzedAt: Date | null;
  buildingId: string | null;
  lotId: string | null;
  leaseId: string | null;
  tenantId: string | null;
  createdAt: Date;
  syndicEvidence?: { kind: string } | null;
  userTags: string[];
  versionOf: string | null;
  versionNumber: number;
  versions: DocumentVersion[];
  // fullText et aiMetadata ne sont plus envoyés à la page (recherche sur serveur, 16/12/2026).
  aiCategory?: string | null;
  building: { id: string; name: string; city: string } | null;
  lot: { id: string; number: string; building: { name: string } | null } | null;
  lease: {
    id: string;
    lot: { number: string; building: { name: string } | null } | null;
    tenant: { firstName: string | null; lastName: string | null; companyName: string | null; entityType: string } | null;
  } | null;
  tenant: { id: string; firstName: string | null; lastName: string | null; companyName: string | null; entityType: string } | null;
};
/** `quiet` : relecture de fond (suivi d'une lecture IA), échec signalé par l'appelant. */
type RefreshOptions = { quiet?: boolean };
type SortKey = "fileName" | "fileSize" | "expiresAt" | "createdAt";
type ExpirationFilter = "all" | "expired" | "expiring";

// ─── Helpers ─────────────────────────────────────────────────────────────────
function getCategoryLabel(cat: string | null): string {
  return DOCUMENT_CATEGORIES.find((c) => c.value === cat)?.label ?? "Autre";
}
function getBuildingKey(doc: DocumentItem): string | null {
  const name = getBuildingLabel(doc);
  return name || null;
}
function getBuildingLabel(doc: DocumentItem): string {
  if (doc.building) return doc.building.name;
  if (doc.lot?.building) return doc.lot.building.name;
  if (doc.lease?.lot?.building) return doc.lease.lot.building.name;
  return "";
}
function getTenantLabel(docOrTenant: DocumentItem | { firstName?: string | null; lastName?: string | null; companyName?: string | null; entityType?: string } | null): string | null {
  if (!docOrTenant) return null;
  const t = "tenant" in docOrTenant ? (docOrTenant.tenant ?? docOrTenant.lease?.tenant ?? null) : docOrTenant;
  if (!t) return null;
  return (t.entityType === "PERSONNE_MORALE" || t.entityType == null)
    ? (t.companyName ?? "Locataire")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || null;
}
function isExpired(d: Date | null): boolean { return d ? new Date(d).getTime() < Date.now() : false; }
function isExpiringSoon(d: Date | null): boolean {
  if (!d) return false;
  const diff = new Date(d).getTime() - Date.now();
  return diff > 0 && diff < 60 * 24 * 3600 * 1000;
}
function FileTypeIcon({ mimeType, fileName, className }: { mimeType: string | null; fileName?: string; className?: string }) {
  const ext = fileName?.split(".").pop()?.toLowerCase();
  if (mimeType === "application/pdf" || ext === "pdf")
    return <FileText className={cn("text-danger", className)} />;
  if (mimeType?.startsWith("image/"))
    return <FileImage className={cn("text-highlight", className)} />;
  if (mimeType?.includes("word") || ext === "doc" || ext === "docx")
    return <FileText className={cn("text-info", className)} />;
  if (mimeType?.includes("excel") || mimeType?.includes("spreadsheet") || ext === "xls" || ext === "xlsx")
    return <FileSpreadsheet className={cn("text-success", className)} />;
  if (mimeType?.includes("zip") || ext === "zip" || ext === "rar" || ext === "7z")
    return <FileArchive className={cn("text-warning", className)} />;
  return <File className={cn("text-muted-foreground dark:text-foreground", className)} />;
}

const _BLUE = "bg-info-soft text-info border border-info-border";
const _GREEN = "bg-success-soft text-success border border-success-border";
const _AMBER = "bg-warning-soft text-warning border border-warning-border";
const _CYAN = "bg-[var(--color-brand-light)] text-[var(--color-brand-cyan)] border border-[var(--color-brand-cyan)]/25";
const _PURPLE = "bg-highlight-soft text-highlight border border-highlight-border";
const _GRAY = "bg-muted text-muted-foreground border border-border";
const CATEGORY_BADGE: Record<string, string> = {
  // Location
  bail: _BLUE, avenant: _BLUE, etat_des_lieux: _BLUE, quittance: _BLUE,
  // Patrimoine
  titre_propriete: _GREEN, acte_acquisition: _GREEN, plan: _GREEN,
  diagnostic: _GREEN, permis_construire: _GREEN, autorisation_travaux: _GREEN,
  // Juridique société
  statuts: _PURPLE, pv_ag: _PURPLE, kbis: _PURPLE, mandat_gestion: _PURPLE, reglement_copro: _PURPLE,
  // Financier
  comptes_annuels: _AMBER, liasse_fiscale: _AMBER, budget: _AMBER, expertise: _AMBER, facture: _AMBER,
  facture_sinistre: _AMBER, constat_sinistre: _BLUE, courrier_assureur: _CYAN, courrier_expert: _CYAN,
  justificatif_charges: _AMBER, decompte_charges: _AMBER, emprunt: _AMBER,
  // Assurance
  assurance: _GREEN, police_assurance: _GREEN, attestation_decennale: _GREEN,
  // Administratif
  courrier: _CYAN, contrat: _CYAN, autre: _GRAY,
};

const CATEGORIES_OPTIONS = DOCUMENT_CATEGORIES.map(c => ({ value: c.value, label: c.label }));

function findDocumentById(documents: DocumentItem[], documentId?: string): DocumentItem | null {
  if (!documentId) return null;
  return documents.find((doc) => doc.id === documentId) ?? null;
}

// ─── Tree Sidebar ─────────────────────────────────────────────────────────────
// Map from theme group name -> set of category values (used for filtering)
const THEME_CATEGORY_MAP: Record<string, Set<string>> = Object.fromEntries(
  DOCUMENT_CATEGORY_GROUPS.map(g => [g.group, new Set(g.items.map(i => i.value))])
);

type TreeData = {
  total: number;
  buildings: { key: string; name: string; count: number }[];
  themes: { key: string; name: string; count: number }[];
  generalCount: number;
  expiredCount: number;
  expiringCount: number;
  allTags: { tag: string; count: number }[];
};

function buildTree(documents: DocumentItem[]): TreeData {
  const map = new Map<string, { name: string; count: number }>();
  let generalCount = 0;
  let expiredCount = 0;
  let expiringCount = 0;
  const tagMap = new Map<string, number>();
  for (const doc of documents) {
    const key = getBuildingKey(doc);
    if (key) {
      if (!map.has(key)) map.set(key, { name: getBuildingLabel(doc), count: 0 });
      map.get(key)!.count++;
    } else { generalCount++; }
    if (isExpired(doc.expiresAt)) expiredCount++;
    else if (isExpiringSoon(doc.expiresAt)) expiringCount++;
    for (const tag of (doc.userTags ?? [])) { tagMap.set(tag, (tagMap.get(tag) ?? 0) + 1); }
  }
  const buildings = Array.from(map.entries())
    .map(([key, { name, count }]) => ({ key, name, count }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const allTags = Array.from(tagMap.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);

  const themeCountMap = new Map<string, number>();
  for (const doc of documents) {
    const cat = doc.category ?? "autre";
    for (const group of DOCUMENT_CATEGORY_GROUPS) {
      if (group.items.some(i => i.value === cat)) {
        themeCountMap.set(group.group, (themeCountMap.get(group.group) ?? 0) + 1);
        break;
      }
    }
  }
  const themes = DOCUMENT_CATEGORY_GROUPS
    .filter(g => themeCountMap.has(g.group))
    .map(g => ({ key: g.group, name: g.group, count: themeCountMap.get(g.group) ?? 0 }));

  return { total: documents.length, buildings, themes, generalCount, expiredCount, expiringCount, allTags };
}

const THEME_ICONS: Record<string, React.ReactNode> = {
  "Patrimoine": <Building2 className="h-4 w-4 shrink-0" />,
  "Location": <FolderOpen className="h-4 w-4 shrink-0" />,
  "Juridique société": <FileText className="h-4 w-4 shrink-0" />,
  "Financier": <Database className="h-4 w-4 shrink-0" />,
  "Assurance": <AlertTriangle className="h-4 w-4 shrink-0" />,
  "Administratif": <FolderOpen className="h-4 w-4 shrink-0" />,
};

// ─── Column resize ────────────────────────────────────────────────────────────
type ColKey = "name" | "category" | "building" | "size" | "expires" | "added";
const DEFAULT_COL_WIDTHS: Record<ColKey, number> = { name: 260, category: 140, building: 160, size: 80, expires: 120, added: 90 };

function useColResize() {
  const [widths, setWidths] = useState<Record<ColKey, number>>(DEFAULT_COL_WIDTHS);
  const drag = useRef<{ key: ColKey; x0: number; w0: number } | null>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!drag.current) return;
      const delta = e.clientX - drag.current.x0;
      const key = drag.current.key;
      setWidths(prev => ({ ...prev, [key]: Math.max(60, drag.current!.w0 + delta) }));
    };
    const onUp = () => { drag.current = null; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);
  const startResize = (key: ColKey, e: React.MouseEvent) => {
    e.preventDefault();
    drag.current = { key, x0: e.clientX, w0: widths[key] };
  };
  return { widths, startResize };
}

function ResizeHandle({ onMouseDown }: { onMouseDown: (e: React.MouseEvent) => void }) {
  return (
    <div
      onMouseDown={onMouseDown}
      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize z-10 hover:bg-info/60 active:bg-info/80 transition-colors"
    />
  );
}

function TreeSidebar({ tree, selected, onSelect, selectedTheme, onThemeSelect, expirationFilter, onExpirationFilter, tagFilter, onTagFilter }: {
  tree: TreeData; selected: string; onSelect: (key: string) => void;
  selectedTheme: string; onThemeSelect: (key: string) => void;
  expirationFilter: ExpirationFilter; onExpirationFilter: (f: ExpirationFilter) => void;
  tagFilter: string; onTagFilter: (t: string) => void;
}) {
  const [groupMode, setGroupMode] = useState<"building" | "theme">("building");
  const item = (key: string, label: string, count: number, icon: React.ReactNode) => (
    <button key={key} onClick={() => onSelect(key)}
      className={cn(
        "w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm text-left transition-colors",
        selected === key
          ? "bg-accent text-[var(--color-brand-deep)] font-medium border-l-[3px] border-l-[var(--color-brand-blue)]"
          : "hover:bg-muted/50 text-muted-foreground hover:text-[var(--color-brand-deep)]"
      )}
    >
      {icon}
      <span className="flex-1 text-sm truncate">{label}</span>
      <span className={cn("text-xs tabular-nums", selected === key ? "text-[var(--color-brand-blue)]" : "text-muted-foreground")}>
        {count}
      </span>
    </button>
  );
  return (
    <nav className="p-1.5 space-y-0.5">
      <div className="flex rounded-lg border border-border overflow-hidden mb-1">
        <button onClick={() => setGroupMode("building")}
          className={cn("flex-1 text-xs py-1 font-medium transition-colors",
            groupMode === "building" ? "bg-[var(--color-brand-blue)] text-white" : "text-muted-foreground hover:bg-muted")}>
          Immeubles
        </button>
        <button onClick={() => setGroupMode("theme")}
          className={cn("flex-1 text-xs py-1 font-medium transition-colors",
            groupMode === "theme" ? "bg-[var(--color-brand-blue)] text-white" : "text-muted-foreground hover:bg-muted")}>
          Thèmes
        </button>
      </div>
      {item("all", "Tous les documents", tree.total, <FolderOpen className="h-4 w-4 shrink-0" />)}
      {groupMode === "building" && tree.buildings.length > 0 && (
        <div className="pt-2">
          <p className="px-2.5 py-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Immeubles</p>
          {tree.buildings.map((b) => item(b.key, b.name, b.count, <Building2 className="h-4 w-4 shrink-0" />))}
        </div>
      )}
      {groupMode === "building" && tree.generalCount > 0 && (
        <div className="pt-2">
          {item("general", "Général", tree.generalCount, <FolderOpen className="h-4 w-4 shrink-0" />)}
        </div>
      )}
      {groupMode === "theme" && tree.themes.length > 0 && (
        <div className="pt-2">
          <p className="px-2.5 py-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Thèmes</p>
          {tree.themes.map((t) => (
            <button key={t.key} onClick={() => onThemeSelect(selectedTheme === t.key ? "all" : t.key)}
              className={cn(
                "w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm text-left transition-colors",
                selectedTheme === t.key
                  ? "bg-accent text-[var(--color-brand-deep)] font-medium border-l-[3px] border-l-[var(--color-brand-blue)]"
                  : "hover:bg-muted/50 text-muted-foreground hover:text-[var(--color-brand-deep)]"
              )}>
              {THEME_ICONS[t.key] ?? <FolderOpen className="h-4 w-4 shrink-0" />}
              <span className="flex-1 text-sm">{t.name}</span>
              <span className={cn("text-xs tabular-nums", selectedTheme === t.key ? "text-[var(--color-brand-blue)]" : "text-muted-foreground")}>{t.count}</span>
            </button>
          ))}
        </div>
      )}

      {(tree.expiredCount > 0 || tree.expiringCount > 0) && (
        <div className="pt-2">
          <p className="px-2.5 py-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Expiration</p>
          {tree.expiredCount > 0 && (
            <button onClick={() => onExpirationFilter(expirationFilter === "expired" ? "all" : "expired")}
              className={cn("w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm text-left transition-colors",
                expirationFilter === "expired"
                  ? "bg-danger-soft text-danger font-medium border-l-[3px] border-l-danger"
                  : "hover:bg-muted/50 text-muted-foreground hover:text-danger")}>
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span className="flex-1">Expires</span>
              <span className="text-xs tabular-nums text-danger">{tree.expiredCount}</span>
            </button>
          )}
          {tree.expiringCount > 0 && (
            <button onClick={() => onExpirationFilter(expirationFilter === "expiring" ? "all" : "expiring")}
              className={cn("w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm text-left transition-colors",
                expirationFilter === "expiring"
                  ? "bg-warning-soft text-warning font-medium border-l-[3px] border-l-warning"
                  : "hover:bg-muted/50 text-muted-foreground hover:text-warning")}>
              <Clock className="h-4 w-4 shrink-0" />
              <span className="flex-1">Expirent bientot</span>
              <span className="text-xs tabular-nums text-warning">{tree.expiringCount}</span>
            </button>
          )}
        </div>
      )}
      {tree.allTags.length > 0 && (
        <div className="pt-2">
          <p className="px-2.5 py-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Tags</p>
          <div className="flex flex-wrap gap-1 px-2 py-1">
            {tree.allTags.slice(0, 12).map(({ tag, count }) => (
              <button key={tag} onClick={() => onTagFilter(tagFilter === tag ? "" : tag)}
                className={cn("text-xs px-1.5 py-0.5 rounded-full border transition-colors",
                  tagFilter === tag
                    ? "bg-[var(--color-brand-blue)] text-white border-[var(--color-brand-blue)]"
                    : "bg-background text-muted-foreground border-border hover:border-[var(--color-brand-blue)]/50")}>
                {tag} <span className="opacity-60">{count}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </nav>
  );
}

function SortHeader({ label, sortKey, current, dir, onSort }: {
  label: string; sortKey: SortKey; current: SortKey;
  dir: "asc" | "desc"; onSort: (k: SortKey) => void;
}) {
  const active = current === sortKey;
  return (
    <button onClick={() => onSort(sortKey)}
      className={cn("flex items-center gap-1 text-xs font-medium hover:text-foreground transition-colors",
        active ? "text-foreground" : "text-muted-foreground")}>
      {label}
      {active ? (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)
        : <ArrowUpDown className="h-3 w-3 opacity-40" />}
    </button>
  );
}

/**
 * Clic dans la zone de la case (A549) : la case gère elle-même son clic
 * (`onCheckedChange`, valeur reçue) ; la zone autour ne fait que l'imiter. Avant,
 * le clic sur la case passait aussi par la zone et inversait deux fois la sélection.
 */
function selectionZoneClick(e: React.MouseEvent, selected: boolean, onChange: (checked: boolean) => void) {
  e.stopPropagation();
  if ((e.target as HTMLElement).closest('[role="checkbox"]')) return;
  onChange(!selected);
}

function DocumentKind({ doc }: { doc: DocumentItem }) {
  const issue = classificationIssue(doc);
  return (<>
    {issue && <span className="block text-xs font-medium text-warning" title={issue}>Classement à vérifier</span>}
    <span className={cn("inline-block max-w-full rounded-md px-2 py-1 text-xs leading-4 break-words", CATEGORY_BADGE[doc.category ?? "autre"] ?? CATEGORY_BADGE.autre)}>
      {getCategoryLabel(doc.category)}
    </span></>
  );
}

function DocumentTags({ doc }: { doc: DocumentItem }) {
  const tags = (doc.userTags ?? []).filter(tag => !/^loan:/.test(tag));
  if (!tags.length) return null;
  return (
    <p className="mt-1 truncate text-xs text-muted-foreground" title={tags.join(" · ")}>
      {tags.join(" · ")}
    </p>
  );
}

function FileRow({ doc, selected, onSelect, onOpen }: {
  doc: DocumentItem; selected: boolean;
  onSelect: (id: string, checked: boolean) => void; onOpen: (doc: DocumentItem) => void;
}) {
  const exp = isExpired(doc.expiresAt);
  const soon = isExpiringSoon(doc.expiresAt);
  return (
    <tr className={cn("border-b last:border-0 hover:bg-muted/40 transition-colors cursor-pointer text-sm",
      selected && "bg-info-soft/60")} onClick={() => onOpen(doc)}>
      <td className="w-8 px-3 py-2.5" onClick={e => selectionZoneClick(e, selected, checked => onSelect(doc.id, checked))}>
        <Checkbox checked={selected} aria-label={`Sélectionner ${doc.fileName}`} onCheckedChange={checked => onSelect(doc.id, checked === true)} />
      </td>
      <td className="py-2.5 pr-3">
        <div className="flex items-center gap-2">
          <FileTypeIcon mimeType={doc.mimeType} className="flex-shrink-0 text-muted-foreground" />
          <span className="break-all font-medium min-w-0">{doc.fileName}</span>
          {doc.versions.length > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-info-soft text-info border border-info-border flex-shrink-0">
              v{doc.versionNumber + doc.versions.length}
            </span>
          )}
        </div>
        <div className="mt-1 md:hidden"><DocumentKind doc={doc} /></div>
        <DocumentTags doc={doc} />
      </td>
      <td className="py-2.5 pr-3 hidden md:table-cell"><DocumentKind doc={doc} /></td>
      <td className="py-2.5 pr-3 hidden lg:table-cell text-muted-foreground text-xs">{doc.building?.name ?? "—"}</td>
      <td className="py-2.5 pr-3 hidden xl:table-cell text-muted-foreground text-xs">{doc.fileSize ? formatFileSize(doc.fileSize) : "—"}</td>
      <td className="py-2.5 pr-3 text-xs">
        {doc.expiresAt ? (
          <span className={cn("flex items-center gap-1", exp ? "text-danger" : soon ? "text-warning" : "text-muted-foreground")}>
            {(exp || soon) && <Clock className="h-3 w-3" />}
            {new Date(doc.expiresAt).toLocaleDateString("fr-FR")}
          </span>
        ) : "—"}
      </td>
      <td className="py-2.5 pr-3 text-muted-foreground text-xs hidden sm:table-cell">{new Date(doc.createdAt).toLocaleDateString("fr-FR")}</td>
    </tr>
  );
}

function FileGridCard({ doc, selected, onSelect, onOpen }: {
  doc: DocumentItem; selected: boolean;
  onSelect: (id: string, checked: boolean) => void; onOpen: (doc: DocumentItem) => void;
}) {
  const exp = isExpired(doc.expiresAt);
  const soon = isExpiringSoon(doc.expiresAt);
  return (
    <div className={cn("border rounded-lg p-3 flex flex-col gap-2 cursor-pointer hover:shadow-sm transition-shadow bg-card",
      selected && "ring-2 ring-info")}
      onClick={() => onOpen(doc)}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative" onClick={e => selectionZoneClick(e, selected, checked => onSelect(doc.id, checked))}>
            <Checkbox checked={selected} aria-label={`Sélectionner ${doc.fileName}`} onCheckedChange={checked => onSelect(doc.id, checked === true)} />
          </div>
          <FileTypeIcon mimeType={doc.mimeType} className="flex-shrink-0 text-muted-foreground" />
        </div>
        {doc.versions.length > 0 && (
          <span className="text-xs px-1.5 py-0.5 rounded-full bg-info-soft text-info border border-info-border">v{doc.versionNumber + doc.versions.length}</span>
        )}
      </div>
      <p className="text-sm font-medium line-clamp-2 break-all">{doc.fileName}</p>
      <div className="flex items-center justify-between gap-1">
        <DocumentKind doc={doc} />
        {doc.expiresAt && (exp || soon) && (
          <span className={cn("text-xs flex items-center gap-0.5", exp ? "text-danger" : "text-warning")}>
            <Clock className="h-3 w-3" />{new Date(doc.expiresAt).toLocaleDateString("fr-FR")}
          </span>
        )}
      </div>
      <DocumentTags doc={doc} />
    </div>
  );
}

function PreviewContent({ doc }: { doc: DocumentItem }) {
  // A176 : l'aperçu montre la version marquée « Actuel », pas le fichier d'origine.
  const file = currentDocumentFile(doc);
  const viewUrl = documentFileHref(file);
  const mt = file.mimeType ?? "";
   
  if (mt.startsWith("image/")) return <img src={viewUrl} alt={file.fileName} className="max-w-full max-h-full object-contain mx-auto" />; // eslint-disable-line @next/next/no-img-element
  if (mt === "application/pdf") return <iframe src={viewUrl} className="w-full h-full border-0 rounded" title={file.fileName} />;
  return (
    <div className="flex flex-col items-center justify-center h-full gap-3 text-center p-6">
      <FileTypeIcon mimeType={file.mimeType} className="h-10 w-10 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">Prévisualisation non disponible pour ce type de fichier.</p>
      <Button asChild size="sm" variant="outline">
        <a href={documentFileHref(file, { download: true })} download={file.fileName} target="_blank" rel="noopener noreferrer"><Download className="h-4 w-4 mr-1.5" />Télécharger</a>
      </Button>
    </div>
  );
}

function FullscreenPreviewDialog({ doc, open, onClose }: { doc: DocumentItem; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-5xl h-[90vh] flex flex-col p-0">
        <DialogHeader className="px-4 py-3 border-b flex-shrink-0">
          <DialogTitle className="text-sm flex items-center gap-2">
            <FileTypeIcon mimeType={doc.mimeType} className="text-muted-foreground" />
            {doc.fileName}
          </DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-hidden p-2">
          <PreviewContent doc={doc} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

type EditValues = { category: string; description: string; expiresAt: string; userTags: string[] };

function editValuesOf(doc: DocumentItem): EditValues {
  return {
    category: doc.category ?? "autre",
    description: doc.description ?? "",
    expiresAt: doc.expiresAt ? new Date(doc.expiresAt).toISOString().split("T")[0] : "",
    userTags: doc.userTags ?? [],
  };
}

function sameEditValues(x: EditValues, y: EditValues): boolean {
  return x.category === y.category && x.description === y.description && x.expiresAt === y.expiresAt
    && x.userTags.length === y.userTags.length && x.userTags.every((t, i) => t === y.userTags[i]);
}

/**
 * Formulaire d'édition d'UN document (A545, audit du 16/12/2026) : l'identifiant
 * est figé au montage (le panneau est remonté à chaque changement de fiche, clé
 * `doc.id`), l'écriture vise toujours ce document, et une réponse arrivée après
 * le démontage (fiche changée) n'affiche rien. `onDirtyChange` signale une saisie
 * non enregistrée, pour proposer de l'abandonner avant d'ouvrir une autre fiche.
 */
function EditForm({ doc, societyId, onSuccess, onDirtyChange }: {
  doc: DocumentItem; societyId: string; onSuccess: () => void; onDirtyChange?: (dirty: boolean) => void;
}) {
  const [documentId] = useState(doc.id);
  const [baseline, setBaseline] = useState<EditValues>(() => editValuesOf(doc));
  const [category, setCategory] = useState(baseline.category);
  const [description, setDescription] = useState(baseline.description);
  const [expiresAt, setExpiresAt] = useState(baseline.expiresAt);
  const [userTags, setUserTags] = useState<string[]>(baseline.userTags);
  const [tagInput, setTagInput] = useState("");
  const tagInputRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const dirty = saving || tagInput.trim() !== "" || !sameEditValues(baseline, { category, description, expiresAt, userTags });

  // Revue R13 : le formulaire reste monté (masqué) entre les onglets. Quand la
  // fiche est relue (recatégorisation groupée, dépôt de version…), un formulaire
  // non modifié reprend les valeurs à jour ; un formulaire modifié garde la saisie,
  // l'écran le signale et seuls les champs changés par l'utilisateur sont envoyés.
  // Revue R15 : `reference` = dernières valeurs connues du serveur (fiche relue OU
  // enregistrement réussi, même si la relecture qui suit échoue) ; seuls les champs
  // modifiés partent, avec leur valeur de référence pour le contrôle de concurrence.
  const docValues = editValuesOf(doc);
  const [syncedValues, setSyncedValues] = useState<EditValues>(docValues);
  const [reference, setReference] = useState<EditValues>(docValues);
  if (!sameEditValues(syncedValues, docValues)) {
    setSyncedValues(docValues);
    setReference(docValues);
    if (!dirty) {
      setBaseline(docValues);
      setCategory(docValues.category);
      setDescription(docValues.description);
      setExpiresAt(docValues.expiresAt);
      setUserTags(docValues.userTags);
    }
  }
  const changedUnderneath = dirty && !sameEditValues(baseline, reference);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const addTag = useCallback(() => {
    const t = tagInput.trim().toLowerCase().replace(/[^a-z0-9à-ɏ\-_]/g, "");
    if (t && !userTags.includes(t) && userTags.length < 10) {
      setUserTags(prev => [...prev, t]);
      setTagInput("");
      tagInputRef.current?.focus();
    }
  }, [tagInput, userTags]);

  const removeTag = useCallback((tag: string) => setUserTags(prev => prev.filter(t => t !== tag)), []);

  const handleSave = async () => {
    // Champs modifiés par l'utilisateur (par rapport à sa base de saisie) : eux seuls partent.
    const changes: Partial<EditValues> = {};
    if (category !== baseline.category) changes.category = category;
    if (description !== baseline.description) changes.description = description;
    if (expiresAt !== baseline.expiresAt) changes.expiresAt = expiresAt;
    if (!sameEditValues({ ...baseline, userTags }, baseline)) changes.userTags = userTags;
    const keys = Object.keys(changes) as Array<keyof EditValues>;
    if (keys.length === 0) { setError(null); return; }
    const toInput = (v: Partial<EditValues>) => ({
      ...(v.category !== undefined ? { category: v.category } : {}),
      ...(v.description !== undefined ? { description: v.description || null } : {}),
      ...(v.expiresAt !== undefined ? { expiresAt: v.expiresAt || null } : {}),
      ...(v.userTags !== undefined ? { userTags: v.userTags } : {}),
    });
    const expected = Object.fromEntries(keys.map(k => [k, reference[k]])) as Partial<EditValues>;
    setSaving(true); setError(null);
    const result = await updateDocument(societyId, documentId, { ...toInput(changes), expected: toInput(expected) })
      .catch(() => ({ success: false as const, error: "Erreur lors de la mise à jour" }));
    const values: EditValues = { ...reference, ...changes };
    // Réponse tardive : la fiche a changé entre-temps, rien à afficher ici.
    if (!mounted.current) {
      if (result.success) onSuccess();
      return;
    }
    setSaving(false);
    if (result.success) {
      // Valeurs enregistrées = valeurs à jour, même si la relecture qui suit échoue.
      setReference(values);
      setBaseline(values);
      setCategory(values.category); setDescription(values.description); setExpiresAt(values.expiresAt); setUserTags(values.userTags);
      onSuccess();
    }
    else setError(result.error ?? "Erreur");
  };
  return (
    <div className="space-y-4 p-4">
      {error && <p className="text-xs text-destructive bg-destructive/10 rounded px-2 py-1.5">{error}</p>}
      {changedUnderneath && (
        <p role="alert" className="text-xs text-warning bg-warning-soft border border-warning-border rounded px-2 py-1.5">
          Ce document a été modifié pendant votre saisie. Seuls les champs que vous avez changés seront enregistrés ; les autres prendront les valeurs à jour.
        </p>
      )}
      <div className="space-y-1.5">
        <Label className="text-xs">Catégorie</Label>
        <NativeSelect aria-label="Catégorie du document" options={CATEGORIES_OPTIONS} value={category} onChange={e => setCategory(e.target.value)} />
        {category === "assurance" && <p className="text-xs text-muted-foreground">{TENANT_INSURANCE_HINT}</p>}
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs">Description</Label>
        <Textarea value={description} onChange={e => setDescription(e.target.value)} rows={3} placeholder="Description optionnelle…" className="text-sm" />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs">Date d'expiration</Label>
        <Input type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} className="text-sm" />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs">Tags <span className="text-muted-foreground">({userTags.length}/10)</span></Label>
        <div className="flex flex-wrap gap-1 mb-1.5">
          {userTags.map(tag => (
            <span key={tag} className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-info-soft text-info border border-info-border">
              <Tag className="h-3 w-3" />{tag}
              <button onClick={() => removeTag(tag)} className="hover:text-danger ml-0.5">×</button>
            </span>
          ))}
        </div>
        <div className="flex gap-1.5">
          <Input ref={tagInputRef} value={tagInput} onChange={e => setTagInput(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }}
            placeholder="Ajouter un tag…" className="text-sm h-8" disabled={userTags.length >= 10} />
          <Button aria-label="Ajouter le tag" size="sm" variant="outline" onClick={addTag} disabled={!tagInput.trim() || userTags.length >= 10} className="h-8 px-2">+</Button>
        </div>
      </div>
      <Button onClick={handleSave} disabled={saving} size="sm" className="w-full gap-1.5">
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
        {saving ? "Enregistrement…" : "Enregistrer"}
      </Button>
    </div>
  );
}

/**
 * Onglet Versions. Après un dépôt réussi, la liste est relue (`onRefresh` →
 * `reloadDocuments`, A548) : l'aperçu passe à la nouvelle version. Si la relecture
 * échoue, le dépôt reste acquis : message et bouton « Actualiser », sans
 * second dépôt.
 */
function VersionsTab({ doc, societyId, onRefresh }: { doc: DocumentItem; societyId: string; onRefresh: (options?: RefreshOptions) => Promise<boolean> }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = async () => {
    setRefreshing(true);
    const ok = await onRefresh();
    setRefreshing(false);
    setRefreshFailed(!ok);
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true); setError(null); setRefreshFailed(false);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("societyId", societyId);
    fd.append("parentDocumentId", doc.id);
    const res = await fetch("/api/documents/upload-version", { method: "POST", body: fd }).catch(() => null);
    setUploading(false);
    if (!res?.ok) {
      const body = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
      setError(body?.error ?? "Erreur lors du dépôt de la version");
      return;
    }
    if (fileRef.current) fileRef.current.value = "";
    await reload();
  };

  const allVersions = [
    { id: doc.id, fileName: doc.fileName, versionNumber: doc.versionNumber, createdAt: doc.createdAt, fileUrl: doc.fileUrl, storagePath: doc.storagePath },
    ...doc.versions,
  ].sort((a, b) => b.versionNumber - a.versionNumber);

  return (
    <div className="p-4 space-y-3">
      {error && <p className="text-xs text-destructive bg-destructive/10 rounded px-2 py-1.5">{error}</p>}
      {refreshFailed && (
        <div role="alert" className="flex items-center justify-between gap-2 text-xs text-destructive bg-destructive/10 rounded px-2 py-1.5">
          <span>La version est déposée, mais la fiche n&apos;a pas pu être actualisée.</span>
          <Button size="sm" variant="outline" onClick={reload} disabled={refreshing} className="h-6 px-2 text-xs">
            {refreshing ? <Loader2 className="h-3 w-3 animate-spin" /> : null}Actualiser
          </Button>
        </div>
      )}
      <div className="flex justify-end">
        <input type="file" ref={fileRef} className="hidden" onChange={handleUpload} />
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={uploading} className="gap-1.5">
          {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
          {uploading ? "Upload…" : "Nouvelle version"}
        </Button>
      </div>
      {!uploading && !refreshing && !refreshFailed && !error && (
        <VersionReview versions={allVersions} societyId={societyId} category={doc.category} syndicEvidence={doc.syndicEvidence} />
      )}
      <div className="space-y-1">
        {allVersions.map((v, i) => (
          <div key={v.id} className={cn("flex items-center justify-between gap-2 p-2 rounded border text-sm",
            i === 0 ? "bg-info-soft border-info-border" : "bg-background")}>
            <div className="flex items-center gap-2 min-w-0">
              <History className="h-4 w-4 text-muted-foreground flex-shrink-0" />
              <span className="truncate">{v.fileName}</span>
              {i === 0 && <span className="text-xs px-1.5 py-0.5 rounded-full bg-info text-info-foreground">Actuel</span>}
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span className="text-xs text-muted-foreground">v{v.versionNumber}</span>
              <span className="text-xs text-muted-foreground">{new Date(v.createdAt).toLocaleDateString("fr-FR")}</span>
              <Button asChild aria-label="Télécharger" size="icon" variant="ghost" className="h-6 w-6">
                <a href={documentFileHref(v, { download: true })} download={v.fileName} target="_blank" rel="noopener noreferrer"><Download className="h-3.5 w-3.5" /></a>
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function BulkRecategorizeDialog({ open, onOpenChange, docIds, societyId, onSuccess }: {
  open: boolean; onOpenChange: (v: boolean) => void;
  docIds: string[]; societyId: string; onSuccess: () => void;
}) {
  const [category, setCategory] = useState("autre");
  const [saving, setSaving] = useState(false);

  const handleApply = async () => {
    setSaving(true);
    const result = await bulkUpdateCategory(societyId, docIds, category);
    setSaving(false);
    if (result.success) { onOpenChange(false); onSuccess(); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Catégoriser {docIds.length} document{docIds.length > 1 ? "s" : ""}</DialogTitle>
          <DialogDescription>Attribuer une catégorie à tous les documents sélectionnés</DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <NativeSelect aria-label="Catégorie du document" options={CATEGORIES_OPTIONS} value={category} onChange={e => setCategory(e.target.value)} />
        {category === "assurance" && <p className="text-xs text-muted-foreground">{TENANT_INSURANCE_HINT}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Annuler</Button>
          <Button onClick={handleApply} disabled={saving} className="gap-1.5">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}Appliquer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DataroomPickerDialog({ open, onOpenChange, document, societyId, datarooms, onAdded }: {
  open: boolean; onOpenChange: (v: boolean) => void;
  document: DocumentItem; societyId: string;
  datarooms: { id: string; name: string }[]; onAdded: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleAdd = async () => {
    if (!selected) return;
    setSaving(true);
    // L'ancien appel visait /api/datarooms/<id>/documents, route inexistante (404 ignoré).
    const res = await addDocumentToDataroom(societyId, selected, document.id);
    setSaving(false);
    if (!res.success) { toast.error(res.error ?? "Erreur lors de l'ajout"); return; }
    toast.success(res.data?.added === 0 ? "Document déjà présent" : "Document ajouté à la dataroom");
    onOpenChange(false); onAdded();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Ajouter à une dataroom</DialogTitle>
          <DialogDescription>Sélectionner la dataroom cible</DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <NativeSelect
            options={[{ value: "", label: "Choisir une dataroom…" }, ...datarooms.map(d => ({ value: d.id, label: d.name }))]}
            value={selected ?? ""} onChange={e => setSelected(e.target.value || null)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annuler</Button>
          <Button onClick={handleAdd} disabled={!selected || saving}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : null}Ajouter
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkDataroomPickerDialog({ open, onOpenChange, docIds, societyId, datarooms, onAdded }: {
  open: boolean; onOpenChange: (v: boolean) => void;
  docIds: string[]; societyId: string;
  datarooms: { id: string; name: string }[]; onAdded: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleAdd = async () => {
    if (!selected) return;
    setSaving(true);
    // Un seul appel pour toute la sélection (avant : un appel par document, vers une route inexistante).
    const res = await addDocumentsToDataroom(societyId, selected, docIds);
    setSaving(false);
    if (!res.success) { toast.error(res.error ?? "Erreur lors de l'ajout"); return; }
    const added = res.data?.added ?? 0;
    toast.success(added === 0 ? "Documents déjà présents dans la dataroom" : `${added} document${added > 1 ? "s" : ""} ajouté${added > 1 ? "s" : ""} à la dataroom`);
    onOpenChange(false); onAdded();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Ajouter {docIds.length} document{docIds.length > 1 ? "s" : ""} à une dataroom</DialogTitle>
          <DialogDescription>Sélectionner la dataroom cible</DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <NativeSelect
            options={[{ value: "", label: "Choisir une dataroom…" }, ...datarooms.map(d => ({ value: d.id, label: d.name }))]}
            value={selected ?? ""} onChange={e => setSelected(e.target.value || null)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annuler</Button>
          <Button onClick={handleAdd} disabled={!selected || saving}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : null}Ajouter
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Fiche d'un document. Montée avec la clé `doc.id` (A545, A546) : changer de
 * fiche repart d'un panneau neuf (onglet, saisie, résultat d'analyse) et une
 * réponse tardive de l'ancienne fiche n'est plus affichée. La lecture IA porte
 * sur le fichier présenté par l'aperçu (`currentDocumentAiReading`, A547) ; un
 * résultat d'analyse est rattaché au fichier qui l'a demandé.
 */
function DetailsPanel({ doc, societyId, datarooms, onClose, onRefresh, onEditDirtyChange }: {
  doc: DocumentItem; societyId: string;
  datarooms: { id: string; name: string }[];
  onClose: () => void; onRefresh: (options?: RefreshOptions) => Promise<boolean>;
  onEditDirtyChange?: (dirty: boolean) => void;
}) {
  const [tab, setTab] = useState<"preview" | "versions" | "ai" | "chat" | "info" | "edit">("preview");
  const [fullscreen, setFullscreen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [dataroomOpen, setDataroomOpen] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<{ fileId: string; summary?: string; tags?: string[] } | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  // Le formulaire d'édition, une fois ouvert, reste monté (masqué) quand on passe
  // à un autre onglet de la même fiche : la saisie est conservée.
  const [editOpened, setEditOpened] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const reading = currentDocumentAiReading(doc);
  const analyzedFile = reading.file;
  const isOriginalFile = analyzedFile.id === doc.id;
  const analyzedCreatedAt = isOriginalFile ? doc.createdAt : (doc.versions.find(v => v.id === analyzedFile.id)?.createdAt ?? doc.createdAt);
  const displayedFileSize = isOriginalFile ? doc.fileSize : (doc.versions.find(v => v.id === analyzedFile.id)?.fileSize ?? null);
  const result = analysisResult?.fileId === analyzedFile.id ? analysisResult : null;
  const display = {
    aiSummary: result?.summary ?? reading.aiSummary,
    aiTags: result?.tags ?? reading.aiTags,
    aiCategory: isOriginalFile ? (doc.aiCategory ?? null) : null,
    aiStatus: result ? "done" : reading.aiStatus,
  };
  // A597 : un résumé sans étiquette est une lecture valable, affichée telle quelle.
  const hasAnalysis = display.aiStatus === "done" && (Boolean(display.aiSummary) || display.aiTags.length > 0);
  // Document d'origine en erreur : la relance passe par « Relancer la lecture » (AiReadingError).
  const readingFailed = !analyzing && display.aiStatus === "error" && isOriginalFile;
  // Version en erreur (lecture automatique échouée, quota atteint…) : message, et le
  // bouton « Analyser la version N » reste disponible (décision du 16/12/2026).
  const versionReadingFailed = !analyzing && display.aiStatus === "error" && !isOriginalFile;
  // « pending » depuis plus de 30 minutes : lecture bloquée, bouton réactivé (audit A66).
  const readingStalled = !analyzing && isAiReadingStalled(display.aiStatus, analyzedCreatedAt);
  const readingPending = display.aiStatus === "pending" && !readingStalled;
  const canAnalyze = !analyzing && !readingPending && !readingFailed;
  const earlierReading = !hasAnalysis && !result ? reading.earlierReading : null;
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Lecture automatique en cours : la fiche se relit toutes les 15 s (8 fois au
  // plus) pour afficher le résultat ou l'échec sans recharger la page.
  // Revue R15 : le compteur repart à zéro pour chaque nouvelle version affichée, et
  // un échec de relecture n'est signalé qu'une fois par suivi.
  const pendingPolls = useRef({ fileId: analyzedFile.id, count: 0, failureShown: false });
  useEffect(() => {
    if (!readingPending || analyzing) return;
    if (pendingPolls.current.fileId !== analyzedFile.id) {
      pendingPolls.current = { fileId: analyzedFile.id, count: 0, failureShown: false };
    }
    const timer = setInterval(async () => {
      const poll = pendingPolls.current;
      if (poll.count >= 8) { clearInterval(timer); return; }
      poll.count += 1;
      const ok = await onRefresh({ quiet: true });
      if (!ok && !poll.failureShown && mounted.current) {
        poll.failureShown = true;
        toast.error("La fiche n'a pas pu être actualisée pendant la lecture automatique. Rechargez la page pour voir le résultat.");
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [readingPending, analyzing, analyzedFile.id, onRefresh]);

  const triggerAnalysis = async () => {
    // Cible figée au clic : le fichier affiché à cet instant.
    const fileId = analyzedFile.id;
    setAnalyzing(true);
    setAnalysisError(null);
    try {
      const res = await fetch(`/api/documents/${fileId}/analyze`, { method: "POST" });
      // Fiche changée entre-temps : rien à afficher ici, mais la liste est relue.
      if (!mounted.current) { void onRefresh(); return; }
      if (res.ok) {
        const data = await res.json() as { summary?: string; tags?: string[] };
        if (!mounted.current) { void onRefresh(); return; }
        setAnalysisResult({ fileId, summary: data.summary, tags: data.tags });
      } else {
        // Quota IA atteint (429), fichier illisible… : motif affiché, bouton conservé.
        const body = await res.json().catch(() => null) as { error?: string } | null;
        if (!mounted.current) { void onRefresh(); return; }
        setAnalysisError(`L'analyse n'a pas abouti : ${body?.error ?? "erreur inconnue"}.`);
      }
      // Succès : la liste reprend la lecture enregistrée ; échec : le document est
      // passé en erreur, la fiche affiche l'encadré de relance.
      void onRefresh();
    } catch {
      if (mounted.current) toast.error("L'analyse n'a pas pu être lancée. Vérifiez la connexion puis réessayez.");
    } finally {
      if (mounted.current) setAnalyzing(false);
    }
  };

  const confirm = useConfirm();
  const handleDelete = async () => {
    if (!(await confirm({ title: "Supprimer ce document ?", description: "Le document sera retiré de la liste et archivé.", confirmLabel: "Supprimer", destructive: true }))) return;
    setDeleting(true);
    const res = await deleteDocument(societyId, doc.id).catch(() => ({ success: false as const, error: "Erreur lors de la suppression" }));
    if (mounted.current) setDeleting(false);
    if (!res.success) { toast.error(`Suppression refusée : ${res.error ?? "erreur inconnue"}`); return; }
    // Document supprimé : sa saisie éventuelle n'a plus d'objet, pas de seconde confirmation (revue R13).
    onEditDirtyChange?.(false);
    void onRefresh(); onClose();
  };

  const tabs = [
    { key: "preview", label: "Aperçu" },
    { key: "versions", label: "Versions", badge: doc.versions.length > 0 ? String(doc.versions.length + 1) : undefined },
    { key: "ai", label: "IA" },
    { key: "chat", label: "Chat" },
    { key: "info", label: "Infos" },
    { key: "edit", label: "Éditer" },
  ] as const;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-start justify-between gap-2 px-4 py-3 border-b flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileTypeIcon mimeType={doc.mimeType} className="flex-shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">{doc.fileName}</p>
            <Link prefetch={false} className="text-xs underline" href={{pathname:"/baux/revue",query:{piece:doc.id,societe:societyId}}}>Examiner avec les baux</Link>
            {doc.userTags && doc.userTags.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-0.5">
                {doc.userTags.slice(0, 5).map(tag => (
                  <span key={tag} className="text-xs px-1.5 py-0.5 rounded-full bg-info-soft text-info border border-info-border">{tag}</span>
                ))}
              </div>
            )}
          </div>
        </div>
        <button onClick={onClose} className="flex-shrink-0 text-muted-foreground hover:text-foreground transition-colors"><X className="h-4 w-4" /></button>
      </div>
      <div className="flex border-b flex-shrink-0 overflow-x-auto">
        {tabs.map(t => (
          <button key={t.key} onClick={() => { setTab(t.key); if (t.key === "edit") setEditOpened(true); }}
            className={cn("px-3 py-2 text-xs font-medium whitespace-nowrap flex items-center gap-1 border-b-2 transition-colors",
              tab === t.key ? "border-[var(--color-brand-blue)] text-[var(--color-brand-blue)]" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {t.label}
            {("badge" in t && t.badge) ? <span className="text-xs px-1 py-0.5 rounded-full bg-info-soft text-info">{String((t as {badge?: string}).badge)}</span> : null}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-auto">
        {tab === "preview" && (
          <div className="relative h-full">
            <button onClick={() => setFullscreen(true)} className="absolute top-2 right-2 z-10 p-1 bg-background/80 rounded border hover:bg-muted">
              <Maximize2 className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
            <PreviewContent doc={doc} />
          </div>
        )}
        {tab === "versions" && <VersionsTab doc={doc} societyId={societyId} onRefresh={onRefresh} />}
        {tab === "ai" && (
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-highlight" />Analyse IA
              </p>
              <AiBadge status={display.aiStatus} id={analyzedFile.id} retryCount={reading.aiRetryCount} />
            </div>
            {doc.versions.length > 0 && (
              <p className="text-xs text-muted-foreground">Version analysée : v{analyzedFile.versionNumber} · {analyzedFile.fileName}</p>
            )}
            {readingFailed && (
              <AiReadingError
                societyId={societyId}
                documentId={analyzedFile.id}
                retryCount={reading.aiRetryCount}
                onSuccess={(data) => setAnalysisResult({ fileId: analyzedFile.id, ...data })}
                onSettled={() => { void onRefresh(); }}
              />
            )}
            {versionReadingFailed && (
              <div role="alert" className="rounded border border-warning-border bg-warning-soft p-2 space-y-1 text-xs text-warning">
                <p>La lecture de la version {analyzedFile.versionNumber} n&apos;a pas abouti : {aiReadingErrorLabel(reading.aiRetryCount)}.</p>
                {reading.aiRetryCount === 0 && (
                  <p>Cause probable : quota mensuel d&apos;analyses IA atteint ou stockage momentanément indisponible.</p>
                )}
                <p>Vous pouvez lancer la lecture ci-dessous.</p>
              </div>
            )}
            {analysisError && <p role="alert" className="text-xs text-destructive bg-destructive/10 rounded px-2 py-1.5">{analysisError}</p>}
            {readingStalled && (
              <p className="text-sm text-muted-foreground py-2">
                La lecture n&apos;a pas abouti. Un nouvel essai automatique aura lieu dans l&apos;heure, ou relancez-la ci-dessous.
              </p>
            )}
            {(analyzing || readingPending) && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                <Loader2 className="h-4 w-4 animate-spin" />
                {analyzing ? "Analyse en cours…" : isOriginalFile ? "Analyse planifiée…" : `Lecture automatique de la version ${analyzedFile.versionNumber} en cours…`}
              </div>
            )}
            {hasAnalysis && !analyzing && !readingPending && !readingStalled ? (
              <>
                {display.aiSummary && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Résumé</p>
                    <p className="text-sm leading-relaxed">{display.aiSummary}</p>
                  </div>
                )}
                {display.aiTags && display.aiTags.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Tags IA</p>
                    <div className="flex flex-wrap gap-1.5">
                      {display.aiTags.map(t => (
                        <Badge key={t} variant="secondary" className="text-xs px-2 py-0.5 bg-highlight-soft text-highlight border border-highlight-border hover:bg-highlight-soft">{t}</Badge>
                      ))}
                    </div>
                  </div>
                )}
                {display.aiCategory && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Catégorie suggérée</p>
                    <Badge variant="outline" className="text-xs">{display.aiCategory}</Badge>
                  </div>
                )}
              </>
            ) : earlierReading && !analyzing ? (
              // Dernière version analysée, présentée comme telle.
              <div className="rounded border border-warning-border bg-warning-soft p-2 space-y-1.5">
                <p className="text-xs text-warning">
                  Aucune analyse pour la version affichée (v{analyzedFile.versionNumber}). L&apos;analyse ci-dessous porte sur la version {earlierReading.versionNumber} ({earlierReading.fileName}).
                </p>
                {earlierReading.aiSummary && <p className="text-sm leading-relaxed">{earlierReading.aiSummary}</p>}
              </div>
            ) : (!analyzing && !readingPending && !readingStalled && !readingFailed && !versionReadingFailed && !hasAnalysis) ? (
              <div className="py-4 text-center space-y-3">
                <p className="text-sm text-muted-foreground">
                  {isOriginalFile ? "Aucune analyse IA pour ce document." : `Aucune analyse IA pour la version ${analyzedFile.versionNumber}.`}
                </p>
              </div>
            ) : null}
            {canAnalyze && (
              <Button size="sm" variant="outline" onClick={triggerAnalysis} disabled={analyzing}
                className="w-full gap-1.5 mt-2">
                <Sparkles className="h-3.5 w-3.5 text-highlight" />
                {hasAnalysis ? "Relancer l\'analyse" : isOriginalFile ? "Analyser ce document" : `Analyser la version ${analyzedFile.versionNumber}`}
              </Button>
            )}
          </div>
        )}
        {tab === "chat" && (
          <div className="h-full">
            {/* L'assistant lit le fichier affiché (version « Actuel »). */}
            {doc.versions.length > 0 && (
              <p className="px-4 pt-2 text-xs text-muted-foreground">Questions posées sur la version affichée : v{analyzedFile.versionNumber} · {analyzedFile.fileName}</p>
            )}
            <DocumentChat key={analyzedFile.id} documentId={analyzedFile.id} />
          </div>
        )}
        {tab === "info" && (
          <div className="p-4 space-y-2 text-sm">
            <PortalShare key={JSON.stringify([societyId, doc.id, analyzedFile.id])} societyId={societyId} documentId={doc.id} versionId={analyzedFile.id} />
            <InfoRow label="Catégorie" value={getCategoryLabel(doc.category)} />
            <InfoRow label="Immeuble" value={doc.building?.name ?? "—"} />
            <InfoRow label="Lot" value={doc.lot?.number ?? "—"} />
            <InfoRow label="Locataire" value={getTenantLabel(doc) ?? "—"} />
            {/* Taille et date : celles du fichier affiché (version « Actuel »), comme l'aperçu et l'analyse. */}
            {doc.versions.length > 0 && (
              <InfoRow label="Version affichée" value={`v${analyzedFile.versionNumber} · ${analyzedFile.fileName}`} />
            )}
            <InfoRow label="Taille" value={displayedFileSize ? formatFileSize(displayedFileSize) : "—"} />
            <InfoRow label="Expiration" value={doc.expiresAt ? new Date(doc.expiresAt).toLocaleDateString("fr-FR") : "—"} />
            <InfoRow label={isOriginalFile ? "Ajouté le" : "Version déposée le"} value={new Date(analyzedCreatedAt).toLocaleDateString("fr-FR")} />
            {!isOriginalFile && <InfoRow label="Document créé le" value={new Date(doc.createdAt).toLocaleDateString("fr-FR")} />}
            {!!doc.linkedCharges?.length && (
              <div className="space-y-2 border-t pt-3">
                <p className="font-semibold">Charges liées ({doc.linkedCharges.length})</p>
                {doc.linkedCharges.map(c => <Link className="block text-primary underline" key={c.id} href={`/charges/${c.id}`}>
                  {c.building.name} · {c.description} · {formatCurrency(c.amount)}
                </Link>)}
              </div>
            )}
            {doc.userTags && doc.userTags.length > 0 && (
              <div className="flex items-start gap-2 py-1">
                <span className="text-muted-foreground w-28 flex-shrink-0">Tags</span>
                <div className="flex flex-wrap gap-1">{doc.userTags.map(tag => <span key={tag} className="text-xs px-1.5 py-0.5 rounded-full bg-muted border border-border">{tag}</span>)}</div>
              </div>
            )}
          </div>
        )}
        {editOpened && (
          <div hidden={tab !== "edit"}>
            <EditForm key={doc.id} doc={doc} societyId={societyId} onSuccess={() => { void onRefresh(); }} onDirtyChange={onEditDirtyChange} />
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 px-4 py-2 border-t flex-shrink-0 flex-wrap">
        <Button asChild size="sm" variant="outline" className="gap-1.5 h-7 text-xs">
          <a href={documentFileHref(currentDocumentFile(doc), { download: true })} download={currentDocumentFile(doc).fileName} target="_blank" rel="noopener noreferrer" className="flex-shrink-0"><Download className="h-3 w-3" />Télécharger</a>
        </Button>
        {process.env.NEXT_PUBLIC_TRANSFER_MENU === "on" && <Button asChild size="sm" variant="outline" className="h-7 text-xs">
          <Link prefetch={false} href={"/transferts?ged=" + encodeURIComponent(doc.id)}>Envoyer par lien</Link>
        </Button>}
        {datarooms.length > 0 && (
          <Button size="sm" variant="outline" className="gap-1.5 h-7 text-xs" onClick={() => setDataroomOpen(true)}>
            <Database className="h-3 w-3" />Dataroom
          </Button>
        )}
        <Button size="sm" variant="ghost" className="gap-1.5 h-7 text-xs text-destructive hover:text-destructive ml-auto"
          onClick={handleDelete} disabled={deleting || !!doc.linkedCharges?.length}>
          {deleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}Supprimer
        </Button>
      </div>

      {fullscreen && <FullscreenPreviewDialog doc={doc} open={fullscreen} onClose={() => setFullscreen(false)} />}
      {dataroomOpen && (
        <DataroomPickerDialog open={dataroomOpen} onOpenChange={setDataroomOpen}
          document={doc} societyId={societyId} datarooms={datarooms} onAdded={onRefresh} />
      )}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 py-1">
      <span className="text-muted-foreground w-28 flex-shrink-0 text-xs">{label}</span>
      <span className="text-sm">{value}</span>
    </div>
  );
}

export function DocumentsClient(props: Parameters<typeof ScopedDocuments>[0]) {
  const { societyId, tenantId, buildingId, lotId, leaseId, initialDocumentId } = props;
  return <ScopedDocuments key={JSON.stringify([societyId, tenantId, buildingId, lotId, leaseId, initialDocumentId])} {...props} />;
}

function ScopedDocuments({ explorer = false, initialDocuments, initialDocumentId, societyId, datarooms, buildingId: initBuildingId, lotId: _initLotId, leaseId: _initLeaseId, tenantId }: {
  explorer?: boolean;
  initialDocuments: DocumentItem[];
  /** Document ouvert à l'arrivée : lien de la recherche globale (A206) ou d'une notification, ex. dépôt d'un locataire (A217). */
  initialDocumentId?: string;
  societyId: string;
  datarooms: { id: string; name: string }[];
  buildingId?: string; lotId?: string; leaseId?: string; tenantId?: string;
}) {
  const [documents, setDocuments] = useState(initialDocuments);
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [sortKey, setSortKey] = useState<SortKey>("createdAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeDoc, setActiveDoc] = useState<DocumentItem | null>(() => findDocumentById(initialDocuments, initialDocumentId));
  const [building, setBuilding] = useState(initBuildingId ?? "all");
  const [category, setCategory] = useState("all");
  const pendingCount = useMemo(() => documents.filter(d => classificationIssue(d)).length, [documents]);
  const [themeFilter, setThemeFilter] = useState("all");
  const [expirationFilter, setExpirationFilter] = useState<ExpirationFilter>("all");
  const [tagFilter, setTagFilter] = useState("");
  const [bulkRecatOpen, setBulkRecatOpen] = useState(false);
  const [bulkDataroomOpen, setBulkDataroomOpen] = useState(false);
  // Recherche dans le contenu (texte extrait) : sur le serveur, après 300 ms sans
  // frappe ; une réponse dépassée par une nouvelle saisie est ignorée.
  const [contentResult, setContentResult] = useState<{ q: string; ids: Set<string> | null; limited: boolean; error: string | null; denied?: boolean } | null>(null);
  const contentQuery = search.trim();
  const contentActive = contentQuery.length >= 2;
  const contentDone = contentActive && contentResult?.q === contentQuery;
  const contentLoading = contentActive && !contentDone;
  const contentIds = contentDone ? contentResult!.ids : null;
  const contentError = contentDone ? contentResult!.error : null;
  const contentLimited = contentDone && contentResult!.limited;
  const contentDenied = contentDone && contentResult!.denied === true;
  useEffect(() => {
    if (!contentActive) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        // Mode « contenu seul » (revue R15) : identifiants des documents dont le texte extrait correspond.
        const params = new URLSearchParams({ q: contentQuery, mode: "contenu", societyId });
        if (tenantId) params.set("tenantId", tenantId);
        const res = await fetch(`/api/documents/search?${params.toString()}`, { signal: controller.signal });
        const body = await res.json().catch(() => null) as { ids?: string[]; limited?: boolean; error?: string; contentSearchAllowed?: boolean } | null;
        if (controller.signal.aborted) return;
        if (!res.ok || !Array.isArray(body?.ids)) throw new Error(body?.error ?? `erreur ${res.status}`);
        setContentResult({ q: contentQuery, ids: new Set(body.ids), limited: body.limited === true, error: null, denied: body.contentSearchAllowed === false });
      } catch (error) {
        if (controller.signal.aborted) return;
        setContentResult({ q: contentQuery, ids: null, limited: false, error: error instanceof Error ? error.message : "erreur inconnue" });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [contentActive, contentQuery, tenantId, societyId]);
  const [bulkDeleteReport, setBulkDeleteReport] = useState<{ deleted: number; refused: { fileName: string; reason: string }[] } | null>(null);
  const { widths: colWidths, startResize } = useColResize();
  const editDirty = useRef(false);
  const handleEditDirtyChange = useCallback((dirty: boolean) => { editDirty.current = dirty; }, []);

  const tree = useMemo(() => buildTree(documents), [documents]);

  /**
   * Relit la liste par l'action `reloadDocuments` (requête de `getDocuments`, échec
   * explicite sans accès — revue R13), avec le même filtre que la page
   * (A548 : l'ancien appel visait `GET /api/documents`, route inexistante, et
   * l'échec passait inaperçu). Renvoie false en cas d'échec, signalé à l'écran.
   */
  const refresh = useCallback(async (options: RefreshOptions = {}): Promise<boolean> => {
    try {
      const res = await reloadDocuments(societyId, tenantId ? { tenantId } : undefined);
      if (!res.success || !Array.isArray(res.data)) {
        if (!options.quiet) toast.error(`La liste des documents n'a pas pu être actualisée : ${res.error ?? "réponse inattendue"}`);
        return false;
      }
      setDocuments(res.data as DocumentItem[]);
      return true;
    } catch {
      if (!options.quiet) toast.error("La liste des documents n'a pas pu être actualisée. Rechargez la page.");
      return false;
    }
  }, [societyId, tenantId]);

  /**
   * Ouverture d'une fiche (A545) : une saisie non enregistrée de la fiche ouverte
   * n'est jamais reportée sur une autre ; on propose de l'abandonner, sinon on
   * reste sur la fiche en cours.
   */
  const confirm = useConfirm();
  const openDocument = useCallback(async (next: DocumentItem | null) => {
    if (editDirty.current && activeDoc && next?.id !== activeDoc.id) {
      const ok = await confirm({
        title: "Abandonner la saisie en cours ?",
        description: `Les modifications de « ${activeDoc.fileName} » ne sont pas enregistrées.${next ? ` Ouvrir « ${next.fileName} » les abandonne.` : " Fermer la fiche les abandonne."}`,
        confirmLabel: next ? "Abandonner et ouvrir" : "Abandonner et fermer",
        destructive: true,
      });
      if (!ok) return;
    }
    editDirty.current = false;
    setActiveDoc(next);
  }, [activeDoc, confirm]);
  const handleSort = useCallback((key: SortKey) => {
    if (key === sortKey) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir("asc"); }
  }, [sortKey]);

  // Valeur explicite reçue de la case (A549), jamais une inversion.
  const setSelected = useCallback((id: string, checked: boolean) => {
    setSelectedIds(prev => {
      if (prev.has(id) === checked) return prev;
      const n = new Set(prev);
      if (checked) n.add(id); else n.delete(id);
      return n;
    });
  }, []);

  const selectAll = useCallback((docs: DocumentItem[]) => {
    setSelectedIds(new Set(docs.map(d => d.id)));
  }, []);

  const [browse, setBrowse] = useState(explorer);
  const [history, setHistory] = useState({ paths: [""], index: 0 });
  const paths = useMemo(() => new Map(documents.map(doc => {
    const parts = documentFolders(doc.storagePath, societyId);
    if (doc.storagePath?.startsWith(`documents/${societyId}/charges/`)) parts.unshift("Factures de charges");
    const location = getBuildingLabel(doc);
    if (location) parts.unshift(location);
    return [doc.id, parts] as const;
  })), [documents, societyId]);
  const folders = useMemo(() => buildFolders([...paths.values()]), [paths]);
  const root = folders.get("")!;
  const current = folders.get(history.paths[history.index]) ?? root;
  const go = (path: string) => {
    if (editDirty.current) { toast.error("Enregistrez ou fermez la fiche en cours avant de changer de dossier."); return; }
    setSelectedIds(new Set());
    setActiveDoc(null);
    setSearch("");
    setHistory(h => h.paths[h.index] === path ? h : { paths: [...h.paths.slice(0, h.index + 1), path], index: h.index + 1 });
  };
  const sorted = useMemo(() => {
    const filtered = documents.filter(d => {
      if (browse) {
        const path = (paths.get(d.id) ?? []).map(p => "/" + encodeURIComponent(p)).join("");
        if (search || category !== "all" ? path !== current.path && !path.startsWith(current.path + "/") : path !== current.path) return false;
      }
      if (building !== "all" && building !== "general") {
        if (getBuildingKey(d) !== building) return false;
      }
      if (building === "general" && d.buildingId) return false;
      if (themeFilter !== "all") {
        const cats = THEME_CATEGORY_MAP[themeFilter];
        if (cats && !cats.has(d.category ?? "autre")) return false;
      }
      if (category === "review" ? !classificationIssue(d) : category !== "all" && d.category !== category) return false;
      if (expirationFilter === "expired" && !isExpired(d.expiresAt)) return false;
      if (expirationFilter === "expiring" && !isExpiringSoon(d.expiresAt)) return false;
      if (tagFilter && !(d.userTags ?? []).includes(tagFilter)) return false;
      if (search) {
        const q = search.toLowerCase();
        const inName = d.fileName.toLowerCase().includes(q) || (browse && (paths.get(d.id) ?? []).some(p => p.toLowerCase().includes(q)));
        const inDesc = d.description?.toLowerCase().includes(q) ?? false;
        const inTags = (d.userTags ?? []).some(t => t.toLowerCase().includes(q));
        const inCategory = getCategoryLabel(d.category).toLowerCase().includes(q) ||
          DOCUMENT_CATEGORY_GROUPS.some(group => group.group.toLowerCase().includes(q) && group.items.some(item => item.value === d.category));
        // Texte extrait : résultat de la recherche sur serveur.
        const inFull = contentIds?.has(d.id) ?? false;
        // Résumé IA de la dernière version analysée (jamais celui d'une version remplacée).
        const inAi = latestDocumentAiReading(d)?.aiSummary?.toLowerCase().includes(q) ?? false;
        if (!inName && !inDesc && !inTags && !inCategory && !inFull && !inAi) return false;
      }
      return true;
    });
    filtered.sort((a, b) => {
      let v = 0;
      if (sortKey === "fileName") v = a.fileName.localeCompare(b.fileName);
      else if (sortKey === "fileSize") v = (a.fileSize ?? 0) - (b.fileSize ?? 0);
      else if (sortKey === "expiresAt") v = (a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity) - (b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity);
      else v = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return sortDir === "asc" ? v : -v;
    });
    return filtered;
  }, [documents, browse, current.path, paths, building, category, themeFilter, search, sortKey, sortDir, expirationFilter, tagFilter, contentIds]);
  /**
   * Suppression groupée (A550) : le résultat de chaque suppression est lu ; le
   * bilan annonce supprimés et refusés (avec la raison) et seuls les refusés
   * restent sélectionnés.
   */
  const visibleSelection = sorted.filter(d => selectedIds.has(d.id)).map(d => d.id);
  const handleBulkDelete = async () => {
    const ids = visibleSelection;
    if (!(await confirm({ title: `Supprimer ${ids.length} document${ids.length > 1 ? "s" : ""} ?`, description: "Les documents seront retirés de la liste et archivés.", confirmLabel: "Supprimer", destructive: true }))) return;
    setBulkDeleteReport(null);
    const results = await Promise.all(ids.map(async (id) => {
      try {
        const res = await deleteDocument(societyId, id);
        return { id, ok: res.success, reason: res.success ? "" : (res.error ?? "erreur inconnue") };
      } catch {
        return { id, ok: false, reason: "erreur réseau ou serveur" };
      }
    }));
    const refused = results.filter(r => !r.ok);
    const deleted = results.length - refused.length;
    setSelectedIds(new Set(refused.map(r => r.id)));
    if (refused.length === 0) {
      toast.success(`${deleted} document${deleted > 1 ? "s" : ""} supprimé${deleted > 1 ? "s" : ""}`);
    } else {
      setBulkDeleteReport({
        deleted,
        refused: refused.map(r => ({ fileName: findDocumentById(documents, r.id)?.fileName ?? "Document", reason: r.reason })),
      });
    }
    if (deleted > 0 && activeDoc && results.some(r => r.ok && r.id === activeDoc.id)) setActiveDoc(null);
    await refresh();
  };

  const exportPending = useRef(false);
  const exportView = useRef({ active: false });
  useEffect(() => {
    const view = { active: true };
    exportView.current = view;
    return () => { view.active = false; };
  }, [sorted, societyId, tenantId]);
  const canDeliver = (view: { active: boolean }) =>
    view.active && view === exportView.current && readActiveSocietyCookie(document.cookie) === societyId;

  const handleBulkDownload = () => {
    const view = exportView.current;
    const ids = visibleSelection;
    const docs = ids.map(id => findDocumentById(documents, id)).filter(Boolean) as DocumentItem[];
    docs.forEach((d, i) => {
      setTimeout(() => {
        if (!canDeliver(view)) return;
        const a = document.createElement("a");
        const file = currentDocumentFile(d);
        a.href = documentFileHref(file, { download: true });
        a.download = file.fileName;
        a.click();
      }, i * 300);
    });
  };

  const exportCsv = async () => {
    if (exportPending.current) return;
    const view = exportView.current;
    const refuse = () => toast.error("Export annulé. Vérifiez la société et actualisez les documents.");
    if (!canDeliver(view)) return refuse();
    exportPending.current = true;
    const header = ["Nom", "Catégorie", "Immeuble", "Lot", "Locataire", "Taille", "Expiration", "Ajouté le", "Tags"];
    const row = (d: DocumentItem) => [
      d.fileName, getCategoryLabel(d.category),
      d.building?.name ?? "", d.lot?.number ?? "", getTenantLabel(d),
      d.fileSize ? formatFileSize(d.fileSize) : "",
      d.expiresAt ? new Date(d.expiresAt).toLocaleDateString("fr-FR") : "",
      new Date(d.createdAt).toLocaleDateString("fr-FR"),
      (d.userTags ?? []).join(", "),
    ];
    try {
      const result = await reloadDocuments(societyId, tenantId ? { tenantId } : undefined);
      if (!canDeliver(view) || !result.success || !Array.isArray(result.data)) return refuse();
      const fresh = new Map(result.data.map(d => [d.id, d]));
      if (fresh.size !== result.data.length) return refuse();
      const rows: ReturnType<typeof row>[] = [];
      for (const shown of sorted) {
        const current = fresh.get(shown.id);
        if (!current || current.societyId !== societyId || (tenantId && current.tenantId !== tenantId)) return refuse();
        const fields = row(current as DocumentItem);
        if (JSON.stringify(fields) !== JSON.stringify(row(shown))) return refuse();
        rows.push(fields);
      }
      const csv = [header, ...rows].map(r => r.map(c => quotedCsvText(String(c ?? ""))).join(",")).join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "documents.csv";
      try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch {
      refuse();
    } finally {
      exportPending.current = false;
    }
  };
  const DropArea = explorer ? ExplorerDrop : PlainArea;
  const allSelected = sorted.length > 0 && sorted.every(d => selectedIds.has(d.id));

  return (
    <div className="relative flex h-[72vh] min-h-[480px] overflow-hidden rounded-xl border bg-card">
      <aside className="hidden w-60 shrink-0 overflow-auto border-r bg-muted/20 md:block">
      {browse ? <div className="p-2">
        <p className="mb-2 px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Explorateur</p>
        <FolderTree node={root} active={current.path} go={go} />
      </div> : <TreeSidebar tree={tree}
        selected={building} onSelect={(k) => { setBuilding(k); setThemeFilter("all"); }}
        selectedTheme={themeFilter} onThemeSelect={(k) => { setThemeFilter(k); setBuilding("all"); }}
        expirationFilter={expirationFilter} onExpirationFilter={setExpirationFilter}
        tagFilter={tagFilter} onTagFilter={setTagFilter} />}
      </aside>

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {browse && <FolderBar node={current} go={go} canBack={history.index > 0} canForward={history.index + 1 < history.paths.length}
          move={step => {
            if (editDirty.current) { toast.error("Enregistrez ou fermez la fiche en cours."); return; }
            setSearch(""); setSelectedIds(new Set()); setActiveDoc(null);
            setHistory(h => ({ ...h, index: h.index + step }));
          }} />}
        <div className="flex items-center gap-2 px-4 py-3 border-b flex-wrap">
          {explorer && <Button variant="outline" size="sm" onClick={() => {
            setBrowse(!browse); setSelectedIds(new Set()); setBuilding("all"); setThemeFilter("all"); setTagFilter(""); setExpirationFilter("all");
          }}><FolderOpen className="h-4 w-4" />{browse ? "Tous les fichiers" : "Explorateur"}</Button>}
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input value={search} onChange={e => { setSelectedIds(new Set()); setSearch(e.target.value); }}
              placeholder="Rechercher dans les documents…" className="pl-8 pr-8 h-8 text-sm" />
            {contentLoading && (
              <span role="status" aria-label="Recherche dans le contenu des documents en cours" className="absolute right-2.5 top-2.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              </span>
            )}
          </div>
          <NativeSelect aria-label="Filtrer par type de document" options={[{ value: "all", label: "Toutes catégories" }, { value: "review", label: `Classement à vérifier (${pendingCount})` }, ...CATEGORIES_OPTIONS]}
            value={category} onChange={e => { setSelectedIds(new Set()); setCategory(e.target.value); }} className="w-56 max-w-full h-8 text-sm" />
          <div className="flex items-center gap-1">
            <Button aria-label="Affichage en liste" size="icon" variant={viewMode === "list" ? "secondary" : "ghost"} className="h-8 w-8" onClick={() => setViewMode("list")}><List className="h-4 w-4" /></Button>
            <Button aria-label="Affichage en grille" size="icon" variant={viewMode === "grid" ? "secondary" : "ghost"} className="h-8 w-8" onClick={() => setViewMode("grid")}><Grid3X3 className="h-4 w-4" /></Button>
          </div>
          <Button size="sm" variant="outline" onClick={exportCsv} className="gap-1.5 h-8 text-xs hidden sm:flex"><FileDown className="h-3.5 w-3.5" />CSV</Button>
        </div>
        {/* Bulk actions bar */}
        {visibleSelection.length > 0 && (
          <div className="flex items-center gap-2 px-4 py-2 bg-info-soft border-b text-sm flex-wrap">
            <span className="font-medium text-info">{visibleSelection.length} sélectionné{visibleSelection.length > 1 ? "s" : ""}</span>
            <Button size="sm" variant="outline" onClick={() => setBulkRecatOpen(true)} className="h-7 text-xs gap-1"><Tag className="h-3 w-3" />Catégoriser</Button>
            <Button size="sm" variant="outline" onClick={handleBulkDownload} className="h-7 text-xs gap-1"><Download className="h-3 w-3" />Télécharger</Button>
            {process.env.NEXT_PUBLIC_TRANSFER_MENU === "on" && <Button asChild size="sm" variant="outline" className="h-7 text-xs">
              <Link prefetch={false} href={"/transferts?ged=" + visibleSelection.map(encodeURIComponent).join(",")}>Envoyer par lien</Link>
            </Button>}
            {datarooms.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => setBulkDataroomOpen(true)} className="h-7 text-xs gap-1"><Database className="h-3 w-3" />Dataroom</Button>
            )}
            <Button size="sm" variant="outline" onClick={handleBulkDelete} className="h-7 text-xs gap-1 text-destructive border-destructive/30 hover:bg-destructive/10"><Trash2 className="h-3 w-3" />Supprimer</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} className="h-7 text-xs ml-auto">Désélectionner</Button>
          </div>
        )}

        {contentDenied && (
          <p role="status" className="px-4 py-2 border-b text-xs text-muted-foreground bg-muted">
            La recherche dans le contenu des documents est réservée aux gestionnaires : les résultats portent sur le nom, la description, les étiquettes et le résumé IA.
          </p>
        )}
        {contentLimited && (
          <p role="status" className="px-4 py-2 border-b text-xs text-warning bg-warning-soft">
            Résultats limités dans le contenu des documents : affinez la recherche.
          </p>
        )}
        {contentError && (
          <p role="alert" className="px-4 py-2 border-b text-xs text-destructive bg-destructive/10">
            La recherche dans le contenu des documents n&apos;a pas abouti ({contentError}). Les résultats affichés portent seulement sur le nom, la description, les étiquettes et le résumé IA.
          </p>
        )}
        {bulkDeleteReport && (
          <div role="alert" className="flex items-start gap-2 px-4 py-2 bg-destructive/10 border-b text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            <div className="flex-1 space-y-0.5">
              <p className="font-medium">
                {bulkDeleteReport.deleted} document{bulkDeleteReport.deleted > 1 ? "s" : ""} supprimé{bulkDeleteReport.deleted > 1 ? "s" : ""}, {bulkDeleteReport.refused.length} refusé{bulkDeleteReport.refused.length > 1 ? "s" : ""} (restés sélectionnés)
              </p>
              <ul className="text-xs">
                {bulkDeleteReport.refused.map((r, i) => <li key={i}>{r.fileName} : {r.reason}</li>)}
              </ul>
            </div>
            <button aria-label="Fermer le bilan" onClick={() => setBulkDeleteReport(null)} className="flex-shrink-0 hover:opacity-70"><X className="h-4 w-4" /></button>
          </div>
        )}

        <DropArea canLeave={() => !editDirty.current} societyId={societyId} tenantId={tenantId}>
        <div className="flex-1 overflow-auto" key={browse ? current.path : "all"}>
          {browse && !search && category === "all" && current.children.size > 0 && <div className={viewMode === "grid" ? "grid gap-2 border-b p-3 sm:grid-cols-2 xl:grid-cols-3" : "divide-y border-b"}>
            {childrenOf(current).map(child => (
              <button key={child.path} className="flex w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-primary/5" onClick={() => go(child.path)}>
                <FolderOpen className="h-5 w-5 shrink-0 fill-warning-soft text-warning" />
                <span className="flex-1 truncate font-medium">{child.label}</span>
                <span className="text-xs text-muted-foreground">{child.count} fichier{child.count > 1 ? "s" : ""}</span>
              </button>
            ))}
          </div>}
          {sorted.length === 0 && browse && !search && category === "all" && current.children.size > 0 ? null : sorted.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full py-16 text-center">
              <FileText className="h-10 w-10 text-muted-foreground mb-3" />
              <p className="text-muted-foreground text-sm">Aucun document trouvé</p>
            </div>
          ) : viewMode === "grid" ? (
            <div className="p-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {sorted.map(doc => (
                <FileGridCard key={doc.id} doc={doc} selected={selectedIds.has(doc.id)}
                  onSelect={setSelected} onOpen={openDocument} />
              ))}
            </div>
          ) : (
            <table className="w-full text-sm table-fixed">
              <colgroup>
                <col style={{ width: 32 }} />
                <col style={{ width: colWidths.name }} />
                <col className="hidden md:table-column" style={{ width: colWidths.category }} />
                <col className="hidden lg:table-column" style={{ width: colWidths.building }} />
                <col className="hidden xl:table-column" style={{ width: colWidths.size }} />
                <col style={{ width: colWidths.expires }} />
                <col className="hidden sm:table-column" style={{ width: colWidths.added }} />
              </colgroup>
              <thead className="sticky top-0 bg-background z-10 border-b">
                <tr>
                  <th className="w-8 px-3 py-2.5">
                    <Checkbox checked={allSelected} onCheckedChange={() => allSelected ? setSelectedIds(new Set()) : selectAll(sorted)} />
                  </th>
                  <th className="py-2.5 pr-3 text-left relative" style={{ width: colWidths.name }}>
                    <SortHeader label="Nom" sortKey="fileName" current={sortKey} dir={sortDir} onSort={handleSort} />
                    <ResizeHandle onMouseDown={e => startResize("name", e)} />
                  </th>
                  <th className="py-2.5 pr-3 text-left hidden md:table-cell relative" style={{ width: colWidths.category }}>
                    <span className="text-xs font-medium text-muted-foreground">Type de document</span>
                    <ResizeHandle onMouseDown={e => startResize("category", e)} />
                  </th>
                  <th className="py-2.5 pr-3 text-left hidden lg:table-cell relative" style={{ width: colWidths.building }}>
                    <span className="text-xs font-medium text-muted-foreground">Immeuble</span>
                    <ResizeHandle onMouseDown={e => startResize("building", e)} />
                  </th>
                  <th className="py-2.5 pr-3 text-left hidden xl:table-cell relative" style={{ width: colWidths.size }}>
                    <SortHeader label="Taille" sortKey="fileSize" current={sortKey} dir={sortDir} onSort={handleSort} />
                    <ResizeHandle onMouseDown={e => startResize("size", e)} />
                  </th>
                  <th className="py-2.5 pr-3 text-left relative" style={{ width: colWidths.expires }}>
                    <SortHeader label="Expiration" sortKey="expiresAt" current={sortKey} dir={sortDir} onSort={handleSort} />
                    <ResizeHandle onMouseDown={e => startResize("expires", e)} />
                  </th>
                  <th className="py-2.5 pr-3 text-left hidden sm:table-cell relative" style={{ width: colWidths.added }}>
                    <SortHeader label="Ajouté" sortKey="createdAt" current={sortKey} dir={sortDir} onSort={handleSort} />
                    <ResizeHandle onMouseDown={e => startResize("added", e)} />
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map(doc => (
                  <FileRow key={doc.id} doc={doc} selected={selectedIds.has(doc.id)}
                    onSelect={setSelected} onOpen={openDocument} />
                ))}
              </tbody>
            </table>
          )}
        </div>
        </DropArea>
      </div>

      {/* Detail Panel */}
      {activeDoc && (
        <div className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[390px] shrink-0 flex-col overflow-hidden border-l bg-card shadow-lg xl:static xl:w-[360px]">
          <DetailsPanel
            key={activeDoc.id}
            doc={findDocumentById(documents, activeDoc.id) ?? activeDoc}
            societyId={societyId}
            datarooms={datarooms}
            onClose={() => { void openDocument(null); }}
            onRefresh={refresh}
            onEditDirtyChange={handleEditDirtyChange}
          />
        </div>
      )}

      {bulkRecatOpen && (
        <BulkRecategorizeDialog open={bulkRecatOpen} onOpenChange={setBulkRecatOpen}
          docIds={visibleSelection} societyId={societyId}
          onSuccess={async () => { setSelectedIds(new Set()); await refresh(); }} />
      )}

      {bulkDataroomOpen && (
        <BulkDataroomPickerDialog open={bulkDataroomOpen} onOpenChange={setBulkDataroomOpen}
          docIds={visibleSelection} societyId={societyId} datarooms={datarooms}
          onAdded={async () => { setSelectedIds(new Set()); await refresh(); }} />
      )}
    </div>
  );
}
