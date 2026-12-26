import { requireSocietyActionContext } from "@/lib/action-society";
import { requireModulePermission } from "@/lib/permissions";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";

// Même règle pour le comparateur, la présentation et les indicateurs financiers du pilotage.
export async function requireInvestmentAccess(societyId: string) {
  const { userId } = await requireSocietyActionContext(societyId, {
    minRole: "ADMIN_SOCIETE",
    module: "documents",
    permission: "write",
  });
  if (!(await hasDataroomTier(societyId, "ENTERPRISE"))) throw Error("Enterprise requis.");
  await Promise.all(
    (["patrimoine", "baux", "charges", "facturation", "banque"] as const).map((module) =>
      requireModulePermission(userId, societyId, module, "read"),
    ),
  );
  return userId;
}
