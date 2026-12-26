export const solutions = {
  gestion: "Gestion locative",
  dataroom: "MyGestia Dataroom autonome",
  transfert: "MyGestia Transfert autonome",
  marque: "Marque blanche",
} as const;

export type Solution = keyof typeof solutions;
export type Needs = { lots: number; companies: number; storage: number; signatures: number };
export const bounds = {
  lots: [0, 100000],
  companies: [1, 10000],
  storage: [0, 100000],
  signatures: [0, 100000],
} as const;

export function validNumbers(needs: Needs) {
  return (Object.keys(bounds) as (keyof Needs)[]).every((key) => {
    const [min, max] = bounds[key];
    return Number.isInteger(needs[key]) && needs[key] >= min && needs[key] <= max;
  });
}

// Estimation sur le nombre maximal de lots d'une société. Le nombre d'utilisateurs
// et les contrats de couverture sont à vérifier au moment de la demande.
export function managementPlan({ lots, companies }: Needs) {
  if (lots > 50 || companies > 3) return "Enterprise";
  if (lots > 20 || companies > 1) return "Pro";
  return "Starter";
}

export function contactLink(solution: Solution, values?: Needs) {
  const params = new URLSearchParams({ offre: solution });
  if (values && validNumbers(values)) {
    for (const key of Object.keys(bounds) as (keyof Needs)[]) params.set(key, String(values[key]));
  }
  return "/contact?" + params.toString() + "#demande";
}

export function contactDefaults(params: Pick<URLSearchParams, "get">) {
  const key = params.get("offre");
  if (!key || !Object.hasOwn(solutions, key)) return null;
  const solution = key as Solution;
  const read = (field: keyof Needs) => {
    const text = params.get(field);
    return text && /^\d{1,6}$/.test(text) ? Number(text) : NaN;
  };
  const needs = {
    lots: read("lots"),
    companies: read("companies"),
    storage: read("storage"),
    signatures: read("signatures"),
  };
  const valid = validNumbers(needs);
  const message = [
    "Bonjour,",
    "Je souhaite connaître les conditions et le tarif de la solution " + solutions[solution] + ".",
    ...(valid
      ? [
          "Notre projet concerne " + needs.companies + (needs.companies === 1 ? " société" : " sociétés") + ".",
          "Nous prévoyons jusqu’à " + needs.lots + (needs.lots === 1 ? " lot" : " lots") + " par société et " + needs.storage + " Go de stockage.",
          "Nous estimons le volume mensuel à " + needs.signatures + (needs.signatures === 1 ? " enveloppe de signature." : " enveloppes de signature."),
          ...(needs.signatures ? ["Merci de distinguer les frais du prestataire de signature."] : []),
        ]
      : []),
    "Merci de me recontacter pour préciser ces besoins.",
  ].join("\n");
  return {
    message,
    plan: solution === "gestion" ? (valid ? managementPlan(needs).toLowerCase() : "unknown") : solution,
    // La demande de contact porte sur le portefeuille total.
    portfolio:
      valid && needs.companies === 1
        ? needs.lots === 0
          ? "none"
          : needs.lots < 10
            ? "<10"
            : needs.lots <= 50
              ? "10-50"
              : needs.lots <= 200
                ? "50-200"
                : "200+"
        : "",
  };
}
