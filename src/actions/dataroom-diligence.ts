"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext, getOptionalSocietyActionContext } from "@/lib/action-society";
import { bankSelection, isBankDocument } from "@/lib/bank-document";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { rentInForce, rentAmendmentsInForceSelect, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { auditIndexations } from "@/lib/dataroom-diligence-indexation";
import { diligence, rentRoll, indexedRentRoll, isRentRoll, unmasked } from "@/lib/dataroom-diligence";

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
              buildingId: true,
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
  const statements = new Map(rows.map(({ document: d }) => [d.id, leases ? rentRoll(d) : []]));
  // Lecture bornée du texte GED existant. Ne pas solliciter de fournisseur externe.
  const pending = leases
    ? rows.filter(
        ({ document: d }) =>
          isRentRoll(d) &&
          !statements.get(d.id)?.length &&
          (d.leaseId || (property && (d.buildingId || d.lotId))),
      )
    : [];
  for (let start = 0; start < pending.length; start += 10) {
    const ids = pending.slice(start, start + 10).map(({ document: d }) => d.id);
    const texts = await db.document.findMany({
      where: {
        societyId,
        deletedAt: null,
        id: { in: ids },
        bankRestricted: false,
        dataroomDocuments: { some: { dataroomId: id, accessLevel: { not: "HIDDEN" } } },
      },
      select: { id: true, fullText: true, versionNumber: true },
    });
    for (const d of texts) {
      if (
        !d.fullText ||
        !pending.some((row) => row.document.id === d.id && row.document.versionNumber === d.versionNumber)
      )
        continue;
      statements.set(d.id, indexedRentRoll(d.fullText));
    }
  }
  const lines = [...statements.values()].flat();
  if (lines.length > 500) throw RangeError("Limite de 500 lignes d’états locatifs par contrôle.");
  const references = [...new Set(lines.flatMap((row) => row.ref ?? []))];
  const contracts = leases
    ? await db.lease.findMany({
        where: {
          societyId,
          deletedAt: null,
          lot: { building: { societyId } },
          OR: [
            { id: { in: rows.flatMap((r) => r.document.leaseId ?? []) } },
            ...(property && references.length ? [{ leaseNumber: { in: references } }] : []),
          ],
        },
        select: {
          id: true,
          lotId: true,
          lot: { select: { buildingId: true } },
          leaseNumber: true,
          indexType: true,
          initialIndexQuarter: true,
          revisionFrequency: true,
          paymentFrequency: true,
          baseRentHT: true,
          currentRentHT: true,
          startDate: true,
          endDate: true,
          exitDate: true,
          rentRevisions: rentRevisionsInForceSelect,
          amendments: rentAmendmentsInForceSelect,
        },
      })
    : [];
  const indexed = contracts.map((contract) => ({
    ...contract,
    rentAt: (at: Date) => rentInForce(contract, at),
  }));
  const byId = new Map(indexed.map((c) => [c.id, c]));
  const byNumber = new Map(indexed.map((c) => [c.leaseNumber, c]));
  const docs = rows.map(({ vision, document: d }) => {
    const linked = d.leaseId ? byId.get(d.leaseId) : undefined;
    const roll = statements.get(d.id)?.map((line) => {
      const match = line.ref ? byNumber.get(line.ref) : undefined;
      // Éviter les rapprochements sur le seul numéro extrait sans périmètre GED fiable.
      const scoped =
        match &&
        (d.leaseId ? linked?.id === match.id : property && (d.lotId || d.buildingId)) &&
        (!d.lotId || d.lotId === match.lotId) &&
        (!d.buildingId || d.buildingId === match.lot.buildingId);
      return { ...line, lease: scoped ? match : null };
    });
    return {
      ...d,
      lot: lots.find((l) => l.id === d.lotId) ?? null,
      lease: linked ?? null,
      roll: leases ? roll : undefined,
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
    };
  });
  const checklist = z
    .array(
      z.object({
        required: z.boolean(),
        done: z.boolean().optional(),
        section: z.string(),
        label: z.string(),
      }),
    )
    .safeParse(room.checklist).data;
  const now = new Date();
  const related = docs.flatMap((d) => [
    ...(d.lease ? [d.lease.id] : []),
    ...(d.roll?.flatMap((line) => (line.lease ? [line.lease.id] : [])) ?? []),
  ]);
  const indexation = leases ? await auditIndexations(db, societyId, related, property, now) : null;
  return {
    name: room.name,
    property,
    leases,
    indexation,
    ...diligence(docs, room.templateKey, now, checklist),
  };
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
