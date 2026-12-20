import { verifyUserPassword } from "./bank-change";
import { recentAdminRefusal } from "./security-alerts";

export async function adminGrantError(actor: string, society: string, role: string, password?: string) {
  if (role !== "ADMIN_SOCIETE" && role !== "SUPER_ADMIN") return null;
  if (typeof password !== "string" || !password) return "Mot de passe actuel requis pour nommer un administrateur.";
  return await verifyUserPassword(actor, password) || await recentAdminRefusal(actor, society);
}
