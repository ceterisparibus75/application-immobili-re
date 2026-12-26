import { agreementText } from "@/lib/dataroom-nda";
import { signedScope, validReceipt } from "@/lib/dataroom-nda-server";
import { isSocietyStoragePath } from "@/lib/society-storage";
import { trustedIp } from "@/lib/trusted-ip";
/**
 * API publique d'accès à une dataroom — aucune authentification requise.
 * Valide le token, vérifie le mot de passe si applicable, enregistre l'accès,
 * retourne les URLs signées des documents.
 */
import { isBankDocument, bankMetadata } from "@/lib/bank-document";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { checkRoomScope, checkRoomPassword } from "@/lib/dataroom-share-access";
import { createAuditLog } from "@/lib/audit";
import { sendDataroomAccessEmail } from "@/lib/email";
import { getApiRatelimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { consumeEmailQuota } from "@/lib/email-quota";
import { DATAROOM_PUBLIC_DOCUMENT_WHERE } from "@/lib/dataroom-documents";
import { resolveShare, viewerScopeHash } from "@/lib/dataroom-invitation";
import { canList, externalGroups } from "@/lib/dataroom-policy";
import { randomUUID } from "node:crypto";
import { bankRelations } from "@/lib/bank-document";
import { verifyViewerToken } from "@/lib/dataroom-viewer";

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  // Rate limiting par IP
  const ip = trustedIp(req.headers) ?? "127.0.0.1";
  const limiter = getApiRatelimit();
  const { success: rateLimitOk } = await limiter.limit(ip);
  if (!rateLimitOk) {
    return NextResponse.json({ error: "Trop de requêtes. Réessayez dans quelques instants." }, { status: 429 });
  }

  // Seule l'empreinte du jeton est stockée (src/lib/dataroom-share-token.ts) ; un
  // jeton mal formé (ancien CUID compris) ne déclenche aucune requête.
  const share = await resolveShare(token);
  const invite = share?.invite;
  const candidate = share
    ? await prisma.dataroom.findUnique({
        where: share.where,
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
                  ...bankRelations,
                  fileSize: true,
                  mimeType: true,
                  description: true,
                },
              },
            },
          },
          society: { select: { name: true } },
          creator: { select: { email: true } },
        },
      })
    : null;

  const dataroom = checkRoomScope(candidate);
  if (!dataroom) {
    return NextResponse.json({ error: "Dataroom introuvable ou inactive" }, { status: 404 });
  }

  if (dataroom === "expired") {
    return NextResponse.json({ error: "Cette dataroom a expiré" }, { status: 410 });
  }

  const group = invite ? externalGroups(dataroom).find((g) => g.id === invite.groupId) : null;
  const denied = () => NextResponse.json({ error: "Accès indisponible" }, { status: 403 });
  if ((invite && !group) || (!invite && dataroom.invitationsOnly)) return denied();
  const receiptId = req.headers.get("x-nda-receipt");
  if (dataroom.ndaRequired && (!receiptId || !/^[a-f0-9-]{36}$/.test(receiptId)))
    return NextResponse.json({ error: "Signez l’accord de confidentialité" }, { status: 403 });
  // Adresse du visiteur (revue de sécurité du 20/12/2026, constat 6) :
  //  - mode « E-mail requis » : seule l'adresse VÉRIFIÉE par code compte, lue dans le
  //    jeton de visiteur signé (src/lib/dataroom-viewer.ts) — l'en-tête x-viewer-email
  //    est ignoré ;
  //  - mode « Lien » : adresse facultative, déclarée par le visiteur (non vérifiée).
  let viewerEmail: string | null;
  let viewerEmailVerified = false;
  let signer: string | undefined;
  const key = viewerScopeHash(dataroom.shareToken, invite?.id);
  if (dataroom.ndaRequired || invite || dataroom.accessMode === "EMAIL_REQUIRED") {
    viewerEmail = verifyViewerToken(
      { dataroomId: dataroom.id, shareTokenHash: dataroom.ndaRequired ? signedScope(key, receiptId!) : key },
      req.headers.get("x-viewer-token"),
    );
    if (!viewerEmail || (invite && viewerEmail !== invite.email)) {
      return NextResponse.json(
        { error: "Confirmez votre adresse email pour accéder à cette dataroom", requiresEmailVerification: true },
        { status: 401 },
      );
    }
    if (dataroom.ndaRequired) {
      const receipt = await prisma.dataroomSignature.findFirst({
        where: { id: receiptId!, dataroomId: dataroom.id, invitationId: invite?.id ?? null, email: viewerEmail },
      });
      if (!receipt || !validReceipt(receipt, agreementText(dataroom.society.name, dataroom.name))) return denied();
      signer = receipt.signer;
    }
    viewerEmailVerified = true;
  } else {
    // En-tête fourni par le visiteur : longueur bornée, jamais réinjecté tel quel en HTML.
    const rawViewerEmail = req.headers.get("x-viewer-email")?.trim() || null;
    viewerEmail = rawViewerEmail ? rawViewerEmail.slice(0, 254) : null;
  }

  const denial = await checkRoomPassword(req, dataroom.password);
  if (denial) return denial;

  // Durée bornée par la fin du partage, y compris pour les téléchargements.
  const secondsLeft = Math.floor((new Date(dataroom.expiresAt).getTime() - Date.now()) / 1000);
  if (!(secondsLeft > 0)) return NextResponse.json({ error: "Partage expiré" }, { status: 410 });
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

  const visibleDataroomDocuments = dataroom.documents.filter(
    (dd) =>
      canList(dd, group?.id) &&
      // Défense en profondeur : seul un document de la société de la dataroom est exposé.
      dd.document.societyId === dataroom.societyId &&
      !isBankDocument(dd.document),
  );
  const questions = Array.isArray(dataroom.qna) ? dataroom.qna : [];
  const canAsk = !!invite && group?.permission !== "VIEW" && dataroom.qnaEnabled;
  const downloadable = (dd: (typeof visibleDataroomDocuments)[number]) =>
    dataroom.allowDownload === true && dd.allowDownload !== false && (!group || group.permission === "VIEW_DOWNLOAD");
  if (invite) {
    const live = await prisma.dataroomInvitation.updateMany({
      where: {
        id: invite.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        room: { status: "ACTIF", shareToken: dataroom.shareToken },
      },
      data: { openedAt: new Date() },
    });
    if (!live.count) return denied();
  }
  if (req.method === "POST") {
    if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
      if (!invite || group?.permission !== "CONTRIBUTE") return denied();
      const { receiveContribution } = await import("@/lib/dataroom-contribution");
      return receiveContribution(req, invite.id, dataroom.id, dataroom.societyId);
    }
    const input = await req.json().catch(() => null);
    const dd = visibleDataroomDocuments.find((d) => d.document.id === input?.documentId);
    if (
      input?.kind === "question" &&
      canAsk &&
      invite &&
      typeof input.text === "string" &&
      input.text.trim().length >= 3 &&
      input.text.length <= 1500 &&
      (!input.documentId || dd)
    ) {
      const question = {
        id: randomUUID(),
        category: dd?.document.fileName ?? "Général",
        documentId: dd?.document.id ?? null,
        question: input.text.trim(),
        askedAt: new Date().toISOString(),
        askedBy: invite.email,
        invitationId: invite.id,
        status: "OUVERTE",
      };
      const count =
        await prisma.$executeRaw`UPDATE "Dataroom" SET qna=COALESCE(NULLIF(qna,'null'::jsonb),'[]'::jsonb) || ${JSON.stringify([question])}::jsonb, "updatedAt"=NOW() WHERE id=${dataroom.id} AND "qnaEnabled" AND status='ACTIF' AND jsonb_array_length(COALESCE(NULLIF(qna,'null'::jsonb),'[]'::jsonb))<1000`;
      return count ? NextResponse.json({ question: question.question }) : denied();
    }
    if (
      !dd ||
      !downloadable(dd) ||
      !supabase ||
      !dd.document.storagePath ||
      !isSocietyStoragePath(dd.document.storagePath, dataroom.societyId) ||
      !["view", "download"].includes(input?.kind)
    )
      return denied();
    const marked = dd.watermarkEnabled ?? dataroom.watermarkEnabled;
    if (!invite && !marked) return denied();
    let result: NextResponse;
    if (marked) {
      if (dd.document.mimeType !== "application/pdf" || !dd.document.fileSize || dd.document.fileSize > 15000000)
        return NextResponse.json({ error: "Filigrane disponible sur les PDF jusqu’à 15 Mo." }, { status: 422 });
      try {
        const { PDFDocument, StandardFonts, rgb, degrees } = await import("pdf-lib");
        const { data } = await supabase.storage.from(bucket).download(dd.document.storagePath);
        if (!data || data.size > 15000000) return denied();
        const pdf = await PDFDocument.load(await data.arrayBuffer());
        const font = await pdf.embedFont(StandardFonts.Helvetica);
        const label = (
          "CONFIDENTIEL · " +
          (invite?.email ?? (viewerEmailVerified ? viewerEmail : "Visiteur")) +
          " · " +
          new Date().toISOString().slice(0, 10)
        ).replace(/[^ -~·]/g, "?");
        for (const page of pdf.getPages())
          page.drawText(label, {
            font,
            x: 20,
            y: page.getHeight() / 3,
            rotate: degrees(25),
            size: Math.min(18, page.getWidth() / (label.length * 0.65)),
            opacity: 0.35,
            color: rgb(0.25, 0.3, 0.4),
          });
        result = new NextResponse(new Uint8Array(await pdf.save()), {
          headers: { "Content-Type": "application/pdf", "Cache-Control": "private, no-store" },
        });
      } catch {
        return NextResponse.json({ error: "Impossible d’apposer le filigrane." }, { status: 422 });
      }
    } else {
      const ttl = Math.min(secondsLeft, 30, Math.floor((+invite!.expiresAt - Date.now()) / 1000));
      if (ttl < 1) return denied();
      const { data } = await supabase.storage
        .from(bucket)
        .createSignedUrl(dd.document.storagePath, ttl, input.kind === "download" ? { download: true } : undefined);
      if (!data) return denied();
      result = NextResponse.json({ url: data.signedUrl }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (invite)
      await prisma.dataroomEvent.create({
        data: { invitationId: invite.id, documentId: dd.document.id, kind: input.kind },
      });
    return result;
  }
  const documents = await Promise.all(
    visibleDataroomDocuments.map(async (dd) => {
      let signedUrl: string | null = null;
      const documentAllowsDownload = downloadable(dd);
      const onDemand = !!invite || !!(dd.watermarkEnabled ?? dataroom.watermarkEnabled);

      if (
        !onDemand &&
        documentAllowsDownload &&
        dd.document.storagePath &&
        isSocietyStoragePath(dd.document.storagePath, dataroom.societyId) &&
        supabase
      ) {
        const { data } = await supabase.storage
          .from(bucket)
          .createSignedUrl(dd.document.storagePath, Math.min(secondsLeft, 3600));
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
        onDemand: onDemand && documentAllowsDownload,
        section: dd.section,
        sortOrder: dd.sortOrder,
        allowDownload: documentAllowsDownload,
        watermarkEnabled: dd.watermarkEnabled ?? dataroom.watermarkEnabled,
      };
    }),
  );

  // Enregistrer l'accès + incrémenter le compteur
  const clientIp = trustedIp(req.headers) ?? null;
  const viewerName = signer ?? req.headers.get("x-viewer-name")?.slice(0, 200) ?? null;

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
      where: { id: dataroom.id, societyId: dataroom.societyId },
      data: {
        accessCount: { increment: 1 },
        lastAccessedAt: new Date(),
      },
    }),
  ]);

  await createAuditLog({
    societyId: dataroom.societyId,
    action: "EXPORT",
    entity: "Dataroom",
    entityId: dataroom.id,
    details: {
      event: "SHARE_VIEW",
      ndaSignatureId: dataroom.ndaRequired ? receiptId : null,
      viewerEmailVerified,
      signedUrlsIssued: documents.filter((d) => d.signedUrl).length,
    },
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

  return NextResponse.json(
    {
      id: dataroom.id,
      name: dataroom.name,
      description: dataroom.description,
      expiresAt: dataroom.expiresAt,
      allowDownload: dataroom.allowDownload,
      watermarkEnabled: dataroom.watermarkEnabled,
      canContribute: group?.permission === "CONTRIBUTE",
      canAsk,
      questions: canAsk
        ? questions.flatMap((q) => {
            if (
              !q ||
              typeof q !== "object" ||
              Array.isArray(q) ||
              q.invitationId !== invite?.id ||
              (q.documentId && !visibleDataroomDocuments.some((d) => d.document.id === q.documentId))
            )
              return [];
            return [{ question: q.question, answer: q.answer, category: q.category }];
          })
        : [],
      documents,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export const POST = GET;
