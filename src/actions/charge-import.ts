"use server";

import { checkChargeDuplicate, DuplicateCharge } from "@/lib/charge-duplicate";

import { archiveChargeOriginal, type StagedOriginal } from "@/lib/charge-original";
import { runAfterResponse } from "@/lib/after-response";
import { extractAndStoreFullText } from "@/lib/document-fulltext";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { invoiceSchema, cents, type ChargeImport } from "@/lib/charge-import";

export async function importChargeInvoice(societyId: string, input: ChargeImport, original: StagedOriginal, confirmed?: string) {
  const parsed = invoiceSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const doc = parsed.data;
  const expenses = doc.lines.filter(l => l.kind !== "previous");
  const carried = doc.lines.filter(l => l.kind === "previous");
  const net = expenses.reduce((sum,l) => sum + cents(l.amount),0)/100;
  let archive: Awaited<ReturnType<typeof archiveChargeOriginal>> | undefined;
  try {
    const { userId } = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    // Même préfixe pour toute la pièce, même après correction du découpage.
    const prefix = "c" + createHash("sha256").update(societyId + "/" + doc.fingerprint).digest("hex").slice(0, 24);
    archive = await archiveChargeOriginal(societyId, userId, original, doc.fingerprint);
    const fields = archive.fields;
    const result = await prisma.$transaction(async tx => {
      const categories = await tx.chargeCategory.findMany({
        where: { societyId, building: { societyId }, id: { in: expenses.map(l => l.categoryId) } },
        select: { id: true, buildingId: true },
      });
      if (expenses.some(line => !categories.some(c => c.id === line.categoryId && c.buildingId === line.buildingId))) {
        return { error: "Vérifiez les catégories de chaque immeuble." };
      }
      const existing = await tx.charge.findFirst({ where: { societyId, OR: [{ id: { startsWith: prefix } }, { mergedChargeIds: { hasSome: Array.from({ length: 100 }, (_, i) => prefix + String(i).padStart(3, "0")) } }] }, select: { id: true } });
      if (existing) return { error: "Ce PDF a déjà été importé. Vérifiez les charges existantes." };
      const buildings = [...new Set(expenses.map(l => l.buildingId))];
      await checkChargeDuplicate(tx, {
        societyId, buildings, amount: net, alternatives:[cents(doc.total)/100,...expenses.map(l=>cents(l.amount)/100)], date: new Date(doc.date),
        reference: doc.reference, supplier: doc.supplier,
      }, confirmed);
      const document = await tx.document.create({
        data: {
          ...fields, societyId, category: "facture", buildingId: buildings.length === 1 ? buildings[0] : null,
          description: [doc.supplier, doc.reference, doc.date, ...carried.map(l => "Report exclu "+l.description+" "+l.amount+" €")].filter(Boolean).join(" · "),
          userTags: ["Charges"], aiTags: [],
        },
        select: { id: true },
      });
      await tx.auditLog.create({ data: {
        societyId, userId, action: "CREATE", entity: "Document", entityId: document.id,
        details: { source: "import-pdf", fingerprint: doc.fingerprint, buildings, carried, net, duplicateReviewed: !!confirmed },
      } });
      // La clé primaire de la première ligne empêche deux imports concurrents.
      const rows = expenses.map((l, i) => ({
        id: prefix + String(i).padStart(3, "0"), societyId, categoryId: l.categoryId, buildingId: l.buildingId,
        description: [doc.reference, l.description].filter(Boolean).join(" · "),
        invoiceUrl: "/documents?documentId=" + document.id,
        supplierName: doc.supplier, amount: cents(l.amount) / 100, isPaid: doc.paid,
        date: new Date(doc.date), periodStart: new Date(l.periodStart ?? doc.periodStart), periodEnd: new Date(l.periodEnd ?? doc.periodEnd),
      }));
      await tx.charge.createMany({ data: rows });
      await tx.auditLog.createMany({ data: rows.map((row,i) => ({
        societyId, userId, action: "CREATE" as const, entity: "Charge", entityId: row.id,
        details: { kind: expenses[i].kind ?? "other", buildingId: row.buildingId, amount: row.amount, documentId: document.id, source: "import-pdf" },
      })) });
      return { created: rows.length, documentId: document.id };
    });
    if (result.documentId) {
      archive = undefined;
      const id = result.documentId;
      runAfterResponse("charge-original.fulltext", () => extractAndStoreFullText(id, fields.storagePath));
      revalidatePath("/documents");
      revalidatePath("/charges", "layout");
    }
    return result;
  } catch (error) {
    if (error instanceof DuplicateCharge) return { error: error.message, similar: true, duplicate: error.duplicate };
    return { error: "Import non confirmé. Vérifiez les charges et vos droits avant de réessayer." };
  } finally {
    if (archive) await archive.discardIfUnlinked().catch(() => console.error("[charge-original] Vérification du dépôt à reprendre", archive?.fields.storagePath));
  }
}
