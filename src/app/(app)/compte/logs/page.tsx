import { redirect } from "next/navigation";

// Doublon historique : la page journal d'audit n'existe qu'à /administration/audit.
export default function CompteLogsRedirect() {
  redirect("/administration/audit");
}
