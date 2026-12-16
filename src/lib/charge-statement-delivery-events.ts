import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  deliveryEventTransition,
  deliveryTransitionData,
  deliveryTransitionWhere,
  CHARGE_DELIVERY_TAG,
  resendEventDate,
  resendMessageId,
  resendTag,
} from "@/lib/email-delivery-transitions";
import type { ResendDeliveryEvent } from "@/lib/email-delivery-proof";

/**
 * Événements Resend sur les preuves d'envoi des décomptes de charges
 * (`ChargeStatementDelivery`) — mêmes règles que les preuves génériques
 * (`email-delivery-transitions.ts`, A228 et A229).
 *
 * Historique (`ChargeStatementDeliveryEvent`) : une ligne par décompte et par
 * identifiant d'événement Svix. Les identifiants déjà enregistrés sont écartés
 * avant l'insertion ; la contrainte `@@unique([deliveryId, providerEventId])`
 * (script `scripts/20261217_reception_preuves.sql`) le garantit en base.
 * `ChargeStatementDelivery` n'a pas de colonne de retard : l'horodatage d'un
 * « retardé » n'est conservé que dans `lastEventAt` et l'historique.
 */
export async function applyChargeStatementDeliveryEvent(input: {
  providerEventId?: string | null;
  event: ResendDeliveryEvent;
}): Promise<{ matched: number; applied: number }> {
  const providerMessageId = resendMessageId(input.event);
  const transition = deliveryEventTransition(input.event.type, input.event.data);
  if (!providerMessageId || !transition) return { matched: 0, applied: 0 };

  // A230 : la preuve du décompte est créée avant l'envoi ; le tag la retrouve
  // si l'événement arrive avant le rattachement de l'identifiant Resend.
  const deliveryIdFromTag = resendTag(input.event, CHARGE_DELIVERY_TAG);
  const deliveries = await prisma.chargeStatementDelivery.findMany({
    where: {
      provider: "resend",
      OR: [{ providerMessageId }, ...(deliveryIdFromTag ? [{ id: deliveryIdFromTag }] : [])],
    },
    select: { id: true },
  });
  if (deliveries.length === 0) return { matched: 0, applied: 0 };

  const date = resendEventDate(input.event);
  const deliveryIds = deliveries.map((delivery) => delivery.id);
  if (deliveryIdFromTag) {
    await prisma.chargeStatementDelivery.updateMany({
      where: { id: { in: deliveryIds }, providerMessageId: null },
      data: { providerMessageId },
    });
  }
  const dateField = transition.dateField === "deliveryDelayedAt" ? null : transition.dateField;
  const effective = { ...transition, dateField };

  const { count: applied } = await prisma.chargeStatementDelivery.updateMany({
    where: deliveryTransitionWhere(deliveryIds, transition.next, date),
    data: deliveryTransitionData(input.event.type, effective, date),
  });
  if (dateField) {
    await prisma.chargeStatementDelivery.updateMany({
      where: { id: { in: deliveryIds }, [dateField]: null },
      data: { [dateField]: date },
    });
  }

  let toRecord = deliveryIds;
  if (input.providerEventId) {
    const already = await prisma.chargeStatementDeliveryEvent.findMany({
      where: { deliveryId: { in: deliveryIds }, providerEventId: input.providerEventId },
      select: { deliveryId: true },
    });
    const known = new Set(already.map((row) => row.deliveryId));
    toRecord = deliveryIds.filter((id) => !known.has(id));
  }
  if (toRecord.length > 0) {
    const payload = JSON.parse(JSON.stringify(input.event)) as Prisma.InputJsonValue;
    await prisma.chargeStatementDeliveryEvent.createMany({
      data: toRecord.map((deliveryId) => ({
        deliveryId,
        provider: "resend",
        providerEventId: input.providerEventId ?? null,
        eventType: input.event.type,
        occurredAt: date,
        payload,
      })),
      skipDuplicates: true,
    });
  }

  return { matched: deliveryIds.length, applied };
}
