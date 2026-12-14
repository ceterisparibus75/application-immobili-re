import { redirect } from "next/navigation";

// Doublon historique : la page fusions n'existe qu'à /administration/fusions.
export default function CompteFusionsRedirect() {
  redirect("/administration/fusions");
}
