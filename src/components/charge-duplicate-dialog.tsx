import type { Duplicate } from "@/lib/charge-duplicate";

export function duplicateDialog(duplicate: Duplicate) {
  return {
    title: "S’agit-il de deux dépenses distinctes ?",
    description: <span className="space-y-3 block">
      <span className="block">{duplicate.message}</span>
      <a className="block text-primary underline" href={`/charges/${duplicate.id}`} target="_blank" rel="noopener noreferrer">Ouvrir la charge dans un nouvel onglet</a>
      <span className="block">Si la dépense est déjà enregistrée, annulez. Continuer ajoutera une charge supplémentaire aux décomptes.</span>
    </span>,
    confirmLabel: "Dépense distincte, continuer",
    cancelLabel: "Annuler",
  };
}
