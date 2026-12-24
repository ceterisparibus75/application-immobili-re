import { requireSocietyAccess } from "@/lib/permissions";

export async function authorize(userId: string, societyId: string) {
  for (const feature of [
    "comptabilite",
    "banque",
    "charges",
    "baux",
    "patrimoine",
    "facturation",
    "documents",
  ] as const)
    await requireSocietyAccess(userId, societyId, {
      minRole: "COMPTABLE",
      module: feature,
      permission: "read",
    });
}
