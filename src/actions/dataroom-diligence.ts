"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext, getOptionalSocietyActionContext } from "@/lib/action-society";
import { bankSelection, isBankDocument } from "@/lib/bank-document";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { diligence, unmasked } from "@/lib/dataroom-diligence";

async function authorize(societyId: string) {
  const context = await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  if (!(await hasDataroomTier(societyId, "ENTERPRISE"))) throw Error("Enterprise requis.");
  return context;
}

async function inventory(
  db: Prisma.TransactionClient,
  societyId: string,
  id: string,
  property = false,
  leases = false,
) {
  const room = await db.dataroom.findFirstOrThrow({
    where: { id, societyId },
    select: {
      name: true,
      status: true,
      templateKey: true,
      checklist: true,
      documents: {
        where: { accessLevel: { not: "HIDDEN" }, document: { societyId, deletedAt: null } },
        take: 201,
        orderBy: { id: "asc" },
        select: {
          vision: true,
          document: {
            select: {
              ...bankSelection,
              id: true,
              createdAt: true,
              expiresAt: true,
              versionNumber: true,
              versionOf: true,
              aiMetadata: true,
              leaseId: true,
              lotId: true,
              _count: {
                select: {
                  dataroomDocuments: true,
                  journalEntries: true,
                  leaseAmendments: true,
                  leaseTenantHistoryTransfers: true,
                },
              },
              syndicEvidence: { select: { documentId: true } },
              thirdPartyStatement: { select: { id: true } },
            },
          },
        },
      },
    },
  });
  if (room.documents.length > 200) throw Error("Limite de 200 pièces.");
  const rows = room.documents.filter((r) => !isBankDocument(r.document) && unmasked(r.vision, r.document));
  const lots = property
    ? await db.lot.findMany({
        where: { id: { in: rows.flatMap((r) => r.document.lotId ?? []) }, building: { societyId } },
        select: { id: true, area: true, dpeClass: true },
      })
    : [];
  const contracts = leases
    ? await db.lease.findMany({
        where: { societyId, deletedAt: null, id: { in: rows.flatMap((r) => r.document.leaseId ?? []) } },
        select: {
          id: true,
          paymentFrequency: true,
          baseRentHT: true,
          currentRentHT: true,
          startDate: true,
          endDate: true,
        },
      })
    : [];
  const docs = rows.map(({ vision, document: d }) => ({
    ...d,
    lot: lots.find((l) => l.id === d.lotId) ?? null,
    lease: contracts.find((l) => l.id === d.leaseId) ?? null,
    editable:
      room.status === "BROUILLON" &&
      !vision &&
      !d.versionOf &&
      !d.versions.length &&
      !d.syndicEvidence &&
      !d.thirdPartyStatement &&
      d._count.dataroomDocuments === 1 &&
      !d._count.journalEntries &&
      !d._count.leaseAmendments &&
      !d._count.leaseTenantHistoryTransfers,
  }));
  const checklist = z
    .array(z.object({ required: z.boolean(), section: z.string(), label: z.string() }))
    .safeParse(room.checklist).data;
  return { name: room.name, property, leases, ...diligence(docs, room.templateKey, new Date(), checklist) };
}

export async function getDiligence(societyId: string, id: string) {
  await authorize(societyId);
  const [property, leases] = await Promise.all([
    getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" }),
    getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" }),
  ]);
  return inventory(prisma, societyId, id, !!property, !!leases);
}

const batch = z
  .array(
    z
      .object({
        id: z.string().min(1),
        name: z.string(),
        version: z.number().int(),
        proposal: z.object({ name: z.string(), category: z.string(), label: z.string() }).strict(),
      })
      .strict(),
  )
  .min(1)
  .max(30);
export async function applyDiligence(societyId: string, id: string, raw: unknown) {
  const { userId } = await authorize(societyId);
  const list = batch.parse(raw);
  if (new Set(list.map((p) => p.id)).size !== list.length) throw Error("Sélection en double.");
  await prisma.$transaction(
    async (tx) => {
      const { pieces } = await inventory(tx, societyId, id);
      for (const item of list) {
        const piece = pieces.find((p) => p.id === item.id);
        const next = piece?.proposal;
        if (
          !piece ||
          !next ||
          piece.name !== item.name ||
          piece.version !== item.version ||
          next.name !== item.proposal.name ||
          next.category !== item.proposal.category ||
          next.label !== item.proposal.label
        )
          throw Error("Inventaire modifié.");
        const data = { fileName: next.name, category: next.category };
        const { count } = await tx.document.updateMany({
          where: {
            id: piece.id,
            societyId,
            deletedAt: null,
            fileName: piece.name,
            versionNumber: piece.version,
            OR: [{ category: "autre" }, { category: null }],
          },
          data,
        });
        if (count !== 1) throw Error("Inventaire modifié.");
        await tx.auditLog.create({
          data: {
            societyId,
            userId,
            entity: "Document",
            entityId: piece.id,
            action: "UPDATE",
            details: { dataroomId: id, previousFileName: piece.name, ...data },
          },
        });
      }
    },
    { isolationLevel: "Serializable" },
  );
  revalidatePath("/dataroom/" + id);
  revalidatePath("/documents");
}
