"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSocietyActionContext } from "@/lib/action-society";
import { reviewMerge } from "@/lib/charge-merge";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  first: z.string().min(1).max(128), second: z.string().min(1).max(128),
  preferred: z.string(), token: z.string().length(64), validated: z.literal(true),
});
const stale = "La comparaison a changé. Rechargez la page pour vérifier les deux lignes.";

export async function mergeCharges(societyId: string, input: z.input<typeof schema>) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: "Validez la comparaison des deux charges." };
  const { first, second, preferred, token } = parsed.data;
  if (first === second || ![first, second].includes(preferred)) return { error: stale };
  try {
    const { userId } = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"charge-reports:" + societyId}))`;
      // Même ordre de verrouillage que le rapprochement bancaire.
      await tx.$queryRaw`SELECT id FROM "SupplierInvoice" WHERE "societyId" = ${societyId} AND "chargeId" IN (${first}, ${second}) ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Charge" WHERE "societyId" = ${societyId} AND id IN (${first}, ${second}) ORDER BY id FOR UPDATE`;
      const plan = await reviewMerge(tx, societyId, [first, second]);
      if (!plan || plan.token !== token) return { error: stale };
      if (plan.blocked) return { error: plan.blocked };
      const { rows, paid, urls, reports } = plan;
      const chosen = rows.find(r => r.id === preferred)!;
      if (chosen.category.buildingId !== chosen.buildingId || chosen.periodStart > chosen.periodEnd)
        return { error: "Sélectionnez une ligne dont la catégorie et la période sont valides." };
      // L'identifiant de la charge fournisseur est stable, même si on retient
      // le libellé et la ventilation de l'autre ligne.
      const keep = rows.find(r => r.supplierInvoice) ?? chosen;
      const other = rows.find(r => r.id !== keep.id)!;
      const mergedChargeIds = [...new Set([...keep.mergedChargeIds, other.id, ...other.mergedChargeIds])];
      const invoiceUrl = urls.find(u => u.startsWith("/documents?documentId=")) ?? urls[0] ?? null;
      if (keep.supplierInvoice) {
        // Invalide une demande de virement qui aurait lu la facture avant la fusion.
        await tx.supplierInvoice.update({
          where: { id: keep.supplierInvoice.id, societyId, chargeId: keep.id },
          data: { updatedAt: new Date(Math.max(Date.now(), keep.supplierInvoice.updatedAt.getTime() + 1)) },
        });
      }
      if (reports.length) {
        const cleared = await tx.chargeRegularization.deleteMany({ where: {
          societyId, id: { in: reports.map(r => r.id) }, isFinalized: false, statementFileUrl: null,
          sourceStatementId: null, deliveries: { none: {} },
        } });
        if (cleared.count !== reports.length) throw Error(stale);
      }
      await tx.charge.update({
        where: { id: keep.id, societyId, updatedAt: keep.updatedAt },
        data: { description: chosen.description, categoryId: chosen.categoryId,
          supplierName: chosen.supplierName ?? rows.find(r => r.supplierName)?.supplierName,
          periodStart: chosen.periodStart, periodEnd: chosen.periodEnd,
          isPaid: paid, invoiceUrl, extraInvoiceUrls: urls.filter(u => u !== invoiceUrl), mergedChargeIds },
      });
      await tx.charge.delete({ where: { id: other.id, societyId, updatedAt: other.updatedAt, supplierInvoice: null } });
      await tx.auditLog.create({ data: {
        societyId, userId, entity: "Charge", action: "UPDATE", entityId: keep.id,
        details: { action: "merge", preferred, absorbed: other.id, paid, draftIds: reports.map(r => r.id),
          before: JSON.parse(JSON.stringify(rows)) },
      } });
      return { id: keep.id };
    }, { isolationLevel: "ReadCommitted" });
    if (result.id) {
      revalidatePath("/charges", "layout");
      revalidatePath("/documents");
      revalidatePath("/banque/factures-fournisseurs", "layout");
    }
    return result;
  } catch {
    return { error: "Fusion non confirmée. Actualisez les charges et vérifiez vos droits avant de réessayer." };
  }
}
