// Ce repérage ne transmet ni le texte des pages ni le résultat du contrôle interne des baux.
export type IndexPage = { page: number; indices: string[]; signals: string[] };
export function indexationPages(pages: string[]): IndexPage[] {
  return pages.flatMap((source, i) => {
    const text = source.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
    const indices = [
      ["IRL", /\bi\.?r\.?l\b|indice de reference des loyers/],
      ["ILC", /\bi\.?l\.?c\b|indice des loyers commerciaux/],
      ["ILAT", /\bi\.?l\.?a\.?t\b|indice des loyers des activites tertiaires/],
      ["ICC", /\bi\.?c\.?c\b|indice du cout de la construction/],
    ] as const;
    const matches = indices.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
    const signals = [
      [
        "clause",
        /\bindexation\b|echelle mobile|revision (?:annuelle|triennale|du loyer|des loyers)|loyer (?:sera )?(?:revise|indexe)/,
      ],
      ["période", /trimestre|anniversaire|periodicite|date de revision/],
      ["limite", /plafond|plafonn|plancher|franchise|gel du loyer/],
      ["avenant", /\bavenant\b/],
    ] as const;
    const labels = signals.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
    return matches.length || labels.includes("clause")
      ? [{ page: i + 1, indices: matches, signals: labels }]
      : [];
  });
}
export const indexInstructions = [
  "Tu es l’agent documentaire Indexations. Compare bail, avenants, avis de révision et états locatifs en distinguant chaque bail et chaque date.",
  "Recherche l’indice prévu, le trimestre de référence, la périodicité, la date d’effet, le loyer de base HT hors charges et sa fréquence, les indices et montants constatés, les plafonds et planchers.",
  "Cite séparément la source précise de chaque donnée. Distingue la clause, la dernière application constatée et les éléments manquants. Signale les divergences et les points à faire vérifier.",
  "N’invente aucun indice, date, chiffre ou rappel de loyer. Ne calcule ni créance ni rendement. Ne conclus pas à un droit de révision. Si une valeur manque, ne l’extrapole pas.",
].join(" ");
