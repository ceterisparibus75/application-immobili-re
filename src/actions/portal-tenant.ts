"use server";

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { contactDataFromTenant } from "@/lib/tenant-contact-sync";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";

const updateContactSchema = z
  .object({
    phone: z.string().trim().min(1).max(40).regex(/^[^<>]+$/, "Les chevrons sont interdits").optional(),
    mobile: z.string().trim().min(1).max(40).regex(/^[^<>]+$/, "Les chevrons sont interdits").optional(),
    address: z.string().trim().min(1).max(500).regex(/^[^<>]+$/, "Les chevrons sont interdits").optional(),
  })
  .refine((d) => d.phone || d.mobile || d.address, {
    message: "Au moins un champ est requis",
  });

export async function updatePortalTenantContact(
  input: { phone?: string; mobile?: string; address?: string }
): Promise<ActionResult<void>> {
  try {
    const session = await requirePortalAuth();

    const parsed = updateContactSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    // Locataire de la session (tenantId du JWT), accès portail non révoqué.
    const portal = await resolvePortalTenant(session);
    if (!portal) return { success: false, error: "Locataire introuvable" };

    const tenant = await prisma.tenant.findFirst({
      where: { id: portal.tenantId, societyId: portal.societyId },
      select: { id: true, societyId: true, entityType: true, phone: true, mobile: true, personalAddress: true, companyAddress: true },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    const addressField = tenant.entityType === "PERSONNE_MORALE" ? "companyAddress" : "personalAddress";
    const currentAddress = tenant[addressField] ?? null;

    const updateData: Record<string, string> = {};
    if (parsed.data.phone) updateData.phone = parsed.data.phone;
    if (parsed.data.mobile) updateData.mobile = parsed.data.mobile;
    if (parsed.data.address) updateData[addressField] = parsed.data.address;

    // Captures avant/apres pour justification bailleur
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};
    if (parsed.data.phone) { before.phone = tenant.phone ?? null; after.phone = parsed.data.phone; }
    if (parsed.data.mobile) { before.mobile = tenant.mobile ?? null; after.mobile = parsed.data.mobile; }
    if (parsed.data.address) { before.address = currentAddress; after.address = parsed.data.address; }

    const updated = await prisma.tenant.update({
      where: { id: tenant.id, societyId: portal.societyId },
      data: updateData,
    });

    // Fiche d'annuaire liée recopiée depuis le locataire, comme `updateTenant`
    // (revue R17, M5) : sinon la synchronisation suivante annoncerait le
    // remplacement des anciens téléphones.
    if (parsed.data.phone || parsed.data.mobile) {
      await prisma.contact.updateMany({
        where: { tenantId: tenant.id, societyId: portal.societyId },
        data: contactDataFromTenant(updated),
      });
    }

    await createAuditLog({
      societyId: tenant.societyId,
      // Locataire du portail : pas de compte User (clé étrangère AuditLog_userId_fkey) ;
      // il est identifié dans les détails.
      userId: undefined,
      action: "UPDATE",
      entity: "Tenant",
      entityId: tenant.id,
      details: {
        event: "PORTAL_TENANT_CONTACT_UPDATE",
        source: "portal_locataire",
        tenantId: tenant.id,
        tenantEmail: session.email,
        before,
        after,
      },
    });

    return { success: true };
  } catch (error) {
    console.error("[updatePortalTenantContact]", error);
    return { success: false, error: "Erreur lors de la mise a jour" };
  }
}
