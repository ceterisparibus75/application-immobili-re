"use server";
import { redirect } from "next/navigation";
import { verifyUserPassword } from "@/lib/bank-change";
import { requireSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";

export async function attestRequester(societyId: string, id: string, form: FormData) {
  const { userId } = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "rgpd", permission: "write" });
  if (form.get("verified") !== "on") return;
  const password = form.get("currentPassword");
  if (typeof password !== "string" || await verifyUserPassword(userId, password)) {
    redirect("/rgpd?verification=refusee");
  }
  const saved = await prisma.gdprRequest.updateMany({
    where: { id, societyId, status: { not: "refused" }, identityVerifiedAt: null },
    data: { identityVerifiedAt: new Date(), identityVerifiedBy: userId },
  });
  if (saved.count) await createAuditLog({ societyId, userId, action: "UPDATE", entity: "GdprRequest", entityId: id,
    details: { event: "IDENTITY_VERIFIED" } });
  revalidatePath("/rgpd");
}
