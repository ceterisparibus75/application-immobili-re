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
  const denial = await checkRoomPassword(req, roomScope.password);
  if (denial) return denial;
  return {
    id: roomScope.id,
    societyId: roomScope.societyId,
    name: roomScope.name,
    shareToken: viewerScopeHash(roomScope.shareToken, share?.invite?.id),
    invitedEmail: share?.invite?.email,
    invitationId: share?.invite?.id,
    originalHash: roomScope.shareToken,
    passwordHash: roomScope.password,
    ndaRequired: roomScope.ndaRequired,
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
