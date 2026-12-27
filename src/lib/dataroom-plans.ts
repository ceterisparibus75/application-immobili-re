export const roomPlans = {
  STARTER: {
    name: "Starter",
    subscription: "Starter",
    features: [
      "Dossiers, invitations et groupes",
      "Questions, dépôts et rapports",
      "Partage par mot de passe et code e-mail",
    ],
  },
  PRO: {
    name: "Pro",
    subscription: "Pro",
    features: [
      "Tout Dataroom Starter",
      "Signature de confidentialité par code e-mail",
      "Lecture protégée, droits avancés et suivi d’activité",
    ],
  },
  ENTERPRISE: {
    name: "Enterprise",
    subscription: "Enterprise",
    features: [
      "Tout Dataroom Pro",
      "Assistant invité et personnalisation bilingue",
      "Dossier investisseur, simulations et offres",
    ],
  },
} as const;
export type RoomTier = "PRO" | "BUSINESS" | "ENTERPRISE";
export function roomTierOf(plan: keyof typeof roomPlans): RoomTier {
  return plan === "ENTERPRISE" ? "ENTERPRISE" : plan === "PRO" ? "BUSINESS" : "PRO";
}
export function includesTier(current: RoomTier, requested: RoomTier) {
  return current === "ENTERPRISE" || current === requested || requested === "PRO";
}
