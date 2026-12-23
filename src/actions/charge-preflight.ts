"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSocietyActionContext } from "@/lib/action-society";
import { bankSelection, isBankDocument } from "@/lib/bank-document";
import { checkCharges, controlSchema, gedId, localFile } from "@/lib/charge-preflight";
import { toParisDayKey } from "@/lib/paris-date";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";

const reference = z.string().trim().max(2048).transform(s => gedId(s) ?? s).pipe(z.string().regex(/^[\w-]+$/).max(128));
const inputSchema = controlSchema.omit({ reviewed: true }).extend({
  decisions: z.array(z.object({ key: z.string().length(64), reason: z.string().trim().min(20).max(1000) })).default([]),
  external: z.object({ day: z.string().date(), documentId: reference }).optional(),
  documents: z.array(z.object({ chargeId: z.string(), documentId: reference })),
  remove: z.array(z.string()).default([]),
});

export async function saveChargeControl(societyId: string, id: string, input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: "Vérifiez les dates, les liens GED et les motifs de relecture (20 à 1 000 caractères)." };
  const data = parsed.data;
  try {
    const { userId } = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    if (data.documents.length || data.external || data.remove.length || data.decisions.length) {
      await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
    }
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"charge-reports:" + societyId}))`;
      const report = await tx.chargeRegularization.findFirst({
        where: { id, societyId, lease: { societyId, deletedAt: null } },
        include: { lease: { select: { leaseType: true, tenantId: true, lot: { select: { building: { select: { id: true } } } } } } },
      });
      if (!report || !report.details || typeof report.details !== "object" || Array.isArray(report.details))
        return { error: "Décompte indisponible." };
      const review = (await checkCharges(tx, societyId, [report])).get(id)!;
      const previous = review.control;
      const stale = { error: "Contrôle modifié. Actualisez le décompte." };
      if (data.version !== (previous?.version ?? 0)) return stale;
      const today = toParisDayKey(new Date());
      if (data.renditions.some(r => report.lease.leaseType !== "COMMERCIAL_369" || r.day < toParisDayKey(report.periodEnd) ||
          r.day > today || !review.buildings.some(b => b.id === r.buildingId)) ||
          new Set(data.renditions.map(r => r.buildingId)).size !== data.renditions.length)
        return { error: "Vérifiez la date de reddition et l’immeuble." };
      const proof = data.external;
      if (proof && (!report.isFinalized || !report.finalizedAt || proof.day < toParisDayKey(report.finalizedAt) || proof.day > today))
        return { error: "La communication doit être comprise entre la finalisation et aujourd’hui." };
      const ids = data.documents.map(d => d.documentId);
      if (proof) ids.push(proof.documentId);
      const docs = ids.length ? await tx.document.findMany({
        where: { societyId, id: { in: ids }, deletedAt: null },
        select: { id: true, leaseId: true, buildingId: true, ...bankSelection },
      }) : [];
      const active = new Map(docs.filter(d => !isBankDocument(d) && localFile(d.storagePath, societyId)).map(d => [d.id, d]));
      if (proof && active.get(proof.documentId)?.leaseId !== report.leaseId)
        return { error: "La preuve doit être un document actif rattaché à ce bail dans la GED." };
      const links = new Map(previous?.documents.map(d => [d.chargeId, d.documentId]));
      for (const chargeId of data.remove) {
        if (!links.delete(chargeId)) return stale;
      }
      for (const link of data.documents) {
        const expense = review.editable.find(c => c.id === link.chargeId);
        const doc = active.get(link.documentId);
        if (!expense || !doc || doc.leaseId || doc.buildingId !== expense.buildingId)
          return { error: "Chaque justificatif doit être actif et rattaché à l’immeuble de la dépense." };
        links.set(link.chargeId, link.documentId);
      }
      if (data.decisions.length && (data.documents.length || data.remove.length))
        return { error: "Enregistrez les changements de pièces avant de motiver la relecture." };
      const decisions = new Set(data.decisions.map(d => d.key));
      const eligible = review.content.filter(c => !c.blocks.length && c.doubts.length);
      if (decisions.size !== data.decisions.length || data.decisions.some(d => !eligible.some(c => !c.resolved && c.key === d.key)))
        return stale;
      const reviewed = eligible.filter(c => c.resolved || decisions.has(c.key)).map(c => c.key);
      const control = {
        reviewed,
        version: data.version + 1, renditions: data.renditions,
        documents: Array.from(links, ([chargeId, documentId]) => ({ chargeId, documentId })),
        ...(proof ? { external: proof } : {}),
      };
      const updated = await tx.chargeRegularization.updateMany({
        where: { id, societyId, details: { equals: report.details }, isFinalized: report.isFinalized },
        data: { details: { ...report.details, control } as Prisma.InputJsonObject },
      });
      if (!updated.count) return stale;
      await tx.auditLog.create({ data: { societyId, userId, entity: "ChargeRegularization", entityId: id,
        action: "UPDATE", details: { event: "CHARGE_CONTROL", control, decisions: data.decisions, previous: previous ?? null } } });
      return { error: "" };
    });
    if (!result.error) {
      revalidatePath("/charges/comptes-rendus");
      revalidatePath("/portal/charges");
    }
    return result;
  } catch {
    return { error: "Contrôle non enregistré. Vérifiez vos droits et actualisez le décompte." };
  }
}
