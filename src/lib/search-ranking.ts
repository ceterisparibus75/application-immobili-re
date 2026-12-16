/**
 * Classement par pertinence de la recherche globale (A271, audit du 16/12/2026).
 *
 * Rang 0 = correspondance exacte, 1 = début du texte, 2 = contient, 3 = trouvé par un autre
 * champ (nom du locataire, immeuble…). À rang égal : ordre naturel du libellé (« Lot 2 » avant
 * « Lot 10 »). Comparaison sans casse ni accents. Module pur.
 */

export type MatchRank = 0 | 1 | 2 | 3;

const collator = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });

export function normalizeSearchText(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/** Meilleur rang obtenu par la requête sur l'un des champs fournis. */
export function matchRank(query: string, values: Array<string | null | undefined>): MatchRank {
  const q = normalizeSearchText(query);
  let best: MatchRank = 3;
  for (const raw of values) {
    if (!raw) continue;
    const value = normalizeSearchText(raw);
    if (value === q) return 0;
    if (value.startsWith(q)) best = Math.min(best, 1) as MatchRank;
    else if (value.includes(q)) best = Math.min(best, 2) as MatchRank;
  }
  return best;
}

/**
 * Fusionne les lots de résultats (doublons retirés par `id`), les classe et garde les `limit`
 * premiers.
 */
export function rankByRelevance<T extends { id: string }>(
  batches: T[][],
  query: string,
  options: {
    limit: number;
    /** Champs comparés à la requête, du plus significatif au moins significatif. */
    fields: (row: T) => Array<string | null | undefined>;
    /** Libellé de départage à rang égal. */
    label: (row: T) => string;
  },
): T[] {
  const seen = new Set<string>();
  const rows: T[] = [];
  for (const batch of batches) {
    for (const row of batch) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
  }
  return rows
    .map((row) => ({ row, rank: matchRank(query, options.fields(row)), label: options.label(row) }))
    .sort((a, b) => a.rank - b.rank || collator.compare(a.label, b.label))
    .slice(0, options.limit)
    .map((entry) => entry.row);
}
