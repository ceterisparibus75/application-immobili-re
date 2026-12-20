"use server";
import { requireSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";

export async function attestRequester(societyId: string, id: string, form: FormData) {
  const { userId } = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");
  if (form.get("verified") !== "on") return;
  const saved = await prisma.gdprRequest.updateMany({
    where: { id, societyId, status: { not: "refused" }, identityVerifiedAt: null },
    data: { identityVerifiedAt: new Date(), identityVerifiedBy: userId },
  });
  if (saved.count) await createAuditLog({ societyId, userId, action: "UPDATE", entity: "GdprRequest", entityId: id,
    details: { event: "IDENTITY_VERIFIED" } });
  revalidatePath("/rgpd");
}
