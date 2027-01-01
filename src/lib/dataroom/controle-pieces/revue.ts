// Dates civiles ISO des exemples fictifs du guide de conservation.
function anniversaire(date: string, annees: number) {
  const cible = Number(date.slice(0, 4)) + annees;
  const mois = Number(date.slice(5, 7));
  const dernier = new Date(Date.UTC(cible, mois, 0)).getUTCDate();
  const jour = Math.min(dernier, Number(date.slice(8)));
  return `${cible}-${date.slice(5, 7)}-${String(jour).padStart(2, "0")}`;
}

export function reperesFacture(departFiscal: string, cloture: string) {
  const ancienne = anniversaire(departFiscal, 6);
  const fiscal = ancienne > "2027-01-01" ? anniversaire(departFiscal, 10) : ancienne;
  const comptable = anniversaire(cloture, 10);
  return { fiscal, comptable, revue: fiscal > comptable ? fiscal : comptable };
}

type Inventaire = {
  preuvePrete: boolean;
  soldeRapproche: boolean;
  responsable: boolean;
  restitutionVerifiee: boolean;
  litige: null | { resolu: boolean; recoursVerifies: boolean; decisionMotivee: boolean };
};

export function revueAvantCloture(inventaire: Inventaire) {
  const { litige } = inventaire;
  const gel = litige !== null && !(litige.resolu && litige.recoursVerifies && litige.decisionMotivee);
  const reserves: string[] = [];
  if (!inventaire.preuvePrete) reserves.push("Preuve à revoir");
  if (!inventaire.soldeRapproche) reserves.push("Solde à rapprocher");
  if (!inventaire.responsable) reserves.push("Responsable à désigner");
  if (!inventaire.restitutionVerifiee) reserves.push("Restitution à vérifier");
  if (gel) reserves.push("Gel maintenu sur F22");
  return {
    dossiers: [
      { id: "F22", gel, ...reperesFacture("2022-06-15", "2022-12-31") },
      { id: "F23", gel: false, ...reperesFacture("2023-06-15", "2023-12-31") },
    ],
    reserves,
  };
}
