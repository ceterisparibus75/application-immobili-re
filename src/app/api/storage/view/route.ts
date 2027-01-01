import { leaseFileVersion } from "@/lib/lease-file-reference";
import { extractSocietyStoragePath } from "@/lib/society-storage";
import { isDangerousFileContent, verifyDocumentMagicBytes, isAllowedDocumentMimeType } from "@/lib/document-upload-security";
import { isBankDocument, bankSelection } from "@/lib/bank-document";
import { prisma } from "@/lib/prisma";
import { createHash } from "node:crypto";
import { writeRequiredAuditLog } from "@/lib/audit";
import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedRouteContext } from "@/lib/api-auth";
import { createClient } from "@supabase/supabase-js";
import { requireSocietyAccess } from "@/lib/permissions";
import { env } from "@/lib/env";
import { normalizeRequestedStoragePath } from "@/lib/storage-paths";
import { resolveServedContent } from "@/lib/storage-content-type";

async function hasAccessToStoragePath(userId: string, cleanPath: string): Promise<boolean> {
  const pathSegments = cleanPath.split("/");
  const rootFolder = pathSegments[0];
  const secondSegment = pathSegments[1];

  // Refuser tout chemin de moins de 2 segments : on ne peut pas autoriser
  // un objet à la racine du bucket sans contexte de propriété.
  if (!rootFolder || !secondSegment) {
    return false;
  }

  // Whitelist explicite des préfixes connus. Tout préfixe inconnu est
  // refusé (closed by default) — empêche qu'un objet hors conventions
  // (`secret/...`) soit téléchargeable.
  const minimum = {
    documents: "GESTIONNAIRE", invoices: "COMPTABLE", quittances: "COMPTABLE",
    leases: "GESTIONNAIRE", diagnostics: "GESTIONNAIRE", portal: "GESTIONNAIRE", logos: "LECTURE",
  } as const;

  if (Object.hasOwn(minimum, rootFolder)) {
    const minRole = minimum[rootFolder as keyof typeof minimum];
    const member = await requireSocietyAccess(userId, secondSegment, {
      minRole,
      module: rootFolder === "logos" ? "dashboard" : rootFolder === "invoices" || rootFolder === "quittances" ? "facturation"
        : rootFolder === "leases" ? "baux" : "documents",
      permission: "read",
    });
    if (!["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(member.role)) {
      if (isBankDocument({ storagePath: cleanPath })) return false;
      const matches = await prisma.document.findMany({
        where: { societyId: secondSegment, OR: [{ storagePath: cleanPath }, { storagePath: null, fileUrl: { contains: cleanPath } }] },
        select: bankSelection,
      });
      if (matches.some(isBankDocument)) return false;
    }
    return true;
  }

  // Temp files : temp/<userId>/... (propre à l'utilisateur) ou temp/<societyId>/...
  if (rootFolder === "temp") {
    if (secondSegment === userId) {
      return true;
    }
    await requireSocietyAccess(userId, secondSegment, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
    return true;
  }

  // Préfixe inconnu → refuser explicitement.
  return false;
}

async function resolveReference(userId: string, params: URLSearchParams) {
  const id = params.get("id");
  const societyId = params.get("societyId");
  const kind = params.get("kind");
  if (!id || !societyId || !kind || !["lease", "diagnostic", "document"].includes(kind)) return null;
  try {
    await requireSocietyAccess(userId, societyId, {
      minRole: "GESTIONNAIRE", module: kind === "lease" ? "baux" : "documents", permission: "read",
    });
  } catch { return null; }
  let raw: string | null | undefined;
  if (kind === "lease") {
    const row = await prisma.lease.findFirst({ where: { id, societyId, deletedAt: null },
      select: { leaseFileUrl: true, leaseFileStoragePath: true } });
    raw = row?.leaseFileStoragePath || row?.leaseFileUrl;
  } else if (kind === "diagnostic") {
    const row = await prisma.diagnostic.findFirst({ where: { id, building: { societyId } },
      select: { fileStoragePath: true, fileUrl: true } });
    raw = row?.fileStoragePath || row?.fileUrl;
  } else {
    const row = await prisma.document.findFirst({ where: { id, societyId, deletedAt: null },
      select: { storagePath: true, fileUrl: true } });
    raw = row?.storagePath || row?.fileUrl;
  }
  return raw ? extractSocietyStoragePath(raw, societyId) : null;
}

export async function GET(req: NextRequest) {
  const context = await requireAuthenticatedRouteContext();
  if (context instanceof NextResponse) return context;

  const params = req.nextUrl.searchParams;
  const path = params.has("kind") ? await resolveReference(context.userId, params) : params.get("path");
  if (params.has("kind") && !path) return new NextResponse(null, { status: 404 });
  if (!path || path.trim() === "") return new NextResponse(null, { status: 400 });
  // Les références historiques sans version continuent de viser le fichier courant.
  const versions = params.getAll("version");
  if (params.has("kind") && versions.length && (versions.length !== 1 || versions[0] !== leaseFileVersion(path))) {
    return new NextResponse("Ce fichier a changé. Rechargez la fiche et vérifiez la nouvelle version.", {
      status: 409,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const forceDownload = req.nextUrl.searchParams.get("dl") === "1";

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    console.error("[storage/view] Variables Supabase manquantes");
    return new NextResponse(null, { status: 503 });
  }

  // Chemin final, contrôlé (propriété) puis transmis tel quel au stockage :
  // tout « % » résiduel, « .. », antislash… est refusé (storage-js ne l'encode pas).
  const cleanPath = normalizeRequestedStoragePath(path);
  if (!cleanPath) {
    return new NextResponse(null, { status: 400 });
  }

  try {
    const allowed = await hasAccessToStoragePath(context.userId, cleanPath);
    if (!allowed) {
      return new NextResponse(null, { status: 403 });
    }
  } catch {
    return new NextResponse(null, { status: 403 });
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
  const fileName = cleanPath.split("/").pop() ?? "document";
  const served = resolveServedContent(fileName, forceDownload);

  // Téléchargement direct — contourne les problèmes de CORS et de policies sur les URLs signées
  const { data: blob, error } = await supabase.storage.from(bucket).download(cleanPath);

  let ab: ArrayBuffer;
  if (error || !blob) {
    console.error("[storage/view] download error:", error?.name);
    // Repli : lecture via une URL signée, toujours relayée par cette route (pas de
    // redirection : le type de contenu servi resterait celui du stockage).
    const { data: signed, error: signedErr } = await supabase.storage.from(bucket).createSignedUrl(cleanPath, 3600);
    if (signedErr || !signed?.signedUrl) {
      console.error("[storage/view] signedUrl error:", signedErr?.message);
      return new NextResponse(null, { status: 404 });
    }
    const proxied = await fetch(signed.signedUrl).catch(() => null);
    if (!proxied?.ok) return new NextResponse(null, { status: 404 });
    ab = await proxied.arrayBuffer();
  } else {
    ab = await blob.arrayBuffer();
  }

  const bytes = new Uint8Array(ab);
  if (isDangerousFileContent(bytes) || (isAllowedDocumentMimeType(served.contentType) && !verifyDocumentMagicBytes(bytes, served.contentType))) {
    return new NextResponse(null, { status: 415 });
  }
  const headers: Record<string, string> = {
    "Content-Type": served.contentType,
    "Cache-Control": "private, no-store",
    "Content-Length": String(ab.byteLength),
    "X-Content-Type-Options": "nosniff",
  };
  if (served.attachment) {
    headers["Content-Disposition"] = `attachment; filename="${encodeURIComponent(fileName)}"`;
  }

  const [folder, societyId] = cleanPath.split("/");
  if (!(folder === "temp" && societyId === context.userId)) {
    try {
      await writeRequiredAuditLog({
        societyId, userId: context.userId, action: "EXPORT", entity: "StorageObject",
        entityId: createHash("sha256").update(cleanPath).digest("hex"),
        details: { event: served.attachment ? "DOCUMENT_DOWNLOAD" : "DOCUMENT_VIEW", result: "served" },
      });
    } catch {
      console.error("[storage/view] audit unavailable");
      return new NextResponse(null, {
        status: 503,
        headers: { "Cache-Control": "private, no-store" },
      });
    }
  }
  return new NextResponse(ab, { headers });
}
