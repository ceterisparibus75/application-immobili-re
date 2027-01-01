"use server";

import { isActiveBauxSociety } from "@/lib/baux-society";

import { journalEnabled, splitStorageEnabled } from "@/lib/baux-trial";
import { getOptionalSocietyActionContext } from "@/lib/action-society";

// Revalidation des panneaux ouverts uniquement. Les lectures gardent leurs propres contrôles.
export async function historyAccess(societyId: string, view: "journal" | "versions") {
  if (typeof societyId !== "string" || !societyId || !["journal", "versions"].includes(view)) return false;
  if (!(view === "journal" ? journalEnabled() : splitStorageEnabled())) return false;
  if (!await isActiveBauxSociety(societyId)) return false;
  const charges = await getOptionalSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE", module: "charges", permission: view === "journal" ? "write" : "read",
  });
  if (!charges) return false;
  if (view === "versions" && !await getOptionalSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE", module: "baux", permission: "read",
  })) return false;
  return !!await getOptionalSocietyActionContext(societyId, {
    minRole: view === "journal" ? "GESTIONNAIRE" : undefined, module: "documents", permission: "read",
  });
}
