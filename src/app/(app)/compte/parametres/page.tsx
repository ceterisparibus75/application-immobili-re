import { redirect } from "next/navigation";

// Doublon historique : la page paramètres n'existe qu'à /parametres.
export default function CompteParametresRedirect() {
  redirect("/parametres");
}
