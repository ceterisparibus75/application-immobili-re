import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

export const VERIFY_PA = "Dépôt à vérifier dans la plateforme avant toute nouvelle tentative.";

// La réservation est créée uniquement lors de la numérotation. Une absence n'est
// jamais interprétée comme une autorisation, même après purge des traces.
export async function reservePA(
  societyId: string, invoiceId: string, number: string, userId: string,
  channel: "PA" | "CHORUS",
) {
  const identity = { societyId, invoiceId, invoiceNumber: number };
  const audit = { societyId, entityId: invoiceId, userId, action: "CREATE" as const };
  const id = "pa-" + createHash("sha256").update(JSON.stringify([societyId, number, null])).digest("hex");
  try {
    return await prisma.$transaction(async tx => {
      const live = await tx.$queryRaw<{id:string}[]>`
        SELECT id FROM "Invoice" WHERE id = ${invoiceId} AND "societyId" = ${societyId}
        AND "invoiceNumber" = ${number} AND status NOT IN ('BROUILLON','ANNULEE')
        AND ("einvoiceXmlUrl" IS NULL OR "einvoiceXmlUrl" LIKE 'invoices/%')
        FOR UPDATE`;
      if (live.length !== 1) return null;
      const existing = await tx.auditLog.findFirst({
        where: { societyId, entityId: invoiceId, entity: "PAAttempt", action: "CREATE" },
        select: { id: true },
      });
      if (existing) return null;
      const claimed = await tx.depositReservation.updateMany({
        where: { ...identity, state: "READY", attempt: 0, channel: null },
        data: { state: "PENDING", channel, attempt: { increment: 1 } },
      });
      if (claimed.count !== 1) return null;
      // Toute erreur d'audit annule également la réservation.
      await tx.auditLog.create({ data: {
        ...audit, id, entity: "PAAttempt", details: { previousAttempt: null, channel, attempt: 1 },
      } });
      return { ...identity, channel, attempt: 1 };
    });
  } catch (error) {
    if ((error as {code?: string})?.code === "P2002") return null;
    throw error;
  }
}

type Ticket = NonNullable<Awaited<ReturnType<typeof reservePA>>>;

// Un refus reste bloquant. Aucun chemin de réouverture sur simple HTTP 400.
export async function finishPA(ticket: Ticket, outcome: { flowId: string } | { refusalBy: string }) {
  await prisma.$transaction(async tx => {
    const sent = "flowId" in outcome;
    const updated = await tx.depositReservation.updateMany({
      where: { ...ticket, state: "PENDING" },
      data: { state: sent ? "SENT" : "REJECTED" },
    });
    if (updated.count !== 1) throw new Error(VERIFY_PA);
    const { invoiceId, societyId, invoiceNumber } = ticket;
    if (sent) {
      if (!outcome.flowId.trim() || outcome.flowId !== outcome.flowId.trim()) throw new Error(VERIFY_PA);
      await tx.invoice.update({
        where: { id: invoiceId, societyId, invoiceNumber, status: { notIn: ["BROUILLON","ANNULEE"] },
          OR: [{ einvoiceXmlUrl: null }, { einvoiceXmlUrl: { startsWith: "invoices/" } }] },
        data: { einvoiceXmlUrl: outcome.flowId, einvoiceGeneratedAt: new Date() },
      });
    } else {
      const id = "pa-" + createHash("sha256").update(JSON.stringify([societyId, invoiceNumber, null])).digest("hex");
      await tx.auditLog.create({ data: {
        societyId, entityId: invoiceId, userId: outcome.refusalBy, action: "CREATE",
        id: "ref-" + id, entity: "PAExplicitRefusal",
        details: { attempt: id, channel: ticket.channel, status: 400 },
      } });
    }
  });
}
