import { NextResponse } from "next/server";
import { z } from "zod";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { prisma } from "@/lib/prisma";
import { proposal, type GuestInvestment } from "@/lib/dataroom-invest";
import { publishedSummary, asBid, stageOf } from "@/lib/dataroom-invest-server";

const inputSchema = z.union([z.object({ kind: z.literal("open") }).strict(), proposal]);
const kind = z.enum(["CLOSED", "ACQUISITION", "FINANCING"]);
const fail = (status = 403) =>
  NextResponse.json({ error: "Dossier indisponible ou offre non enregistrée." }, { status });
const maxVersions = 20;

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!token.startsWith("i-")) return fail();
  const access = await getDataroomViewer(req, token);
  if (access instanceof NextResponse) return access;
  const { invite, group, dataroom, viewerEmail, viewerEmailVerified } = access;
  if (
    !invite ||
    !group ||
    !viewerEmailVerified ||
    invite.email !== viewerEmail ||
    !(await hasDataroomTier(dataroom.societyId, "ENTERPRISE"))
  )
    return fail();
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    Number(req.headers.get("content-length")) > 10000
  )
    return fail(400);
  const input = inputSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) return fail(400);
  const body = input.data;
  const roomId = dataroom.id;
  const invitationId = invite.id;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${roomId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "DataroomInvitation" WHERE id=${invitationId} AND "dataroomId"=${roomId} FOR UPDATE`;
    const now = new Date();
    const current = await tx.dataroomInvitation.findFirst({
      where: {
        id: invitationId,
        email: viewerEmail,
        groupId: group.id,
        dataroomId: roomId,
        revokedAt: null,
        expiresAt: { gt: now },
        room: {
          societyId: dataroom.societyId,
          shareToken: dataroom.shareToken,
          updatedAt: dataroom.updatedAt,
          status: "ACTIF",
          expiresAt: { gt: now },
        },
      },
      select: { room: { select: { investment: true, visionRules: true } } },
    });
    const data = current?.room.investment;
    if (!current || !data?.audience.includes(invitationId)) return fail();
    const packet = publishedSummary.safeParse(data.published);
    if (
      !packet.success ||
      !packet.data.contacts.some(
        (c) => c.id === invitationId && c.email === viewerEmail && c.groupId === group.id,
      ) ||
      stageOf(current.room.visionRules, invitationId) < packet.data.stage
    )
      return fail();
    const rows = await tx.dataroomBid.findMany({
      where: { invitationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: maxVersions,
    });
    if (body.kind !== "open") {
      const prior = rows.find((b) => b.requestId === body.requestId);
      if (prior) {
        if (JSON.stringify(proposal.parse(prior.terms)) !== JSON.stringify(body)) return fail(409);
      } else {
        if (
          data.revision !== body.revision ||
          data.offerType !== body.kind ||
          !data.deadline ||
          data.deadline <= now ||
          rows.length >= maxVersions
        )
          return fail(409);
        const row = await tx.dataroomBid.create({
          data: {
            invitationId,
            requestId: body.requestId,
            amount: body.amount,
            kind: body.kind,
            terms: body,
          },
        });
        rows.unshift(row);
        await tx.auditLog.create({
          data: {
            societyId: dataroom.societyId,
            entity: "DataroomBid",
            entityId: row.id,
            action: "CREATE",
            details: { dataroomId: roomId, revision: data.revision },
          },
        });
      }
    }
    const result: GuestInvestment = {
      summary: packet.data.summary,
      revision: data.revision,
      deadline: data.deadline?.toISOString() ?? null,
      offerType: kind.parse(data.offerType),
      history: rows.map((b) => ({ ...asBid(b), status: "RECEIVED" as const })),
    };
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  });
}
