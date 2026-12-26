import { readWorkspace } from "@/lib/dataroom-workspace";
import { isSocietyStoragePath } from "@/lib/society-storage";
import { trustedIp } from "@/lib/trusted-ip";
/**
 * API publique d'accès à une dataroom — aucune authentification requise.
 * Valide le token, vérifie le mot de passe si applicable, enregistre l'accès,
 * retourne les URLs signées des documents.
 */
import { visiblePieces } from "@/lib/dataroom-vision";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { digestOf, renderPage } from "@/lib/dataroom-page";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { createAuditLog } from "@/lib/audit";
import { sendDataroomAccessEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { consumeEmailQuota } from "@/lib/email-quota";

import { randomUUID } from "node:crypto";

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const access = await getDataroomViewer(req, token);
  if (access instanceof NextResponse) return access;
  const { dataroom, invite, group, viewerEmail, viewerEmailVerified, signer, receiptId } = access;
  const denied = () => NextResponse.json({ error: "Accès indisponible" }, { status: 403 });
  // Durée bornée par la fin du partage, y compris pour les téléchargements.
  const secondsLeft = Math.floor((new Date(dataroom.expiresAt).getTime() - Date.now()) / 1000);
  if (!(secondsLeft > 0)) return NextResponse.json({ error: "Partage expiré" }, { status: 410 });
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

  const visibleDataroomDocuments = visiblePieces(dataroom, group, invite);
  // Lors d'un déclassement, conserver toutes les restrictions et ne pas
  // remplacer les pages protégées par le fichier original.
  const pageTier =
    visibleDataroomDocuments.some((d) => d.rights.previewEnabled) &&
    (await hasDataroomTier(dataroom.societyId, "BUSINESS"));
  const questions = Array.isArray(dataroom.qna) ? dataroom.qna : [];
  const canAsk = !!invite && group?.permission !== "VIEW" && dataroom.qnaEnabled;
  const downloadable = (dd: (typeof visibleDataroomDocuments)[number]) => dd.rights.download;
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
      !supabase ||
      !dd.document.storagePath ||
      !isSocietyStoragePath(dd.document.storagePath, dataroom.societyId)
    )
      return denied();
    // Un changement de droits, de version, de masques ou de session pendant
    // le rendu invalide également la réponse en cours.
    const stillVisible = async (action: "page" | "download") => {
      const current = await getDataroomViewer(req, token);
      if (
        current instanceof NextResponse ||
        current.invite?.id !== invite?.id ||
        current.dataroom.id !== dataroom.id
      )
        return false;
      const live = visiblePieces(current.dataroom, current.group, current.invite).find((d) => d.id === dd.id);
      if (
        !live ||
        live.document.storagePath !== dd.document.storagePath ||
        live.rights.digest !== dd.rights.digest ||
        (live.watermarkEnabled ?? current.dataroom.watermarkEnabled) !==
          (dd.watermarkEnabled ?? dataroom.watermarkEnabled)
      )
        return false;
      return action === "page"
        ? live.rights.previewEnabled && JSON.stringify(live.rights.masks) === JSON.stringify(dd.rights.masks)
        : live.rights.download;
    };
    if (input?.kind === "page") {
      if (
        !pageTier ||
        !dd.rights.previewEnabled ||
        !Number.isInteger(input.page) ||
        input.page < 1 ||
        input.page > 1000
      )
        return denied();
      try {
        const { data } = await supabase.storage.from(bucket).download(dd.document.storagePath);
        if (!data || data.size > 15000000) return denied();
        const bytes = new Uint8Array(await data.arrayBuffer());
        if (dd.rights.digest && digestOf(bytes) !== dd.rights.digest) return denied();
        const mark = [
          dataroom.society.name,
          signer,
          viewerEmailVerified ? viewerEmail : "Visiteur",
          new Date().toISOString().slice(0, 16),
        ]
          .filter(Boolean)
          .join(" · ");
        const rendered = await renderPage(bytes, dd.document.mimeType, input.page, dd.rights.masks, mark);
        if (!(await stillVisible("page"))) return denied();
        if (invite)
          await prisma.dataroomEvent.create({
            data: { invitationId: invite.id, documentId: dd.document.id, kind: "page:" + input.page },
          });
        return new NextResponse(new Uint8Array(rendered.jpeg), {
          headers: {
            "Content-Type": "image/jpeg",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Page-Count": String(rendered.total),
          },
        });
      } catch {
        return NextResponse.json({ error: "Affichage protégé indisponible pour cette page." }, { status: 422 });
      }
    }
    if (!downloadable(dd) || !["view", "download"].includes(input?.kind)) return denied();
    const marked = dd.watermarkEnabled ?? dataroom.watermarkEnabled;
    if (!invite && !marked && !dd.rights.controlled) return denied();
    let result: NextResponse;
    // Une version validée est toujours transmise depuis les octets vérifiés.
    let verified: Uint8Array<ArrayBuffer> | undefined;
    if (dd.rights.digest) {
      const { data } = await supabase.storage.from(bucket).download(dd.document.storagePath);
      if (!data || data.size > 15000000) return denied();
      verified = new Uint8Array(await data.arrayBuffer());
      if (digestOf(verified) !== dd.rights.digest) return denied();
    }
    if (marked) {
      if (dd.document.mimeType !== "application/pdf" || !dd.document.fileSize || dd.document.fileSize > 15000000)
        return NextResponse.json({ error: "Filigrane disponible sur les PDF jusqu’à 15 Mo." }, { status: 422 });
      try {
        const { PDFDocument, StandardFonts, rgb, degrees } = await import("pdf-lib");
        const data = verified
          ? null
          : (await supabase.storage.from(bucket).download(dd.document.storagePath)).data;
        if (!verified && (!data || data.size > 15000000)) return denied();
        const pdf = await PDFDocument.load(verified ?? (await data!.arrayBuffer()));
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
    } else if (verified) {
      const mime = dd.document.mimeType;
      if (!mime || !["application/pdf", "image/png", "image/jpeg"].includes(mime)) return denied();
      result = new NextResponse(new Uint8Array(verified), {
        headers: {
          "Content-Type": mime,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition": "attachment",
        },
      });
    } else {
      const ttl = Math.min(secondsLeft, 30, invite ? Math.floor((+invite.expiresAt - Date.now()) / 1000) : 30);
      if (ttl < 1) return denied();
      const { data } = await supabase.storage
        .from(bucket)
        .createSignedUrl(dd.document.storagePath, ttl, input.kind === "download" ? { download: true } : undefined);
      if (!data) return denied();
      result = NextResponse.json({ url: data.signedUrl }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (dd.rights.controlled && !(await stillVisible("download"))) return denied();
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
      const onDemand = dd.rights.controlled || !!invite || !!(dd.watermarkEnabled ?? dataroom.watermarkEnabled);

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
        previewEnabled: pageTier && dd.rights.previewEnabled,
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
      ndaSignatureId: signer ? receiptId : null,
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
      viewerIp: escapeHtml((clientIp ?? "127.0.0.1").slice(0, 64)),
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
      purpose: dataroom.purpose,
      branding: dataroom.branding,
      ...(dataroom.workspace && await hasDataroomTier(dataroom.societyId, "ENTERPRISE")
        ? { presentation: readWorkspace(dataroom.workspace).presentation } : {}),
      society: dataroom.society,
      description: dataroom.description,
      expiresAt: invite && invite.expiresAt < dataroom.expiresAt ? invite.expiresAt : dataroom.expiresAt,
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
            const currentTitle =
              q.documentId &&
              visibleDataroomDocuments.find((d) => d.document.id === q.documentId)?.document.fileName;
            return [{ question: q.question, answer: q.answer, category: currentTitle || q.category }];
          })
        : [],
      documents,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export const POST = GET;
