import { redirect } from "next/navigation";

// Doublon historique : la page RGPD n'existe qu'à /rgpd.
export default function CompteRgpdRedirect() {
  redirect("/rgpd");
}
