"use client";

import { uploadStep } from "@/lib/upload-retry";
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ArrowLeft, Loader2, FileUp, FolderOpen, CheckCircle2, X, Upload, File as FileIcon } from "lucide-react";
import Link from "next/link";
import { DOCUMENT_CATEGORY_GROUPS, TENANT_INSURANCE_HINT } from "@/lib/document-categories";
import { cn } from "@/lib/utils";
import { collectDrop, queuedDrop, relativeName, selectLocalFiles, type FolderSelection } from "@/lib/folder-import";
import { encodeFolders } from "@/lib/document-folders";

class UncertainRegistration extends Error {}

type Props = {
  societyId: string;
  buildings: { id: string; name: string; city: string }[];
  lots: { id: string; label: string; buildingId: string }[];
  leases: { id: string; label: string }[];
  tenants: { id: string; label: string }[];
  initialTenantId?: string;
  dropKey?: string;
};

export function UploadDocumentForm({ societyId, buildings, lots, leases, tenants, initialTenantId, dropKey }: Props) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [entityType, setEntityType] = useState<"building" | "lot" | "lease" | "tenant" | "">(initialTenantId ? "tenant" : "");
  const [buildingId, setBuildingId] = useState("");
  const [lotId, setLotId] = useState("");
  const [leaseId, setLeaseId] = useState("");
  const [tenantId, setTenantId] = useState(initialTenantId ?? "");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [initial] = useState(() => queuedDrop(societyId, dropKey));
  const [error, setError] = useState(dropKey && !initial ? "Sélection expirée. Déposez à nouveau vos fichiers." : "");
  const [scanning, setScanning] = useState(false);
  const [ignored, setIgnored] = useState(initial?.ignored ?? []);
  const [mode, setMode] = useState<"file" | "folder">(initial ? "folder" : "file");
  const [folderFiles, setFolderFiles] = useState<File[]>(initial?.files ?? []);
  const [folderName, setFolderName] = useState(initial ? "Dépôt depuis la GED" : "");
  const [currentFileIdx, setCurrentFileIdx] = useState(0);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filteredLots = buildingId ? lots.filter((l) => l.buildingId === buildingId) : lots;
  const totalFiles = mode === "folder" ? folderFiles.length : (file ? 1 : 0);

  function applySelection(result: FolderSelection) {
    setIgnored(result.ignored);
    setError(result.files.length ? "" : "Aucun fichier compatible. Essayez le sélecteur de dossier.");
    if (!result.files.length) { setFile(null); setFolderFiles([]); setFolderName(""); return; }
    if (result.files.length === 1 && !relativeName(result.files[0]).includes("/")) {
      setMode("file");
      setFile(result.files[0]);
      setFolderFiles([]);
      return;
    }
    setMode("folder");
    setFile(null);
    setFolderFiles(result.files);
    const roots = new Set(result.files.map(f => relativeName(f).split("/")[0]));
    setFolderName(roots.size === 1 ? relativeName(result.files[0]).split("/")[0] : "Sélection multiple");
  }

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    if (isLoading || scanning) return;
    setScanning(true);
    try { applySelection(await collectDrop(e.dataTransfer, false)); }
    catch { setFile(null); setFolderFiles([]); setError("Dossier illisible. Utilisez le sélecteur."); }
    finally { setScanning(false); }
  }

  function extractErrorMsg(body: unknown): string {
    if (!body || typeof body !== "object") return "Erreur serveur";
    const obj = body as Record<string, unknown>;
    if (typeof obj.error === "string") return obj.error;
    if (obj.error && typeof obj.error === "object") {
      const nested = obj.error as Record<string, unknown>;
      if (typeof nested.message === "string") return nested.message;
      return JSON.stringify(obj.error);
    }
    if (typeof obj.message === "string") return obj.message;
    return JSON.stringify(body);
  }

  async function uploadOne(f: File, baseFolder: string) {
    const entityFolder = [baseFolder, encodeFolders(relativeName(f))].filter(Boolean).join("/");
    if (entityFolder.length + societyId.length + f.name.length + 30 > 512) {
      throw Error("Chemin trop long. Importez un sous-dossier.");
    }

    // Étape 1 : créer une session TUS sur Supabase (via serveur → pas de CORS)
    const initRes = await uploadStep("/api/storage/tus-create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: f.name, mimeType: f.type, fileSize: f.size, societyId, entityFolder }),
    });
    if (!initRes.ok) {
      const err = await initRes.json().catch(() => ({}));
      throw new Error("Préparation : " + extractErrorMsg(err));
    }
    const { tusUrl, tusToken, storagePath } = await initRes.json() as {
      tusUrl: string;
      tusToken: string;
      storagePath: string;
    };

    // Étape 2 : envoyer le fichier en morceaux de 3,5 Mo (< limite Vercel 4,5 Mo)
    const CHUNK = 3_670_016;
    let offset = 0;
    while (offset < f.size) {
      const slice = f.slice(offset, Math.min(offset + CHUNK, f.size));
      const chunkRes = await uploadStep("/api/storage/tus-patch", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-tus-url": tusUrl,
          "x-tus-token": tusToken,
          "x-upload-offset": String(offset),
        },
        body: slice,
      });
      if (!chunkRes.ok) {
        const err = await chunkRes.json().catch(() => ({}));
        throw new Error("Upload : " + extractErrorMsg(err));
      }
      offset += slice.size;
    }

    // Étape 3 : enregistrer en base
    const regRes = await uploadStep("/api/documents/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storagePath, fileName: f.name, fileSize: f.size, mimeType: f.type,
        category: category || "autre", description: description || null,
        expiresAt: expiresAt || null,
        buildingId: entityType === "building" ? (buildingId || null) : null,
        lotId: entityType === "lot" ? (lotId || null) : null,
        leaseId: entityType === "lease" ? (leaseId || null) : null,
        tenantId: entityType === "tenant" ? (tenantId || null) : null,
      }),
    }).catch(() => { throw new UncertainRegistration(); });
    if (regRes.status >= 500) throw new UncertainRegistration();
    if (!regRes.ok) {
      const err = await regRes.json().catch(() => ({}));
      throw new Error("Enregistrement : " + extractErrorMsg(err));
    }
    return Boolean((await regRes.json().catch(() => null))?.duplicateDetected);
  }

  async function handleSubmit(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const filesToUpload = mode === "folder" ? folderFiles : (file ? [file] : []);
    if (filesToUpload.length === 0) { setError("Veuillez sélectionner un fichier ou un dossier"); return; }
    setError(""); setIsLoading(true); setUploadProgress(0); setCurrentFileIdx(0);
    const baseFolder = entityType === "building" && buildingId ? "buildings/" + buildingId
      : entityType === "lot" && lotId ? "lots/" + lotId
      : entityType === "lease" && leaseId ? "leases/" + leaseId
      : entityType === "tenant" && tenantId ? "tenants/" + tenantId : "general";
    let duplicates = 0;
    const uncertain: string[] = [];
    const failed: File[] = [];
    const messages: string[] = [];
    try {
      for (let i = 0; i < filesToUpload.length; i++) {
        setCurrentFileIdx(i + 1);
        setUploadProgress(Math.round((i / filesToUpload.length) * 100));
        try { if (await uploadOne(filesToUpload[i], baseFolder)) duplicates++; }
        catch (err) {
          if (err instanceof UncertainRegistration) { uncertain.push(relativeName(filesToUpload[i])); continue; }
          failed.push(filesToUpload[i]);
          messages.push(relativeName(filesToUpload[i]) + " · " + (err instanceof Error ? err.message : "Erreur de transfert"));
        }
      }
      if (failed.length || uncertain.length) {
        if (!failed.length) setFile(null);
        if (mode === "folder") setFolderFiles(failed);
        setError([
          uncertain.length ? `Enregistrement incertain pour ${uncertain.length} fichier(s). Vérifiez la GED avant tout nouvel envoi de ${uncertain.join(", ")}.` : "",
          failed.length ? `${failed.length} échec(s). Seuls les fichiers en échec restent sélectionnés. ${messages.slice(0, 3).join(" / ")}` : "",
        ].join(" "));
        return;
      }
      setUploadProgress(100);
      const params = new URLSearchParams({ uploaded: "1" });
      if (duplicates) params.set("duplicates",String(duplicates));
      if (entityType === "tenant" && tenantId) params.set("tenantId", tenantId);
      router.push(`/documents?${params.toString()}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Erreur lors de l'upload");
    } finally {
      setIsLoading(false); setUploadProgress(0);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon"><Link href="/documents"><ArrowLeft className="h-4 w-4" /></Link></Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Ajouter des documents</h1>
          <p className="text-muted-foreground">Importer un fichier ou un dossier entier dans la GED</p>
        </div>
      </div>
      <div className="rounded-2xl border border-border/60 bg-card p-4 shadow-sm">
        <p className="text-sm font-semibold text-[var(--color-brand-deep)]">Pour que l'import soit vraiment utile</p>
        <div className="mt-2 space-y-2 text-sm text-muted-foreground">
          <p>Choisissez une catégorie claire pour faciliter la recherche et les rappels.</p>
          <p>Rattachez le document à un immeuble, un bail ou un locataire dès maintenant pour éviter les pièces orphelines.</p>
          <p>Ajoutez une date d'expiration si le document doit être renouvelé ou surveillé.</p>
        </div>
      </div>
      {error && <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
      {scanning && <p role="status">Lecture des sous-dossiers…</p>}
      {ignored.length > 0 && <details className="text-sm"><summary>{ignored.length} élément(s) ignoré(s)</summary>
        <ul className="max-h-40 overflow-auto">{ignored.map((name, i) => <li key={i}>{name}</li>)}</ul></details>}
      <form onSubmit={handleSubmit}><fieldset disabled={scanning || isLoading} className="min-w-0 space-y-6">
        <div className="flex gap-2">
          <Button type="button" variant={mode === "file" ? "default" : "outline"} size="sm"
            onClick={() => { setMode("file"); setFolderFiles([]); setFolderName(""); }}>
            <FileUp className="h-4 w-4 mr-1" />Fichier unique
          </Button>
          <Button type="button" variant={mode === "folder" ? "default" : "outline"} size="sm"
            onClick={() => { setMode("folder"); setFile(null); }}>
            <FolderOpen className="h-4 w-4 mr-1" />Dossier entier
          </Button>
        </div>
        <Card>
          <CardHeader><CardTitle>{mode === "folder" ? "Dossier *" : "Fichier *"}</CardTitle></CardHeader>
          <CardContent onDragOver={e => e.preventDefault()} onDrop={handleDrop}>
            {mode === "file" && !file && (
              <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-muted-foreground/25 px-6 py-8 text-center cursor-pointer hover:border-primary/40 hover:bg-accent/30 transition-colors"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}

              >
                <FileUp className="h-8 w-8 text-muted-foreground mb-2" />
                <p className="text-sm font-medium">Déposez ici vos fichiers ou dossiers</p>
                <p className="text-xs text-muted-foreground mt-1">PDF, image, Word — max 100 Mo</p>
                <Button variant="outline" size="sm" className="mt-3" type="button">Choisir un fichier</Button>
                <input ref={fileInputRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx" className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f); }} />
              </div>
            )}
            {mode === "file" && file && (
              <div className={cn("flex items-center gap-3 rounded-lg bg-success-soft px-4 py-3")}>
                <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{file.name}</p>
                  <p className="text-xs text-muted-foreground">{(file.size / 1024).toFixed(0)} Ko</p>
                </div>
                <Button aria-label="Retirer le fichier" variant="ghost" size="icon" className="h-6 w-6 shrink-0" type="button"
                  onClick={() => { setFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}>
                  <X className="h-3 w-3" />
                </Button>
              </div>
            )}
            {mode === "folder" && folderFiles.length === 0 && (
              <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-muted-foreground/25 px-6 py-8 text-center cursor-pointer hover:border-primary/40 hover:bg-accent/30 transition-colors"
                onClick={() => folderInputRef.current?.click()}
              >
                <FolderOpen className="h-8 w-8 text-muted-foreground mb-2" />
                <p className="text-sm font-medium">Déposez un ou plusieurs dossiers ici</p>
                <p className="text-xs text-muted-foreground mt-1">Tous les PDF, images et Word seront importés</p>
                <Button variant="outline" size="sm" className="mt-3" type="button">Choisir un dossier</Button>
                <input
                  ref={(el) => { if (el) { (folderInputRef as React.MutableRefObject<HTMLInputElement>).current = el; el.setAttribute("webkitdirectory", ""); } }}
                  type="file" className="hidden" multiple onChange={e => applySelection(selectLocalFiles(Array.from(e.target.files ?? []), false))} />
              </div>
            )}
            {mode === "folder" && folderFiles.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FolderOpen className="h-4 w-4 text-warning" />
                    <span className="text-sm font-medium">{folderName}</span>
                    <span className="text-xs text-muted-foreground">({folderFiles.length} fichier{folderFiles.length > 1 ? "s" : ""})</span>
                  </div>
                  <Button variant="ghost" size="sm" type="button"
                    onClick={() => { setFolderFiles([]); setFolderName(""); if (folderInputRef.current) folderInputRef.current.value = ""; }}>
                    <X className="h-3 w-3 mr-1" />Changer
                  </Button>
                </div>
                <div className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 p-2 space-y-1">
                  {folderFiles.slice(0, 50).map((f, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs py-0.5">
                      <FileIcon className="h-3 w-3 text-muted-foreground shrink-0" />
                      <span className="truncate text-muted-foreground">
                        {relativeName(f)}
                      </span>
                      <span className="ml-auto text-muted-foreground shrink-0">{(f.size / 1024).toFixed(0)} Ko</span>
                    </div>
                  ))}
                  {folderFiles.length > 50 && (
                    <p className="text-xs text-muted-foreground text-center py-1">{'...et '}{folderFiles.length - 50}{' autres'}</p>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Classement</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="category">Catégorie *</Label>
              <select id="category" value={category} onChange={(e) => setCategory(e.target.value)} required
                className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <option value="">Choisir une catégorie...</option>
                {DOCUMENT_CATEGORY_GROUPS.map((group) => (
                  <optgroup key={group.group} label={group.group}>
                    {group.items.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {category === "assurance" && <p className="text-sm text-muted-foreground">{TENANT_INSURANCE_HINT}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="entityType">Rattacher à</Label>
              <select id="entityType" value={entityType}
                onChange={(e) => { setEntityType(e.target.value as typeof entityType); setBuildingId(""); setLotId(""); setLeaseId(""); setTenantId(""); }}
                className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm">
                <option value="">— Aucun rattachement —</option>
                <option value="building">Un immeuble</option>
                <option value="lot">Un lot</option>
                <option value="lease">Un bail</option>
                <option value="tenant">Un locataire</option>
              </select>
            </div>
            {entityType === "building" && (
              <div className="space-y-2">
                <Label htmlFor="buildingId">Immeuble *</Label>
                <select id="buildingId" value={buildingId} onChange={(e) => setBuildingId(e.target.value)} required
                  className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm">
                  <option value="">Sélectionner un immeuble...</option>
                  {buildings.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.city}</option>)}
                </select>
              </div>
            )}
            {entityType === "lot" && (
              <>
                <div className="space-y-2">
                  <Label>Immeuble (filtre)</Label>
                  <select value={buildingId} onChange={(e) => { setBuildingId(e.target.value); setLotId(""); }}
                    className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm">
                    <option value="">Tous les immeubles</option>
                    {buildings.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.city}</option>)}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lotId">Lot *</Label>
                  <select id="lotId" value={lotId} onChange={(e) => setLotId(e.target.value)} required
                    className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm">
                    <option value="">Sélectionner un lot...</option>
                    {filteredLots.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                  </select>
                </div>
              </>
            )}
            {entityType === "lease" && (
              <div className="space-y-2">
                <Label htmlFor="leaseId">Bail *</Label>
                <select id="leaseId" value={leaseId} onChange={(e) => setLeaseId(e.target.value)} required
                  className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm">
                  <option value="">Sélectionner un bail...</option>
                  {leases.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
              </div>
            )}
            {entityType === "tenant" && (
              <div className="space-y-2">
                <Label htmlFor="tenantId">Locataire *</Label>
                <select id="tenantId" value={tenantId} onChange={(e) => setTenantId(e.target.value)} required
                  className="flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm">
                  <option value="">Sélectionner un locataire...</option>
                  {tenants.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Informations complémentaires</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="description">Description</Label>
              <Input id="description" value={description} onChange={(e) => setDescription(e.target.value)}
                placeholder="Ex: Acte notarié signé le 12/03/2024" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="expiresAt">{"Date d’expiration"}</Label>
              <Input id="expiresAt" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
              <p className="text-xs text-muted-foreground">Pour les diagnostics, assurances, contrats à renouveler…</p>
            </div>
          </CardContent>
        </Card>
        {isLoading && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{mode === "folder" ? `Fichier ${currentFileIdx}/${totalFiles}…` : "Envoi en cours…"}</span>
              <span>{uploadProgress}%</span>
            </div>
            <div className="h-2 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-primary transition-all duration-300 rounded-full"
                style={{ width: String(uploadProgress) + "%" }} />
            </div>
          </div>
        )}
        <div className="flex justify-end gap-3">
          <Button asChild variant="outline"><Link href="/documents">Annuler</Link></Button>
          <Button type="submit" disabled={scanning || isLoading || totalFiles === 0}>
            {isLoading
              ? <><Loader2 className="h-4 w-4 animate-spin" />{mode === "folder" ? `${currentFileIdx}/${totalFiles}…` : "En cours…"}</>
              : <><Upload className="h-4 w-4" />{mode === "folder" && totalFiles > 0 ? `Importer ${totalFiles} fichier${totalFiles > 1 ? "s" : ""}` : "Enregistrer le document"}</>
            }
          </Button>
        </div>
      </fieldset></form>
    </div>
  );
}
