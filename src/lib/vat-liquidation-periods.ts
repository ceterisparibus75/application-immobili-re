/**
 * Périodes des liquidations de TVA (15/12/2026, audit A39).
 *
 * Une liquidation est une écriture OD de référence
 * `vat-liquidation:<début>:<fin>` (`start` / `end` quand une borne manque).
 * Deux liquidations ne doivent jamais couvrir le même jour : le contrôle de TVA
 * écarte les écritures de liquidation déjà passées, donc liquider janvier puis
 * le 1er trimestre soldait deux fois la TVA de janvier (400 € liquidés pour
 * 200 € collectés). Bornes incluses.
 *
 * Module pur, sans dépendance.
 */

export const VAT_LIQUIDATION_REFERENCE_PREFIX = "vat-liquidation:";

export type VatLiquidationPeriod = {
  /** Premier jour couvert (ms), -Infinity si aucune borne de début. */
  from: number;
  /** Dernier jour couvert (ms), +Infinity si aucune borne de fin. */
  to: number;
  /** Période en clair pour les messages, ex. « du 01/01/2026 au 31/01/2026 ». */
  label: string;
};

function parseBound(value: string | undefined | null, fallback: number): number | null {
  if (!value || value === "start" || value === "end") return fallback;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function formatBound(value: string | undefined | null): string | null {
  if (!value || value === "start" || value === "end") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleDateString("fr-FR", { timeZone: "UTC" });
}

function describePeriod(dateFrom: string | null, dateTo: string | null): string {
  const from = formatBound(dateFrom);
  const to = formatBound(dateTo);
  if (from && to) return `du ${from} au ${to}`;
  if (from) return `à partir du ${from}`;
  if (to) return `jusqu'au ${to}`;
  return "sans borne de dates";
}

export function vatLiquidationPeriodFromFilters(filters: {
  dateFrom?: string;
  dateTo?: string;
}): VatLiquidationPeriod | null {
  const from = parseBound(filters.dateFrom, Number.NEGATIVE_INFINITY);
  const to = parseBound(filters.dateTo, Number.POSITIVE_INFINITY);
  if (from === null || to === null) return null;
  return { from, to, label: describePeriod(filters.dateFrom ?? null, filters.dateTo ?? null) };
}

/** Période d'une référence `vat-liquidation:<début>:<fin>`, null si illisible. */
export function parseVatLiquidationReference(reference: string): VatLiquidationPeriod | null {
  if (!reference.startsWith(VAT_LIQUIDATION_REFERENCE_PREFIX)) return null;
  const rest = reference.slice(VAT_LIQUIDATION_REFERENCE_PREFIX.length);
  // Bornes AAAA-MM-JJ (champs date de la page TVA) ou ISO avec heure : la borne
  // de fin est le plus court suffixe « end » ou date valide après un « : ».
  const match = /^(.*):(end|\d{4}-\d{2}-\d{2}(?:T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)?)$/.exec(rest);
  if (!match) return null;
  return vatLiquidationPeriodFromFilters({ dateFrom: match[1], dateTo: match[2] });
}

export function vatLiquidationPeriodsOverlap(a: VatLiquidationPeriod, b: VatLiquidationPeriod): boolean {
  return a.from <= b.to && b.from <= a.to;
}

/**
 * Première liquidation existante dont la période chevauche celle demandée.
 * Une référence illisible est traitée comme couvrant tout (refus prudent).
 */
export function findOverlappingVatLiquidation(
  filters: { dateFrom?: string; dateTo?: string },
  existingReferences: readonly string[]
): VatLiquidationPeriod | null {
  const requested = vatLiquidationPeriodFromFilters(filters) ?? {
    from: Number.NEGATIVE_INFINITY,
    to: Number.POSITIVE_INFINITY,
    label: "demandée",
  };
  for (const reference of existingReferences) {
    const period = parseVatLiquidationReference(reference) ?? {
      from: Number.NEGATIVE_INFINITY,
      to: Number.POSITIVE_INFINITY,
      label: `« ${reference} »`,
    };
    if (vatLiquidationPeriodsOverlap(requested, period)) return period;
  }
  return null;
}
