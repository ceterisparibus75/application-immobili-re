import { prisma } from "@/lib/prisma";
import type { IndexType } from "@/generated/prisma/client";
import { toParisDayKey } from "@/lib/paris-date";

export { toParisDayKey };

/**
 * Parution des indices INSEE (IRL, ILC, ILAT, ICC).
 *
 * Source de vérité : `InseeIndex.releasedAt`, renseignée par la synchronisation
 * (src/lib/insee-sync.ts) avec la date de parution INSEE ou, à défaut, la date à
 * laquelle la synchro a constaté l'observation pour la première fois.
 * Lorsque `releasedAt` est inconnue (historique importé), on retombe sur le délai
 * forfaitaire après la fin du trimestre.
 */

export type ReleasableIndexType = Extract<IndexType, "IRL" | "ILC" | "ILAT" | "ICC">;

/** Délai forfaitaire de parution INSEE après la fin du trimestre (jours, approximatif). */
export const INDEX_PUBLICATION_LAG_DAYS: Record<ReleasableIndexType, number> = {
  IRL: 20, // mi-mois suivant le trimestre
  ILC: 80, // ~3e semaine du 3e mois suivant
  ILAT: 80,
  ICC: 80,
};

const DEFAULT_LAG_DAYS = 80;
const DAY_MS = 86_400_000;

export function getPublicationLagDays(indexType: string): number {
  return INDEX_PUBLICATION_LAG_DAYS[indexType as ReleasableIndexType] ?? DEFAULT_LAG_DAYS; // clé inconnue → undefined → défaut
}

/** Dernier jour du trimestre (heure locale, même convention que getApplicableIndexYear). */
export function getQuarterEnd(year: number, quarter: number): Date {
  return new Date(year, quarter * 3, 0);
}

/** Date de parution estimée : fin de trimestre + délai forfaitaire. */
export function getEstimatedReleaseDate(indexType: string, year: number, quarter: number): Date {
  // Ajout en jours calendaires (et non en millisecondes) : insensible au changement d'heure.
  return new Date(year, quarter * 3, getPublicationLagDays(indexType));
}

/**
 * Jour (AAAA-MM-JJ) de parution forfaitaire, calculé en calendrier pur
 * (indépendant du fuseau du processus) : fin de trimestre + délai.
 */
export function getEstimatedReleaseDayKey(indexType: string, year: number, quarter: number): string {
  const utc = Date.UTC(year, quarter * 3, 0) + getPublicationLagDays(indexType) * DAY_MS;
  return new Date(utc).toISOString().slice(0, 10);
}

export interface IndexReleaseInput {
  indexType: string;
  year: number;
  quarter: number;
  releasedAt?: Date | null;
}

/**
 * L'indice était-il paru à la date `date` ?
 * - `releasedAt` connue : paru si `date` tombe le jour même de la parution ou après
 *   (comparaison en jours calendaires Europe/Paris).
 * - sinon : délai forfaitaire (20 j IRL, 80 j ILC/ILAT/ICC après la fin du trimestre),
 *   même règle que getApplicableIndexYear, en jours calendaires Europe/Paris (M3).
 */
export function isIndexReleasedAt(index: IndexReleaseInput, date: Date): boolean {
  if (index.releasedAt) {
    return toParisDayKey(date) >= toParisDayKey(index.releasedAt);
  }
  return toParisDayKey(date) >= getEstimatedReleaseDayKey(index.indexType, index.year, index.quarter);
}

export interface IndexReleaseInfo {
  indexType: string;
  year: number;
  quarter: number;
  /** L'observation existe en base. */
  known: boolean;
  value: number | null;
  /** Date de parution constatée (null si inconnue). */
  releasedAt: Date | null;
  /** Date de parution forfaitaire (fin de trimestre + délai). */
  estimatedReleaseAt: Date;
  /** Date à retenir : releasedAt si connue, sinon l'estimation. */
  effectiveReleaseAt: Date;
  source: "observed" | "estimated";
  valueChangedAt: Date | null;
}

/** Construit l'info de parution à partir d'une ligne InseeIndex (ou null si absente). Pure. */
export function buildIndexReleaseInfo(
  indexType: string,
  quarter: number,
  year: number,
  row: { value: number; releasedAt: Date | null; valueChangedAt: Date | null } | null,
): IndexReleaseInfo {
  const estimatedReleaseAt = getEstimatedReleaseDate(indexType, year, quarter);
  const releasedAt = row?.releasedAt ?? null;
  return {
    indexType,
    year,
    quarter,
    known: row !== null,
    value: row?.value ?? null,
    releasedAt,
    estimatedReleaseAt,
    effectiveReleaseAt: releasedAt ?? estimatedReleaseAt,
    source: releasedAt ? "observed" : "estimated",
    valueChangedAt: row?.valueChangedAt ?? null,
  };
}

/**
 * Informations de parution d'un indice (lecture BDD). Table globale, non scopée société.
 * Pour décider si l'indice est paru à une date : `isIndexReleasedAt(info, date)`.
 */
export async function getIndexReleaseInfo(
  indexType: ReleasableIndexType,
  quarter: number,
  year: number,
): Promise<IndexReleaseInfo> {
  const row = await prisma.inseeIndex.findUnique({
    where: { indexType_year_quarter: { indexType, year, quarter } },
    select: { value: true, releasedAt: true, valueChangedAt: true },
  });
  return buildIndexReleaseInfo(indexType, quarter, year, row);
}
