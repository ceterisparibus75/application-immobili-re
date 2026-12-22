"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { invoiceSchema, cents, type ChargeImport } from "@/lib/charge-import";
import { parisMidnight } from "@/lib/accounting-dates";

export async function importChargeInvoice(societyId: string, input: ChargeImport, allowSimilar = false) {
  const parsed = invoiceSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const doc = parsed.data;
  try {
    const { userId } = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    // Même préfixe pour toute la pièce, même après correction du découpage.
    const prefix = "c" + createHash("sha256").update(societyId + "/" + doc.fingerprint).digest("hex").slice(0, 24);
    const [year, month, day] = doc.date.split("-").map(Number);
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
      // La clé primaire de la première ligne empêche deux imports concurrents.
      const rows = doc.lines.map((l, i) => ({
        id: prefix + String(i).padStart(3, "0"), societyId, categoryId: l.categoryId, buildingId: l.buildingId,
        description: [doc.reference, l.description].filter(Boolean).join(" · "),
        supplierName: doc.supplier, amount: cents(l.amount) / 100, isPaid: doc.paid,
        date: new Date(doc.date), periodStart: new Date(doc.periodStart), periodEnd: new Date(doc.periodEnd),
      }));
      await tx.charge.createMany({ data: rows });
      await tx.auditLog.createMany({ data: rows.map(row => ({
        societyId, userId, action: "CREATE" as const, entity: "Charge", entityId: row.id,
        details: { buildingId: row.buildingId, amount: row.amount, source: "import-pdf" },
      })) });
      return { created: rows.length };
    });
    if ("created" in result) revalidatePath("/charges", "layout");
    return result;
  } catch {
    return { error: "Import non confirmé. Vérifiez les charges et vos droits avant de réessayer." };
  }
}
