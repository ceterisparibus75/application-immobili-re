// Modes d'application du taux fixe d'un bail (A194). Module sans dépendance
// serveur : lu par les composants client (libellés, champ du formulaire) comme
// par le moteur de révision (src/lib/rent-revision-proposal.ts, qui le
// réexporte). rent-revision-proposal importe insee-release, donc Prisma : un
// composant client ne doit pas l'importer pour ces seules constantes.
export const FIXED_RATE_MODES = ["PAR_REVISION", "PAR_AN"] as const;
export type FixedRateMode = (typeof FIXED_RATE_MODES)[number];
