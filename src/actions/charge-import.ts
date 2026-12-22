"use server";

import { archiveChargeOriginal, type StagedOriginal } from "@/lib/charge-original";
import { runAfterResponse } from "@/lib/after-response";
import { extractAndStoreFullText } from "@/lib/document-fulltext";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { invoiceSchema, cents, type ChargeImport } from "@/lib/charge-import";
import { parisMidnight } from "@/lib/accounting-dates";

export async function importChargeInvoice(societyId: string, input: ChargeImport, original: StagedOriginal, allowSimilar = false) {
  const parsed = invoiceSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const doc = parsed.data;
  let archive: Awaited<ReturnType<typeof archiveChargeOriginal>> | undefined;
  try {
    const { userId } = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    // Même préfixe pour toute la pièce, même après correction du découpage.
    const prefix = "c" + createHash("sha256").update(societyId + "/" + doc.fingerprint).digest("hex").slice(0, 24);
    const [year, month, day] = doc.date.split("-").map(Number);
    archive = await archiveChargeOriginal(societyId, userId, original, doc.fingerprint);
    const fields = archive.fields;
    const result = await prisma.$transaction(async tx => {
      const categories = await tx.chargeCategory.findMany({
        where: { societyId, building: { societyId }, id: { in: doc.lines.map(l => l.categoryId) } },
        select: { id: true, buildingId: true },
      });
      if (doc.lines.some(line => !categories.some(c => c.id === line.categoryId && c.buildingId === line.buildingId))) {
        return { error: "Vérifiez les catégories de chaque immeuble." };
      }
      const existing = await tx.charge.findFirst({ where: { societyId, id: { startsWith: prefix } }, select: { id: true } });
      if (existing) return { error: "Ce PDF a déjà été importé. Vérifiez les charges existantes." };
      if (!allowSimilar) {
        const similar = await tx.charge.findFirst({
          where: {
            societyId, buildingId: { in: doc.lines.map(l => l.buildingId) },
            date: { gte: parisMidnight(year, month, day), lt: parisMidnight(year, month, day + 1) },
            OR: [
              { amount: cents(doc.total) / 100 },
              ...(doc.reference ? [{ supplierName: doc.supplier, description: { startsWith: doc.reference + " · " } }] : []),
            ],
          },
          select: { description: true },
        });
        if (similar) return { error: "Doublon possible · " + similar.description, similar: true };
      }
      const buildings = [...new Set(doc.lines.map(l => l.buildingId))];
      const document = await tx.document.create({
        data: {
          ...fields, societyId, category: "facture", buildingId: buildings.length === 1 ? buildings[0] : null,
          description: [doc.supplier, doc.reference, doc.date].filter(Boolean).join(" · "),
          userTags: ["Charges"], aiTags: [],
        },
        select: { id: true },
      });
      await tx.auditLog.create({ data: {
        societyId, userId, action: "CREATE", entity: "Document", entityId: document.id,
        details: { source: "import-pdf", fingerprint: doc.fingerprint, buildings },
      } });
      // La clé primaire de la première ligne empêche deux imports concurrents.
      const rows = doc.lines.map((l, i) => ({
        id: prefix + String(i).padStart(3, "0"), societyId, categoryId: l.categoryId, buildingId: l.buildingId,
        description: [doc.reference, l.description].filter(Boolean).join(" · "),
        invoiceUrl: "/documents?documentId=" + document.id,
        supplierName: doc.supplier, amount: cents(l.amount) / 100, isPaid: doc.paid,
        date: new Date(doc.date), periodStart: new Date(doc.periodStart), periodEnd: new Date(doc.periodEnd),
      }));
      await tx.charge.createMany({ data: rows });
      await tx.auditLog.createMany({ data: rows.map(row => ({
        societyId, userId, action: "CREATE" as const, entity: "Charge", entityId: row.id,
        details: { buildingId: row.buildingId, amount: row.amount, documentId: document.id, source: "import-pdf" },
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
  } catch {
    return { error: "Import non confirmé. Vérifiez les charges et vos droits avant de réessayer." };
  } finally {
    if (archive) await archive.discardIfUnlinked().catch(() => console.error("[charge-original] Vérification du dépôt à reprendre", archive?.fields.storagePath));
  }
}
