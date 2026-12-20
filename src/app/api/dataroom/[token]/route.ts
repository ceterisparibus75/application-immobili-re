/**
 * API publique d'accès à une dataroom — aucune authentification requise.
 * Valide le token, vérifie le mot de passe si applicable, enregistre l'accès,
 * retourne les URLs signées des documents.
 */
import { isBankDocument, bankMetadata } from "@/lib/bank-document";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import { createAuditLog } from "@/lib/audit";
import { sendDataroomAccessEmail } from "@/lib/email";
import { getApiRatelimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { consumeEmailQuota } from "@/lib/email-quota";
import { DATAROOM_PUBLIC_DOCUMENT_WHERE } from "@/lib/dataroom-documents";
import { dataroomShareTokenLookup } from "@/lib/dataroom-share-token";
import { verifyViewerToken } from "@/lib/dataroom-viewer";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;

  // Rate limiting par IP
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "127.0.0.1";
  const limiter = getApiRatelimit();
  const { success: rateLimitOk } = await limiter.limit(ip);
  if (!rateLimitOk) {
    return NextResponse.json(
      { error: "Trop de requêtes. Réessayez dans quelques instants." },
      { status: 429 }
    );
  }

  // Seule l'empreinte du jeton est stockée (src/lib/dataroom-share-token.ts) ; un
  // jeton mal formé (ancien CUID compris) ne déclenche aucune requête.
  const shareTokenHash = dataroomShareTokenLookup(token);
  const dataroom = shareTokenHash
    ? await prisma.dataroom.findUnique({
    where: { shareToken: shareTokenHash },
    include: {
      documents: {
        // Documents supprimés (corbeille) et masqués exclus d'office — règle commune
        // avec l'administration (A270, src/lib/dataroom-documents.ts).
        where: DATAROOM_PUBLIC_DOCUMENT_WHERE,
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        include: {
          document: {
            select: {
              id: true,
              societyId: true,
              ...bankMetadata,
              parentDocument: { select: bankMetadata },
              versions: { select: bankMetadata },
              fileSize: true,
              mimeType: true,
              description: true,
            },
          },
        },
      },
      creator: { select: { email: true } },
    },
  })
    : null;

  if (!dataroom?.password || !dataroom.expiresAt || dataroom.status !== "ACTIF") {
    return NextResponse.json({ error: "Dataroom introuvable ou inactive" }, { status: 404 });
  }

  if (dataroom.expiresAt && new Date(dataroom.expiresAt) <= new Date()) {
    return NextResponse.json({ error: "Cette dataroom a expiré" }, { status: 410 });
  }

  // Adresse du visiteur (revue de sécurité du 20/12/2026, constat 6) :
  //  - mode « E-mail requis » : seule l'adresse VÉRIFIÉE par code compte, lue dans le
  //    jeton de visiteur signé (src/lib/dataroom-viewer.ts) — l'en-tête x-viewer-email
  //    est ignoré ;
  //  - mode « Lien » : adresse facultative, déclarée par le visiteur (non vérifiée).
  let viewerEmail: string | null;
  let viewerEmailVerified = false;
  if (dataroom.accessMode === "EMAIL_REQUIRED") {
    viewerEmail = verifyViewerToken(
      { dataroomId: dataroom.id, shareTokenHash: dataroom.shareToken },
      req.headers.get("x-viewer-token"),
    );
    if (!viewerEmail) {
      return NextResponse.json(
        { error: "Confirmez votre adresse email pour accéder à cette dataroom", requiresEmailVerification: true },
        { status: 401 },
      );
    }
    viewerEmailVerified = true;
  } else {
    // En-tête fourni par le visiteur : longueur bornée, jamais réinjecté tel quel en HTML.
    const rawViewerEmail = req.headers.get("x-viewer-email")?.trim() || null;
    viewerEmail = rawViewerEmail ? rawViewerEmail.slice(0, 254) : null;
  }

  // Vérification du mot de passe si protégée
  if (dataroom.password) {
    const authHeader = req.headers.get("x-dataroom-password");
    if (!authHeader) {
      return NextResponse.json({ error: "Mot de passe requis", requiresPassword: true }, { status: 401 });
    }
    const valid = await bcrypt.compare(authHeader, dataroom.password);
    if (!valid) {
      return NextResponse.json({ error: "Mot de passe incorrect", requiresPassword: true }, { status: 401 });
    }
  }

  // Durée bornée par la fin du partage, y compris pour les téléchargements.
  const secondsLeft = Math.floor((new Date(dataroom.expiresAt).getTime() - Date.now()) / 1000);
  if (!(secondsLeft > 0)) return NextResponse.json({ error: "Partage expiré" }, { status: 410 });
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

  const visibleDataroomDocuments = dataroom.documents.filter(
    (dd) =>
      dd.accessLevel !== "HIDDEN" &&
      // Défense en profondeur : seul un document de la société de la dataroom est exposé.
      dd.document.societyId === dataroom.societyId && !isBankDocument(dd.document)
  );
  const documents = await Promise.all(
    visibleDataroomDocuments.map(async (dd) => {
      let signedUrl: string | null = null;
      const documentAllowsDownload = dd.allowDownload ?? dataroom.allowDownload;

      if (dd.document.storagePath && supabase) {
        // Sans droit de téléchargement, l'URL ne sert qu'à la consultation : durée réduite.
        const { data } = await supabase.storage
          .from(bucket)
          .createSignedUrl(dd.document.storagePath, Math.min(secondsLeft, documentAllowsDownload ? 3600 : 600));
        signedUrl = data?.signedUrl ?? null;
      }

      return {
        id: dd.document.id,
        fileName: dd.document.fileName,
        fileSize: dd.document.fileSize,
        mimeType: dd.document.mimeType,
        category: dd.document.category,
        description: dd.document.description,
        signedUrl,
        sortOrder: dd.sortOrder,
        allowDownload: documentAllowsDownload,
        watermarkEnabled: dd.watermarkEnabled ?? dataroom.watermarkEnabled,
      };
    })
  );

  // Enregistrer l'accès + incrémenter le compteur
  const clientIp =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    null;
  const viewerName = req.headers.get("x-viewer-name")?.slice(0, 200) ?? null;

  await Promise.all([
    prisma.dataroomAccess.create({
      data: {
        dataroomId: dataroom.id,
        ipAddress: clientIp,
        viewerName,
        viewerEmail,
      },
    }),
    prisma.dataroom.update({
      where: { id: dataroom.id },
      data: {
        accessCount: { increment: 1 },
        lastAccessedAt: new Date(),
      },
    }),
  ]);

  await createAuditLog({
    societyId: dataroom.societyId, action: "EXPORT", entity: "Dataroom", entityId: dataroom.id,
    details: { event: "SHARE_VIEW", viewerEmailVerified, signedUrlsIssued: documents.filter(d => d.signedUrl).length },
  });

  // Notifier le créateur par email (non bloquant) — dans la limite du plafond
  // quotidien de la société (un visiteur ne peut pas inonder sa boîte).
  if (dataroom.creator?.email && !(await consumeEmailQuota(dataroom.societyId))) {
    const appUrl = env.AUTH_URL ?? "https://app.example.com";
    void sendDataroomAccessEmail({
      to: dataroom.creator.email,
      dataroomName: dataroom.name,
      // Valeurs contrôlées par le visiteur (en-têtes) : échappées avant le gabarit HTML.
      viewerIp: escapeHtml(ip.slice(0, 64)),
      viewerEmail: viewerEmail ? escapeHtml(viewerEmail) : null,
      viewerEmailVerified,
      accessedAt: new Date().toLocaleString("fr-FR"),
      dataroomUrl: `${appUrl}/dataroom/${dataroom.id}`,
    }).catch((err) => console.error("[dataroom] email notification failed:", err));
  }

  return NextResponse.json({
    id: dataroom.id,
    name: dataroom.name,
    description: dataroom.description,
    expiresAt: dataroom.expiresAt,
    allowDownload: dataroom.allowDownload,
    watermarkEnabled: dataroom.watermarkEnabled,
    documents,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
