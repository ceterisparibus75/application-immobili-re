import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE } from "./active-society-cookie";

// Un onglet peut encore afficher le dossier de la société précédente.
// Cette vérification complète les contrôles d’appartenance et de droits.
export async function isActiveBauxSociety(societyId: string) {
  return (await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value === societyId;
}
