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
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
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
  if (!room?.password || !room.expiresAt || room.status !== "ACTIF" || (room.expiresAt && room.expiresAt <= new Date())) {
    return NextResponse.json({ error: "Dataroom introuvable ou inactive" }, { status: 404 });
  }
  if (room.accessMode !== "EMAIL_REQUIRED") {
    return NextResponse.json({ error: "Cette dataroom ne demande pas de vérification d'adresse" }, { status: 400 });
  }
  if (room.password) {
    const typed = req.headers.get("x-dataroom-password");
    if (!typed || !(await bcrypt.compare(typed, room.password))) {
      return NextResponse.json({ error: "Mot de passe incorrect", requiresPassword: true }, { status: 401 });
    }
  }
  return { id: room.id, societyId: room.societyId, name: room.name, shareToken: room.shareToken, societyName: room.society.name };
}
