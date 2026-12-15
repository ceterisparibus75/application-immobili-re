import { prisma } from "@/lib/prisma";
import {
  getEstimatedReleaseDate,
  getQuarterEnd,
  type ReleasableIndexType,
} from "@/lib/insee-release";

/**
 * Synchronisation des indices INSEE (IRL, ILC, ILAT, ICC) — module unique utilisé par
 * le cron `/api/cron/sync-indices` et l'action `syncInseeIndices`.
 *
 * API BDM (Base de données macroéconomiques) INSEE :
 *   https://api.insee.fr/series/BDM/data/SERIES_BDM/{IDBANK}[?lastNObservations=N]
 *
 * Accès public, SANS authentification (vérifié le 08/12/2026 : HTTP 200 sans en-tête
 * Authorization). `INSEE_API_KEY` / `INSEE_API_SECRET` ne sont donc PAS utilisées par
 * cette synchronisation ; elles restent déclarées (optionnelles) dans src/lib/env.ts.
 *
 * Réponse SDMX-ML StructureSpecific :
 *   <Series IDBANK=".." LAST_UPDATE="2026-10-15" ...>
 *     <Obs TIME_PERIOD="2026-Q3" OBS_VALUE="148.06" OBS_QUAL="DEF" DATE_JO="2026-10-16"/>
 * - LAST_UPDATE : date de dernière mise à jour de la série par l'INSEE (= date de
 *   parution INSEE de la dernière observation quand celle-ci vient de paraître) ;
 * - DATE_JO : date de publication au Journal officiel (postérieure à la parution INSEE,
 *   absente ou très tardive pour l'historique rétropolé) — utilisée seulement comme borne.
 * Sans `lastNObservations`, l'API renvoie l'historique complet (≈ 300 observations max).
 */

// IDBANK vérifiés en avril 2026 — séries de base (valeur absolue, pas variation)
export const INSEE_SERIES: Record<ReleasableIndexType, string> = {
  IRL: "001515333", // Indice de Référence des Loyers
  ILC: "001532540", // Indice des Loyers Commerciaux (base 100 T1 2008)
  ILAT: "001617112", // Indice des Loyers des Activités Tertiaires (base 100 T1 2010)
  ICC: "000008630", // Indice du Coût de la Construction
};

export const INSEE_INDEX_TYPES = Object.keys(INSEE_SERIES) as ReleasableIndexType[]; // clés littérales de INSEE_SERIES

const INSEE_BDM_BASE_URL = "https://api.insee.fr/series/BDM/data/SERIES_BDM";
/** Nombre d'observations récupérées en synchro incrémentale (3 ans). */
export const INCREMENTAL_OBSERVATIONS = 12;
/** Variation trimestrielle au-delà de laquelle une nouvelle valeur est jugée invraisemblable. */
export const MAX_QUARTERLY_VARIATION = 0.1;
/** Au-delà de ce délai après la parution forfaitaire, une observation est historique. */
const RECENT_RELEASE_WINDOW_DAYS = 60;
const VALUE_EPSILON = 1e-6;
const FETCH_TIMEOUT_MS = 20_000;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export interface InseeObservation {
  period: string;
  value: string;
  /** Date de publication au JO (AAAA-MM-JJ), si fournie. */
  dateJo?: string;
}

export interface InseeSeriesData {
  /** Date de dernière mise à jour de la série (AAAA-MM-JJ), si fournie. */
  lastUpdate?: string;
  observations: InseeObservation[];
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_:][\w:.-]*)="([^"]*)"/g;
  let m;
  while ((m = attrRegex.exec(tag)) !== null) attrs[m[1]] = m[2];
  return attrs;
}

/**
 * Extrait les observations d'une réponse SDMX-ML de l'API BDM.
 * Supporte StructureSpecific (format actuel, attributs dans n'importe quel ordre)
 * et Generic (ancien format).
 */
export function parseSDMXSeries(xml: string): InseeSeriesData {
  const observations: InseeObservation[] = [];

  const seriesTag = xml.match(/<Series\s[^>]*>/);
  const lastUpdate = seriesTag ? parseAttributes(seriesTag[0]).LAST_UPDATE : undefined;

  const obsRegex = /<Obs\s[^>]*?\/?>/g;
  let match;
  while ((match = obsRegex.exec(xml)) !== null) {
    const attrs = parseAttributes(match[0]);
    if (attrs.TIME_PERIOD && attrs.OBS_VALUE !== undefined) {
      observations.push({
        period: attrs.TIME_PERIOD,
        value: attrs.OBS_VALUE,
        ...(attrs.DATE_JO ? { dateJo: attrs.DATE_JO } : {}),
      });
    }
  }

  if (observations.length === 0) {
    const genRegex = /<(?:generic:)?Obs>([\s\S]*?)<\/(?:generic:)?Obs>/g;
    while ((match = genRegex.exec(xml)) !== null) {
      const block = match[1];
      const periodMatch = block.match(/id="TIME_PERIOD"\s+value="([^"]+)"/);
      const valueMatch = block.match(/<(?:generic:)?ObsValue\s+value="([^"]+)"/);
      if (periodMatch && valueMatch) {
        observations.push({ period: periodMatch[1], value: valueMatch[1] });
      }
    }
  }

  return { ...(lastUpdate ? { lastUpdate } : {}), observations };
}

/** Période INSEE "AAAA-QN" / "AAAA-TN" / "AAAA-N" → { year, quarter } (trimestre 1 à 4). */
export function parsePeriod(period: string): { year: number; quarter: number } | null {
  const m = period.match(/^(\d{4})-[TQ]?([1-4])$/i);
  if (!m) return null;
  return { year: parseInt(m[1], 10), quarter: parseInt(m[2], 10) };
}

/** "AAAA-MM-JJ" → Date à minuit UTC (jour calendaire), ou null si invalide. */
export function parseInseeDate(value: string | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------
// Règles pures : date de parution et vraisemblance
// ---------------------------------------------------------------------------

/**
 * Date de parution à enregistrer pour une observation constatée pour la première fois.
 * - dernière observation de la série et LAST_UPDATE postérieure à la fin du trimestre :
 *   LAST_UPDATE (date de parution INSEE), bornée par DATE_JO ;
 * - observation récente (au plus 60 j après la parution forfaitaire) : date du constat
 *   (`now`), bornée par DATE_JO ;
 * - sinon (historique importé) : null → le délai forfaitaire s'applique.
 */
export function computeReleasedAt(input: {
  indexType: string;
  year: number;
  quarter: number;
  isLatest: boolean;
  lastUpdate?: Date | null;
  dateJo?: Date | null;
  now: Date;
}): Date | null {
  const { indexType, year, quarter, isLatest, lastUpdate, dateJo, now } = input;
  const quarterEnd = getQuarterEnd(year, quarter);
  const minDate = (a: Date, b: Date | null | undefined): Date => (b && b.getTime() < a.getTime() ? b : a);

  if (isLatest && lastUpdate && lastUpdate.getTime() > quarterEnd.getTime() && lastUpdate.getTime() <= now.getTime()) {
    return minDate(lastUpdate, dateJo);
  }

  const recentLimit = getEstimatedReleaseDate(indexType, year, quarter).getTime() + RECENT_RELEASE_WINDOW_DAYS * DAY_MS;
  if (now.getTime() <= recentLimit) {
    return minDate(now, dateJo && dateJo.getTime() > quarterEnd.getTime() ? dateJo : null);
  }
  return null;
}

/** Variation relative entre deux valeurs (|new/prev − 1|). */
export function quarterlyVariation(previous: number, next: number): number {
  if (previous === 0) return Number.POSITIVE_INFINITY;
  return Math.abs(next / previous - 1);
}

export function isPlausibleQuarterlyVariation(previous: number, next: number): boolean {
  return quarterlyVariation(previous, next) <= MAX_QUARTERLY_VARIATION;
}

function previousQuarter(year: number, quarter: number): { year: number; quarter: number } {
  return quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: quarter - 1 };
}

const periodKey = (year: number, quarter: number): string => `${year}-${quarter}`;

// ---------------------------------------------------------------------------
// Synchronisation
// ---------------------------------------------------------------------------

export type InseeAnomalyKind = "REVISED_VALUE" | "QUARTERLY_JUMP";

export interface InseeAnomaly {
  indexType: ReleasableIndexType;
  year: number;
  quarter: number;
  kind: InseeAnomalyKind;
  storedValue: number | null;
  receivedValue: number;
  message: string;
}

export interface InseeSeriesSyncResult {
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  anomalies: InseeAnomaly[];
  error?: string;
}

export interface InseeSyncOptions {
  /** Types à synchroniser (défaut : tous). */
  indexTypes?: readonly string[];
  /** Import de l'historique complet (sinon les 12 dernières observations). */
  full?: boolean;
  /**
   * Accepte explicitement les valeurs modifiées a posteriori et les variations > 10 %
   * (réservé à un usage manuel contrôlé). Sinon : anomalie journalisée, rien n'est écrit.
   */
  acceptAnomalies?: boolean;
  /**
   * Acceptation ciblée (action « Forcer l'acceptation » de /baux/revisions) : seules ces
   * périodes sont acceptées, et seulement si la valeur reçue est exactement celle
   * confirmée par l'utilisateur. Les autres anomalies restent bloquées.
   */
  acceptPeriods?: readonly InseeAcceptedPeriod[];
  now?: Date;
}

export interface InseeAcceptedPeriod {
  year: number;
  quarter: number;
  value: number;
}

export interface InseeSyncResult {
  results: Partial<Record<ReleasableIndexType, InseeSeriesSyncResult>>;
  /** Nombre de valeurs créées ou modifiées. */
  totalWritten: number;
  anomalyCount: number;
  errors: string[];
}

export async function fetchInseeSeries(seriesId: string, options: { full?: boolean } = {}): Promise<InseeSeriesData> {
  const url = options.full
    ? `${INSEE_BDM_BASE_URL}/${seriesId}`
    : `${INSEE_BDM_BASE_URL}/${seriesId}?lastNObservations=${INCREMENTAL_OBSERVATIONS}`;
  const response = await fetch(url, {
    headers: { Accept: "application/xml, text/xml, */*" },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`erreur INSEE (HTTP ${response.status}) pour la série ${seriesId}`);
  }
  return parseSDMXSeries(await response.text());
}

interface StoredIndex {
  id: string;
  year: number;
  quarter: number;
  value: number;
}

/** Synchronise une série à partir de données déjà récupérées. */
export async function applyInseeSeries(
  indexType: ReleasableIndexType,
  data: InseeSeriesData,
  options: { acceptAnomalies?: boolean; acceptPeriods?: readonly InseeAcceptedPeriod[]; now?: Date } = {},
): Promise<InseeSeriesSyncResult> {
  const now = options.now ?? new Date();
  const accepts = (obs: { year: number; quarter: number; value: number }): boolean =>
    options.acceptAnomalies === true ||
    (options.acceptPeriods ?? []).some(
      (p) => p.year === obs.year && p.quarter === obs.quarter && Math.abs(p.value - obs.value) < VALUE_EPSILON,
    );
  const result: InseeSeriesSyncResult = { fetched: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, anomalies: [] };

  const parsed: Array<{ year: number; quarter: number; value: number; dateJo: Date | null }> = [];
  for (const obs of data.observations) {
    const period = parsePeriod(obs.period);
    const value = parseFloat(obs.value);
    if (!period || !Number.isFinite(value) || value <= 0) {
      result.skipped++;
      continue;
    }
    parsed.push({ ...period, value, dateJo: parseInseeDate(obs.dateJo) });
  }
  parsed.sort((a, b) => a.year - b.year || a.quarter - b.quarter);
  result.fetched = parsed.length;
  if (parsed.length === 0) return result;

  const storedRows: StoredIndex[] = await prisma.inseeIndex.findMany({
    where: { indexType },
    select: { id: true, year: true, quarter: true, value: true },
  });
  const stored = new Map(storedRows.map((r) => [periodKey(r.year, r.quarter), r]));
  // Valeurs retenues (base + nouvelles acceptées), pour le contrôle de variation.
  const retained = new Map<string, number>(storedRows.map((r) => [periodKey(r.year, r.quarter), r.value]));

  const latest = parsed[parsed.length - 1];
  const lastUpdate = parseInseeDate(data.lastUpdate);
  const toCreate: Array<{
    indexType: ReleasableIndexType;
    year: number;
    quarter: number;
    value: number;
    publishedAt: Date;
    releasedAt: Date | null;
  }> = [];

  const record = (anomaly: Omit<InseeAnomaly, "indexType">) => {
    const full: InseeAnomaly = { indexType, ...anomaly };
    result.anomalies.push(full);
    console.error(`[insee-sync] anomalie ${indexType} T${anomaly.quarter} ${anomaly.year} : ${anomaly.message}`);
  };

  for (const obs of parsed) {
    const key = periodKey(obs.year, obs.quarter);
    const existing = stored.get(key);

    if (existing) {
      if (Math.abs(existing.value - obs.value) < VALUE_EPSILON) {
        result.unchanged++;
        continue;
      }
      const message = `valeur modifiée a posteriori par l'INSEE (${existing.value} → ${obs.value})`;
      if (!accepts(obs)) {
        record({ year: obs.year, quarter: obs.quarter, kind: "REVISED_VALUE", storedValue: existing.value, receivedValue: obs.value, message: `${message}, non appliquée` });
        continue;
      }
      // releasedAt n'est jamais modifiée : seule la valeur et valueChangedAt changent.
      await prisma.inseeIndex.update({
        where: { id: existing.id },
        data: { value: obs.value, valueChangedAt: now },
      });
      console.error(`[insee-sync] ${indexType} T${obs.quarter} ${obs.year} : ${message}, appliquée (acceptation explicite)`);
      retained.set(key, obs.value);
      result.updated++;
      continue;
    }

    const prev = previousQuarter(obs.year, obs.quarter);
    const prevValue = retained.get(periodKey(prev.year, prev.quarter));
    if (prevValue !== undefined && !isPlausibleQuarterlyVariation(prevValue, obs.value) && !accepts(obs)) {
      const pct = (quarterlyVariation(prevValue, obs.value) * 100).toFixed(1);
      record({
        year: obs.year,
        quarter: obs.quarter,
        kind: "QUARTERLY_JUMP",
        storedValue: null,
        receivedValue: obs.value,
        message: `variation trimestrielle de ${pct} % (T${prev.quarter} ${prev.year} = ${prevValue}, reçu ${obs.value}), valeur non enregistrée`,
      });
      continue;
    }

    toCreate.push({
      indexType,
      year: obs.year,
      quarter: obs.quarter,
      value: obs.value,
      publishedAt: now,
      releasedAt: computeReleasedAt({
        indexType,
        year: obs.year,
        quarter: obs.quarter,
        isLatest: obs === latest,
        lastUpdate,
        dateJo: obs.dateJo,
        now,
      }),
    });
    retained.set(key, obs.value);
  }

  if (toCreate.length > 0) {
    // skipDuplicates : une synchro concurrente ne doit jamais écraser releasedAt.
    const { count } = await prisma.inseeIndex.createMany({ data: toCreate, skipDuplicates: true });
    result.created = count;
  }

  return result;
}

/** Synchronise les séries INSEE demandées. Les erreurs d'une série n'interrompent pas les autres. */
export async function syncInseeIndexSeries(options: InseeSyncOptions = {}): Promise<InseeSyncResult> {
  const requested = options.indexTypes ?? [];
  const types = requested.length > 0 ? INSEE_INDEX_TYPES.filter((t) => requested.includes(t)) : INSEE_INDEX_TYPES;

  const sync: InseeSyncResult = { results: {}, totalWritten: 0, anomalyCount: 0, errors: [] };

  for (const indexType of types) {
    try {
      const data = await fetchInseeSeries(INSEE_SERIES[indexType], { full: options.full });
      const res = await applyInseeSeries(indexType, data, {
        acceptAnomalies: options.acceptAnomalies,
        acceptPeriods: options.acceptPeriods,
        now: options.now,
      });
      sync.results[indexType] = res;
      sync.totalWritten += res.created + res.updated;
      sync.anomalyCount += res.anomalies.length;
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Erreur inconnue";
      console.error(`[insee-sync] ${indexType}:`, msg);
      sync.results[indexType] = { fetched: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, anomalies: [], error: msg };
      sync.errors.push(`${indexType} : ${msg}`);
    }
  }

  return sync;
}
