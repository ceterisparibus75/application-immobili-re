import { trustedIp } from "@/lib/trusted-ip";
import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { dataroomShareTokenLookup } from "@/lib/dataroom-share-token";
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
}

export function clientIp(req: Request): string {
  return (
    trustedIp(req.headers) ??
    "127.0.0.1"
  );
}

export async function loadEmailRequiredDataroom(
  req: Request,
  token: string,
): Promise<ShareableDataroom | NextResponse> {
  const { success } = await getApiRatelimit().limit(clientIp(req));
  if (!success) {
    return NextResponse.json({ error: "Trop de requêtes. Réessayez dans quelques instants." }, { status: 429 });
  }

  const hash = dataroomShareTokenLookup(token);
  const room = hash
    ? await prisma.dataroom.findUnique({
        where: { shareToken: hash },
        select: {
          id: true,
          societyId: true,
          name: true,
          status: true,
          expiresAt: true,
          password: true,
          accessMode: true,
          shareToken: true,
          society: { select: { name: true } },
        },
      })
    : null;
  const roomScope = checkRoomScope(room);
  if (!roomScope || roomScope === "expired") {
    return NextResponse.json({ error: "Dataroom introuvable ou inactive" }, { status: 404 });
  }
  if (roomScope.accessMode !== "EMAIL_REQUIRED") {
    return NextResponse.json({ error: "Cette dataroom ne demande pas de vérification d'adresse" }, { status: 400 });
  }
  const denial = await checkRoomPassword(req, roomScope.password);
  if (denial) return denial;
  return { id: roomScope.id, societyId: roomScope.societyId, name: roomScope.name, shareToken: roomScope.shareToken, societyName: roomScope.society.name };
}

type RoomScope = { societyId: string; password: string | null; expiresAt: Date | null; status: string };

export function checkRoomScope<T extends RoomScope>(room: T | null) {
  if (!room?.societyId?.trim() || !room.password || !room.expiresAt || room.status !== "ACTIF") return null;
  if (!(new Date(room.expiresAt).getTime() > Date.now())) return "expired" as const;
  return { ...room, password: room.password, expiresAt: room.expiresAt };
}

export async function checkRoomPassword(req: Request, password: string) {
  const typed = req.headers.get("x-dataroom-password");
  if (typed && await bcrypt.compare(typed, password)) return null;
  return NextResponse.json(
    { error: typed ? "Mot de passe incorrect" : "Mot de passe requis", requiresPassword: true },
    { status: 401 },
  );
}
