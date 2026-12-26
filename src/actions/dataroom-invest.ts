"use server";

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireInvestmentAccess } from "@/lib/dataroom-invest-access";
import { loadSocietyLogoDataUrl } from "@/lib/society-logo";
import { readWorkspace } from "@/lib/dataroom-workspace";
import { externalGroups } from "@/lib/dataroom-policy";
import { investmentModes, stages, summarySchema } from "@/lib/dataroom-invest";
import { asBid, publishedSummary, sameFigures, invitationStages } from "@/lib/dataroom-invest-server";
import { collectSummary, suggestedFiles } from "@/lib/dataroom-invest-source";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const version = z.number().int().min(0);
const identifier = z.string().min(1).max(128);
const commands = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open") }),
  z.object({
    action: z.literal("prepare"),
    revision: version,
    buildings: z.array(identifier).min(1).max(50),
    mode: investmentModes,
    bank: z.boolean(),
  }),
  z.object({
    action: z.literal("import"),
    revision: version,
    documents: z.array(identifier).min(1).max(100),
  }),
  z.object({
    action: z.literal("publish"),
    revision: version,
    audience: z.array(z.string().uuid()).min(1).max(100),
    stage: z.number().int().min(1).max(7),
    deadline: z.string().datetime().nullable(),
    offerType: z.enum(["CLOSED", "FINANCING", "ACQUISITION"]),
  }),
  z.object({ action: z.literal("withdraw"), revision: version }),
  z.object({ action: z.literal("review"), bidId: z.string().uuid(), before: stages, status: stages }),
]);
export type DeskCommand = z.infer<typeof commands>;

async function applyCommand(
  tx: Prisma.TransactionClient,
  userId: string,
  societyId: string,
  dataroomId: string,
  cmd: DeskCommand,
) {
  const now = new Date();
  const write = cmd.action !== "open";
  if (write)
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${dataroomId} AND "societyId"=${societyId} FOR UPDATE`;
  const room = await tx.dataroom.findFirstOrThrow({
    where: { id: dataroomId, societyId },
    select: {
      id: true,
      visionRules: true,
      groups: true,
      templateKey: true,
      expiresAt: true,
      status: true,
      investment: true,
      invitations: {
        where: { expiresAt: { gt: now }, revokedAt: null },
        select: { id: true, email: true, groupId: true, expiresAt: true },
        orderBy: { email: "asc" },
      },
    },
  });
  const groups = externalGroups(room);
  const stageOf = invitationStages(room.visionRules);
  const contacts = room.invitations.flatMap((inv) => {
    const group = groups.find((g) => g.id === inv.groupId);
    return group
      ? [
          {
            id: inv.id,
            email: inv.email,
            group: group.name,
            groupId: group.id,
            stage: stageOf(inv.id),
          },
        ]
      : [];
  });
  let config = room.investment;
  if (write && room.status === "ARCHIVE" && cmd.action !== "withdraw") throw Error("Dossier archivé.");
  if ("revision" in cmd && cmd.revision !== (config?.revision ?? 0)) throw Error("Dossier modifié.");
  const audit = (event: string, count?: number) =>
    tx.auditLog.create({
      data: {
        userId,
        societyId,
        action: "UPDATE",
        entity: "Dataroom",
        entityId: dataroomId,
        details: { event: "investment-" + event, ...(count == null ? {} : { count }) },
      },
    });
  if (cmd.action === "prepare") {
    const buildingIds = [...new Set(cmd.buildings)].sort();
    const draft = await collectSummary(tx, societyId, buildingIds, cmd.bank, now);
    const data = { buildingIds, draft, syncMode: cmd.mode };
    config = await tx.dataroomInvestment.upsert({
      where: { dataroomId },
      create: { ...data, dataroomId, revision: 1 },
      update: { ...data, revision: { increment: 1 } },
    });
    await audit(cmd.action, buildingIds.length);
  } else if (cmd.action === "publish") {
    if (!config || room.status !== "ACTIF" || !room.expiresAt || room.expiresAt <= now)
      throw Error("Dossier inactif.");
    const summary = summarySchema.parse(config.draft);
    const activeAssets = await tx.building.count({ where: { societyId, id: { in: config.buildingIds } } });
    if (activeAssets !== config.buildingIds.length || activeAssets !== summary.buildings.length)
      throw Error("Périmètre modifié.");
    const targets = contacts.filter((c) => cmd.audience.includes(c.id) && c.stage >= cmd.stage);
    if (targets.length !== cmd.audience.length) throw Error("Invitation indisponible.");
    const deadline = cmd.deadline ? new Date(cmd.deadline) : null;
    if (cmd.offerType !== "CLOSED" && (!deadline || deadline <= now || deadline > room.expiresAt))
      throw Error("Échéance invalide.");
    const published = publishedSummary.parse({
      summary,
      issuedAt: now.toISOString(),
      stage: cmd.stage,
      contacts: targets.map(({ id, email, groupId }) => ({ id, email, groupId })),
    });
    config = await tx.dataroomInvestment.update({
      where: { dataroomId, revision: cmd.revision },
      data: {
        audience: cmd.audience,
        deadline: cmd.offerType === "CLOSED" ? null : deadline,
        offerType: cmd.offerType,
        published,
        revision: { increment: 1 },
      },
    });
    await audit(cmd.action, targets.length);
  } else if (cmd.action === "withdraw") {
    config = await tx.dataroomInvestment.update({
      where: { dataroomId, revision: cmd.revision },
      data: {
        audience: [],
        published: Prisma.DbNull,
        offerType: "CLOSED",
        deadline: null,
        revision: { increment: 1 },
      },
    });
    await audit(cmd.action);
  } else if (cmd.action === "review") {
    const updated = await tx.dataroomBid.updateMany({
      where: { id: cmd.bidId, status: cmd.before, invitation: { dataroomId, room: { societyId } } },
      data: { status: cmd.status },
    });
    if (!updated.count) throw Error("Offre modifiée.");
    await audit(cmd.action);
  } else if (cmd.action === "import") {
    if (!config) throw Error("Périmètre manquant.");
    const files = await suggestedFiles(tx, societyId, dataroomId, config.buildingIds);
    const valid = files.filter((f) => !f.expired && cmd.documents.includes(f.id));
    if (valid.length !== cmd.documents.length) throw Error("Fichiers indisponibles.");
    await tx.dataroomDocument.createMany({
      data: valid.map((f, i) => ({
        dataroomId,
        documentId: f.id,
        accessLevel: "HIDDEN",
        section: f.section,
        sortOrder: i,
      })),
    });
    await audit(cmd.action, valid.length);
  }
  let draft = config?.draft ? summarySchema.parse(config.draft) : null;
  let changed = false;
  let syncBlocked = false;
  if (!write && config && draft && config.syncMode !== "MANUAL" && room.status !== "ARCHIVE") {
    let refreshed = null;
    try {
      refreshed = await collectSummary(tx, societyId, config.buildingIds, !!draft.debt, now);
    } catch (error) {
      // If properties disappear or a bound is exceeded, let admins withdraw the previous publication.
      if (!(error instanceof RangeError || error instanceof z.ZodError)) throw error;
      syncBlocked = true;
    }
    if (refreshed) {
      changed = !sameFigures(refreshed, draft);
      if (changed && config.syncMode === "AUTO") {
        config = await tx.dataroomInvestment.update({
          where: { dataroomId, revision: config.revision },
          data: { draft: refreshed, revision: { increment: 1 } },
        });
        draft = refreshed;
        await audit("auto");
      }
    }
  }
  const buildings = await tx.building.findMany({
    where: { societyId },
    select: { id: true, name: true, city: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const bids = await tx.dataroomBid.findMany({
    where: { invitation: { dataroomId, room: { societyId } } },
    include: { invitation: { select: { email: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 501,
  });
  let files: Awaited<ReturnType<typeof suggestedFiles>> = [];
  let tooManyFiles = false;
  if (config && room.status !== "ARCHIVE") {
    try {
      files = await suggestedFiles(tx, societyId, dataroomId, config.buildingIds);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      tooManyFiles = true;
    }
  }
  return {
    contacts,
    buildings,
    files,
    changed,
    syncBlocked,
    tooManyFiles,
    draft,
    revision: config?.revision ?? 0,
    buildingIds: (config?.buildingIds ?? []).filter((id) => buildings.some((b) => b.id === id)),
    mode: investmentModes.parse(config?.syncMode ?? "ASSISTED"),
    published: config?.published ? publishedSummary.parse(config.published) : null,
    deadline: config?.deadline?.toISOString() ?? null,
    offerType: config?.offerType ?? "CLOSED",
    archived: room.status === "ARCHIVE",
    active: room.status === "ACTIF" && !!room.expiresAt && room.expiresAt > now,
    expiresAt: room.expiresAt?.toISOString() ?? null,
    bids: bids.slice(0, 500).map((b) => ({ ...asBid(b), email: b.invitation.email })),
    truncated: bids.length > 500,
  };
}

export async function investmentDesk(societyId: string, dataroomId: string, raw: DeskCommand) {
  const cmd = commands.parse(raw);
  const userId = await requireInvestmentAccess(societyId);
  const data = await prisma.$transaction((tx) => applyCommand(tx, userId, societyId, dataroomId, cmd), {
    isolationLevel: "RepeatableRead",
    timeout: 15000,
  });
  if (cmd.action === "import") revalidatePath("/dataroom/" + dataroomId);
  return data;
}

export type InvestmentState = Awaited<ReturnType<typeof investmentDesk>>;

export async function publishedBrochure(societyId: string, dataroomId: string, revision: number) {
  await requireInvestmentAccess(societyId);
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { id: dataroomId, societyId, investment: { revision } },
    select: {
      society: { select: { name: true, logoUrl: true } },
      workspace: true,
      investment: { select: { published: true } },
    },
  });
  const published = publishedSummary.parse(room.investment?.published);
  const { contact } = readWorkspace(room.workspace).presentation;
  return {
    summary: published.summary,
    organization: room.society.name,
    logo: await loadSocietyLogoDataUrl(room.society.logoUrl, societyId),
    contact,
  };
}
