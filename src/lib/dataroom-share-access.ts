import {
  signaturePolicy,
  agreementRevision,
  ceremonyScope,
  completedScope,
  type DocuSignPolicy,
} from "./dataroom-signature-policy";
import { agreementText } from "@/lib/dataroom-nda";
import { signedScope, validReceipt } from "@/lib/dataroom-nda-server";
import { DATAROOM_PUBLIC_DOCUMENT_WHERE } from "@/lib/dataroom-documents";
import { visionSelect } from "@/lib/dataroom-vision";
import { verifyViewerToken } from "@/lib/dataroom-viewer";

import { externalGroups } from "./dataroom-policy";
import { trustedIp } from "@/lib/trusted-ip";
import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveShare, viewerScopeHash } from "./dataroom-invitation";
import { getApiRatelimit } from "@/lib/rate-limit";

/**
 * Contrôles communs des routes publiques de vérification d'adresse d'une dataroom
 * (`/api/dataroom/[token]/email-code`, `/verify-email`) : limite par IP, dataroom
 * active, non expirée, en mode « E-mail requis », mot de passe vérifié s'il existe
 * (un visiteur sans mot de passe ne peut pas faire envoyer de code).
 */
export interface ShareableDataroom {
  id: string;
  societyId: string;
  name: string;
  shareToken: string;
  societyName: string;
  invitedEmail?: string;
  invitationId?: string;
  originalHash: string;
  passwordHash: string;
  ndaRequired: boolean;
  ceremony?: { config: DocuSignPolicy; revision: string; sessionKey: string };
}

export function clientIp(req: Request): string {
  return trustedIp(req.headers) ?? "127.0.0.1";
}

export async function loadEmailRequiredDataroom(
  req: Request,
  token: string,
): Promise<ShareableDataroom | NextResponse> {
  const { success } = await getApiRatelimit().limit(clientIp(req));
  if (!success) {
    return NextResponse.json({ error: "Trop de requêtes. Réessayez dans quelques instants." }, { status: 429 });
  }

  const share = await resolveShare(token);
  const room = share
    ? await prisma.dataroom.findUnique({
        where: share!.where,
        select: {
          id: true,
          societyId: true,
          name: true,
          status: true,
          expiresAt: true,
          password: true,
          accessMode: true,
          templateKey: true,
          groups: true,
          invitationsOnly: true,
          ndaRequired: true,
          ndaDocuSign: true,
          shareToken: true,
          society: { select: { name: true } },
        },
      })
    : null;
  const roomScope = checkRoomScope(room);
  if (!roomScope || roomScope === "expired" || (roomScope.invitationsOnly && !share?.invite)) {
    return NextResponse.json({ error: "Dataroom introuvable ou inactive" }, { status: 404 });
  }
  if (share?.invite && !externalGroups(roomScope).some((g) => g.id === share.invite?.groupId))
    return NextResponse.json({ error: "Invitation indisponible" }, { status: 403 });
  if (!share?.invite && !roomScope.ndaRequired && roomScope.accessMode !== "EMAIL_REQUIRED") {
    return NextResponse.json({ error: "Cette dataroom ne demande pas de vérification d'adresse" }, { status: 400 });
  }
  const config = signaturePolicy(roomScope.ndaDocuSign, share?.invite?.groupId);
  if (config === "blocked") return NextResponse.json({ error: "Invitation nominative requise." }, { status: 403 });
  const sessionKey = viewerScopeHash(roomScope.shareToken, share?.invite?.id);
  const revision = config ? agreementRevision(config, roomScope.name, roomScope.society.name) : "";
  const denial = await checkRoomPassword(req, roomScope.password);
  if (denial) return denial;
  return {
    id: roomScope.id,
    societyId: roomScope.societyId,
    name: roomScope.name,
    shareToken: config ? ceremonyScope(sessionKey, revision) : sessionKey,
    ...(config ? { ceremony: { config, revision, sessionKey } } : {}),
    invitedEmail: share?.invite?.email,
    invitationId: share?.invite?.id,
    originalHash: roomScope.shareToken,
    passwordHash: roomScope.password,
    ndaRequired: !config && roomScope.ndaRequired,
    societyName: roomScope.society.name,
  };
}

type RoomScope = { societyId: string; password: string | null; expiresAt: Date | null; status: string };

export function checkRoomScope<T extends RoomScope>(room: T | null) {
  if (!room?.societyId?.trim() || !room.password || !room.expiresAt || room.status !== "ACTIF") return null;
  if (!(new Date(room.expiresAt).getTime() > Date.now())) return "expired" as const;
  return { ...room, password: room.password, expiresAt: room.expiresAt };
}

export async function checkRoomPassword(req: Request, password: string) {
  const typed = req.headers.get("x-dataroom-password");
  if (typed && (await bcrypt.compare(typed, password))) return null;
  return NextResponse.json(
    { error: typed ? "Mot de passe incorrect" : "Mot de passe requis", requiresPassword: true },
    { status: 401 },
  );
}

export async function getDataroomViewer(req: Request, token: string) {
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
                select: visionSelect,
              },
            },
          },
          society: { select: { name: true, logoUrl: true } },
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
  const config = signaturePolicy(dataroom.ndaDocuSign, invite?.groupId);
  if (config === "blocked") return denied();
  const revision = config ? agreementRevision(config, dataroom.name, dataroom.society.name) : "";
  let receiptId = req.headers.get("x-nda-receipt");
  if (!config && dataroom.ndaRequired && (!receiptId || !/^[a-f0-9-]{36}$/.test(receiptId)))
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
      {
        dataroomId: dataroom.id,
        shareTokenHash: config
          ? completedScope(key, revision)
          : dataroom.ndaRequired
            ? signedScope(key, receiptId!)
            : key,
      },
      req.headers.get("x-viewer-token"),
    );
    if (!viewerEmail || (invite && viewerEmail !== invite.email)) {
      return NextResponse.json(
        { error: "Confirmez votre adresse email pour accéder à cette dataroom", requiresEmailVerification: true },
        { status: 401 },
      );
    }
    if (config) {
      if (!invite) return denied();
      const proof = await prisma.dataroomEnvelope.findFirst({
        where: {
          societyId: dataroom.societyId,
          dataroomId: dataroom.id,
          invitationId: invite.id,
          revision,
          email: viewerEmail,
          status: "COMPLETED",
          OR: [{ integrityValid: null }, { integrityValid: true }],
          completedAt: { not: null },
          signedHash: { not: null },
          certificateHash: { not: null },
        },
        select: { id: true, signer: true },
      });
      if (!proof) return denied();
      signer = proof.signer;
      receiptId = proof.id;
    } else if (dataroom.ndaRequired) {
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

  return { dataroom, invite, group, viewerEmail, viewerEmailVerified, signer, receiptId };
}
