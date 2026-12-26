import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { externalGroups } from "@/lib/dataroom-policy";
import { signValues, safeEqual } from "@/lib/signed-token";

const cookie = "mg-room-list";
const ttl = 30 * 60;
const entries = z
  .array(
    z.object({
      id: z.string().uuid(),
      exp: z.number().int().positive(),
      proof: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  )
  .max(12);
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
const denied = () => json({ error: "Accès indisponible." }, 403);

function parse(raw?: string) {
  if (!raw || raw.length > 3500) return [];
  try {
    return entries.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
  } catch {
    return [];
  }
}

// Ce reçu ne donne jamais accès aux pièces. Il permet de retrouver uniquement les
// invitations déjà ouvertes dans ce navigateur après authentification indépendante.
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!token.startsWith("i-")) return denied();
  const access = await getDataroomViewer(req, token);
  if (access instanceof NextResponse) return access;
  const { invite, group, dataroom, viewerEmail, viewerEmailVerified } = access;
  if (
    !invite ||
    !group ||
    !viewerEmailVerified ||
    !viewerEmail ||
    viewerEmail !== invite.email ||
    token !== "i-" + invite.id
  )
    return denied();
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/dataroom",
  } as const;
  if (req.headers.get("x-portfolio") === "forget") {
    const res = json({ rooms: [] });
    res.cookies.set(cookie, "", { ...options, maxAge: 0 });
    return res;
  }
  // Annuaire demandé explicitement, dans la même société. Ne fournit que les
  // informations de l'invitation envoyée et aucun droit de consulter les pièces.
  if (req.headers.get("x-portfolio") === "sent") {
    const after = req.headers.get("x-after");
    if (after && !z.string().uuid().safeParse(after).success) return denied();
    const now = new Date();
    const rows = await prisma.dataroomInvitation.findMany({
      where: {
        ...(after ? { id: { gt: after } } : {}),
        email: viewerEmail,
        delivery: "SENT",
        revokedAt: null,
        expiresAt: { gt: now },
        room: {
          societyId: dataroom.societyId,
          society: { isActive: true, isDemo: false },
          status: "ACTIF",
          expiresAt: { gt: now },
          password: { not: null },
        },
      },
      orderBy: { id: "asc" },
      take: 51,
      select: {
        id: true,
        groupId: true,
        expiresAt: true,
        room: { select: { name: true, groups: true, templateKey: true, expiresAt: true } },
      },
    });
    const rooms = rows.slice(0, 50).flatMap((item) => {
      if (!item.room.expiresAt || !externalGroups(item.room).some((g) => g.id === item.groupId)) return [];
      return [
        {
          id: item.id,
          name: item.room.name,
          current: item.id === invite.id,
          until: new Date(Math.min(+item.expiresAt, +item.room.expiresAt)).toISOString(),
        },
      ];
    });
    return json({ rooms, after: rows.length > 50 ? rows[49].id : null });
  }
  if (req.headers.get("x-portfolio") !== "list") return denied();
  const now = new Date();
  const previous = parse(req.cookies.get(cookie)?.value)
    .filter((e) => e.id !== invite.id && e.exp > +now)
    .slice(0, 11);
  const rows = await prisma.dataroomInvitation.findMany({
    where: {
      id: { in: [invite.id, ...previous.map((p) => p.id)] },
      email: viewerEmail,
      revokedAt: null,
      expiresAt: { gt: now },
      room: {
        societyId: dataroom.societyId,
        society: { isActive: true, isDemo: false },
        status: "ACTIF",
        expiresAt: { gt: now },
        password: { not: null },
      },
    },
    select: {
      id: true,
      email: true,
      groupId: true,
      expiresAt: true,
      room: {
        select: {
          id: true,
          name: true,
          updatedAt: true,
          shareToken: true,
          groups: true,
          templateKey: true,
          expiresAt: true,
        },
      },
    },
    take: 12,
  });
  const result = [];
  const keep: z.infer<typeof entries> = [];
  for (const id of [invite.id, ...previous.map((p) => p.id)]) {
    const item = rows.find((i) => i.id === id);
    if (!item || !item.room.expiresAt || !externalGroups(item.room).some((g) => g.id === item.groupId))
      continue;
    const current = id === invite.id;
    if (
      current &&
      (item.room.id !== dataroom.id ||
        item.groupId !== group.id ||
        item.room.shareToken !== dataroom.shareToken ||
        +item.room.updatedAt !== +dataroom.updatedAt)
    )
      return denied();
    const old = previous.find((p) => p.id === id);
    const exp = current ? +now + ttl * 1000 : old?.exp;
    if (!exp) continue;
    const proof = signValues(
      "dataroom-portfolio",
      dataroom.societyId,
      item.room.id,
      id,
      item.email,
      item.groupId,
      item.room.shareToken,
      item.room.updatedAt.toISOString(),
      String(exp),
    );
    if (!current && !safeEqual(proof, old?.proof)) continue;
    keep.push({ id, exp, proof });
    result.push({
      id,
      name: item.room.name,
      current,
      until: new Date(Math.min(+item.expiresAt, +item.room.expiresAt)).toISOString(),
    });
  }
  if (!result.some((r) => r.current)) return denied();
  const res = json({ rooms: result });
  res.cookies.set(cookie, Buffer.from(JSON.stringify(keep)).toString("base64url"), {
    ...options,
    maxAge: ttl,
  });
  return res;
}
