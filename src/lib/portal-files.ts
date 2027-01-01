import type { Prisma } from "@/generated/prisma/client";
import { activeEvidence } from "./recipient-scope";
import { isDangerousFileContent, isAllowedDocumentMimeType, verifyDocumentMagicBytes } from "./document-upload-security";
import { isBankDocument, bankMetadata } from "@/lib/bank-document";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { currentDocumentFile } from "@/lib/document-current-version";
import { downloadSocietyStorageFile, extractSocietyStoragePath, isSocietyStorageConfigured } from "@/lib/society-storage";
import { resolveServedContent } from "@/lib/storage-content-type";
import type { PortalTenantContext } from "@/lib/portal-tenant";

/**
 * Fichiers servis au locataire par le portail (A221, 17/12/2026).
 *
 * Le portail ne réutilise JAMAIS l'URL signée de 24 h enregistrée au dépôt
 * (`Document.fileUrl`, `Lease.leaseFileUrl`) : elle périme le lendemain. Chaque
 * consultation passe par une route du portail qui vérifie la session, vérifie que
 * le document appartient au locataire (anti-IDOR : société, locataire ou bail du
 * locataire, document non supprimé) et relit le fichier dans le stockage. Modèle :
 * `GET /api/portal/insurance-file`.
 */

/** Adresse de consultation d'un document de la GED depuis le portail. */
export function portalDocumentFileHref(documentId: string): string {
  return `/api/portal/documents/${encodeURIComponent(documentId)}/file`;
}

/** Adresse de consultation du contrat de bail depuis le portail. */
export function portalLeaseFileHref(leaseId: string): string {
  return `/api/portal/leases/${encodeURIComponent(leaseId)}/file`;
}

/** Le bail a-t-il un contrat consultable (chemin brut ou ancienne URL) ? */
export function leaseHasFile(lease: { leaseFileStoragePath?: string | null; leaseFileUrl?: string | null }): boolean {
  if (lease.leaseFileStoragePath?.includes("/reprise-interne-")) return false;
  return !!(lease.leaseFileStoragePath || lease.leaseFileUrl);
}

export type PortalFile = { path: string; fileName: string };

const VERSION_SELECT = { ...bankMetadata, id: true, societyId: true, tenantId: true, leaseId: true,
  fileUrl: true, versionNumber: true, mimeType: true, expiresAt: true } as const;
const documentSelect = { ...VERSION_SELECT, createdAt: true,
  versions: { where: { deletedAt: null }, select: VERSION_SELECT } } as const;

function recipientDocuments({ societyId, tenantId }: PortalTenantContext) {
  const lease = { tenantId, societyId, deletedAt: null };
  return {
    societyId, deletedAt: null, versionOf: null,
    OR: [{ tenantId }, { lease }],
    AND: [
      { OR: [{ tenantId: null }, { tenantId }] },
      { OR: [{ leaseId: null }, { lease }] },
    ],
  };
}

async function project(portal: PortalTenantContext, docs: Prisma.DocumentGetPayload<{ select: typeof documentSelect }>[]) {
  if (!docs.length) return [];
  const { societyId, tenantId, email } = portal;
  const grants = await prisma.portalDocumentGrant.findMany({
    where: { societyId, tenantId, email: email.trim().toLowerCase(), documentId: { in: docs.map(d => d.id) } },
  });
  const allowed = new Map(grants.filter(g => activeEvidence(g, portal)).map(g => [g.documentId, g.versionId]));
  return docs.flatMap(doc => {
    if (doc.societyId !== societyId || (doc.tenantId && doc.tenantId !== tenantId)) return [];
    if (!allowed.has(doc.id) || isBankDocument(doc) || doc.storagePath?.includes("/reprise-interne-")) return [];
    const current = currentDocumentFile(doc);
    const matches = [doc, ...doc.versions].filter(v => v.versionNumber === current.versionNumber);
    if (matches.length !== 1 || current.id !== allowed.get(doc.id)) return [];
    const version = matches[0];
    if (version.societyId !== societyId || (version.tenantId && version.tenantId !== tenantId) ||
        (version.leaseId && version.leaseId !== doc.leaseId) ||
        [doc, version].some(v => v.expiresAt && v.expiresAt.getTime() <= Date.now()) ||
        [doc, version].some(v => /^(?:note|commentaire|interne|prive|privé|facture|quittance)(?:$|[ _-])/i.test(v.category?.trim() ?? ""))) return [];
    const path = extractSocietyStoragePath(current.storagePath ?? current.fileUrl, societyId);
    if (!path || path.includes("/reprise-interne-")) return [];
    return [{ id: doc.id, versionId: current.id, path, fileName: current.fileName,
      leaseId: doc.leaseId, category: doc.category, description: null, createdAt: doc.createdAt }];
  });
}

export async function recipientSummary(portal: PortalTenantContext) {
  const docs = await prisma.document.findMany({
    where: recipientDocuments(portal), select: documentSelect, orderBy: { createdAt: "desc" },
  });
  return project(portal, docs);
}

export async function resolvePortalDocumentFile(portal: PortalTenantContext, documentId: string) {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, ...recipientDocuments(portal) }, select: documentSelect,
  });
  return doc ? (await project(portal, [doc]))[0] ?? null : null;
}

/** Contrat d'un bail du locataire de la session (non supprimé), ou null. */
export async function resolvePortalLeaseFile(portal: PortalTenantContext, leaseId: string): Promise<PortalFile | null> {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, tenantId: portal.tenantId, societyId: portal.societyId, deletedAt: null },
    select: { leaseFileStoragePath: true, leaseFileUrl: true },
  });
  if (!lease || !leaseHasFile(lease)) return null;
  const path =
    (lease.leaseFileStoragePath && extractSocietyStoragePath(lease.leaseFileStoragePath, portal.societyId)) ||
    (lease.leaseFileUrl && extractSocietyStoragePath(lease.leaseFileUrl, portal.societyId)) ||
    null;
  if (!path) return null;
  return { path, fileName: path.split("/").pop() || "bail.pdf" };
}

/**
 * Relit le fichier dans le stockage de la société et le sert sans cache partagé
 * (`private, no-store`). Types non affichables servis en téléchargement.
 */
export async function servePortalFile(
  file: PortalFile,
  societyId: string,
  options: { download?: boolean } = {},
): Promise<NextResponse> {
  // Stockage non configuré : 503 explicite, pas « Fichier introuvable » (le fichier existe).
  if (!isSocietyStorageConfigured()) {
    return NextResponse.json(
      { error: "Stockage non configuré : le fichier ne peut pas être ouvert pour le moment." },
      { status: 503 },
    );
  }
  const downloaded = await downloadSocietyStorageFile(file.path, societyId);
  if (!downloaded) {
    return NextResponse.json({ error: "Fichier introuvable" }, { status: 404 });
  }
  const served = resolveServedContent(file.fileName, options.download ?? false);
  const bytes = new Uint8Array(downloaded.buffer);
  if (isDangerousFileContent(bytes) || (isAllowedDocumentMimeType(served.contentType) &&
      !verifyDocumentMagicBytes(bytes, served.contentType))) {
    return new NextResponse(null, { status: 415 });
  }
  const headers: Record<string, string> = {
    "Content-Type": served.contentType,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": String(downloaded.buffer.byteLength),
  };
  const disposition = served.attachment ? "attachment" : "inline";
  headers["Content-Disposition"] = `${disposition}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`;
  return new NextResponse(bytes, { status: 200, headers });
}
