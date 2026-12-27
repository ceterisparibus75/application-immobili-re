import { manualPostalTax, storedVat, verifyPostalVat } from "./vat";
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { requireSocietyAccess } from "@/lib/permissions";
import {
  configMySendingBox,
  creerLettre,
  validerAdresse,
  type AdresseMSB,
} from "./mysendingbox-client";

export function postalPolicy(revision: boolean) {
  return {
    minRole: "GESTIONNAIRE",
    module: revision ? "baux" : "relances",
    permission: "write",
  } as const;
}

export async function fulfillPostal(session: Stripe.Checkout.Session) {
  const id = session.metadata?.postalId;
  if (!id || session.mode !== "payment" || session.payment_status !== "paid")
    return;
  const row = await prisma.postalLetter.findUnique({ where: { id } });
  const vat = storedVat(row?.addresses);
  if (
    !row ||
    row.sessionId !== session.id ||
    session.currency !== "eur" ||
    session.amount_subtotal !== row.quotedCents ||
    (!vat && session.automatic_tax?.status !== "complete") ||
    !session.amount_total ||
    session.amount_total < row.quotedCents ||
    session.livemode !== (row.environment === "production")
  )
    throw new Error("Paiement postal incohérent");
  if (row.state !== "PENDING") return;
  const { societyId, actorId: userId } = row;
  const claim = await prisma.postalLetter.updateMany({
    where: { id, societyId, sessionId: session.id, state: "PENDING" },
    data: {
      state: "SENDING",
      priceCents: session.amount_total,
      nextCheck: new Date(Date.now() + 600000),
    },
  });
  if (!claim.count) return;
  // Une perte de réponse après le POST ne doit jamais provoquer une deuxième expédition.
  let reason = "TVA_OU_ADRESSE";
  try {
    if ((!vat && manualPostalTax()) || (vat && !verifyPostalVat(session, vat, row.quotedCents)))
      throw new Error("TVA ou adresse de facturation à vérifier");
    reason = "CONFIGURATION_OU_DOSSIER";
    if (configMySendingBox().environment !== row.environment)
      throw new Error("Environnement postal incompatible");
    await requireSocietyAccess(
      userId,
      societyId,
      postalPolicy(row.source.startsWith("revision/")),
    );
    const tenant = await prisma.tenant.findFirst({
      where: {
        id: row.tenantId,
        societyId,
        deletedAt: null,
        society: { isDemo: false },
      },
      select: { id: true },
    });
    if (!tenant) throw new Error("Dossier postal indisponible");
    if (row.source.startsWith("revision/")) {
      const { revisionForPost } = await import("./prepare");
      const revision = await revisionForPost(
        societyId,
        row.source.slice("revision/".length),
      );
      if (revision.lease.tenantId !== row.tenantId)
        throw new Error("Destinataire modifié");
    }
    const addresses = row.addresses as unknown as {
      from: AdresseMSB;
      to: AdresseMSB;
    };
    const from = validerAdresse(addresses.from);
    const to = validerAdresse(addresses.to);
    reason = "TRANSMISSION_A_RAPPROCHER";
    const letter = await creerLettre({
      from,
      to,
      mode: row.mode === "LRAR" ? "LRAR" : "ECOPLI",
      nomFichier: "courrier.pdf",
      pdf: Buffer.from(row.pdf),
      description: "MyGestia " + id,
      idempotence: id,
      metadata: { postalId: id },
    });
    if (!letter._id || letter.error) throw new Error("Pli à contrôler");
    await prisma.postalLetter.update({
      where: { id, societyId },
      data: {
        state: "SENT",
        nextCheck: new Date(),
        providerId: letter._id,
        providerTotal: letter.price?.total,
      },
    });
    await createAuditLog({
      societyId,
      userId,
      entity: "PostalLetter",
      entityId: id,
      action: "UPDATE",
      details: { state: "SENT" },
    });
  } catch {
    await prisma.postalLetter.updateMany({
      where: { societyId, id, state: "SENDING" },
      data: { state: "CHECK" },
    });
    await createAuditLog({
      societyId,
      userId,
      entity: "PostalLetter",
      entityId: id,
      action: "UPDATE",
      details: { state: "CHECK", reason },
    });
    throw new Error("Paiement reçu, envoi postal à vérifier");
  }
  // L'échec du classement est repris par le cron, indépendamment du paiement.
  try {
    const { archivePostal } = await import("./archive");
    await archivePostal(id, societyId);
  } catch {
    console.error("Classement postal à reprendre", id);
  }
}
