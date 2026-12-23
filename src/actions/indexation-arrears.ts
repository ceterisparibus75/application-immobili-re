"use server";

// Rappels d'indexation non facturés — lecture seule, À TITRE D'INFORMATION :
// aucune facture complémentaire n'est générée, la décision de réclamer relève
// du gestionnaire.

import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { loadLeaseIndexationArrears } from "@/lib/indexation-arrears-loader";
import { serializeIndexationArrears, type SerializedIndexationArrears } from "@/lib/indexation-arrears";

export async function getLeaseIndexationArrears(
  societyId: string,
  leaseId: string,
): Promise<ActionResult<SerializedIndexationArrears>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "baux", permission: "read" });
    const arrears = await loadLeaseIndexationArrears(societyId, leaseId, new Date());
    if (!arrears) return { success: false, error: "Bail introuvable" };
    return { success: true, data: serializeIndexationArrears(arrears) };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getLeaseIndexationArrears]", error);
    return { success: false, error: "Erreur lors du calcul des rappels d'indexation" };
  }
}
