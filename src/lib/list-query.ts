/**
 * Mécanisme commun des listes paginées côté serveur (factures, baux,
 * locataires, immeubles, lots).
 *
 * Paramètres d'URL communs :
 *   q      recherche libre (plusieurs mots : chaque mot doit correspondre)
 *   page   numéro de page (1 par défaut, borné au nombre de pages)
 *   taille nombre de lignes par page (10, 25, 50 ou 100)
 *   tri    clé de tri propre à la liste (liste blanche)
 *   ordre  asc | desc
 * + les filtres propres à chaque liste (statut, type, immeuble, du, au…).
 *
 * Toute valeur invalide est ignorée (valeur par défaut) : une adresse
 * bricolée ne provoque jamais d'erreur ni de tri sur une colonne arbitraire.
 * Le filtre société n'est PAS ici : chaque constructeur de `where` le pose
 * en tête et range les critères de l'utilisateur sous `AND`, ce qui les
 * empêche de l'écraser.
 */
import { z } from "zod";

export type RawSearchParams = Record<string, string | string[] | undefined>;
export type SortOrder = "asc" | "desc";

export const LIST_PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_LIST_PAGE_SIZE = 25;
export const MAX_SEARCH_LENGTH = 100;
export const MAX_SEARCH_TOKENS = 6;

/** Paramètres communs (hors filtres) : à exclure pour savoir si un filtre est actif. */
export const COMMON_LIST_KEYS = ["q", "page", "taille", "tri", "ordre"] as const;

export interface ListQuery<S extends string, F> {
  q: string;
  page: number;
  pageSize: number;
  sort: S;
  order: SortOrder;
  filters: F;
}

export interface ListQueryConfig<S extends string, Shape extends z.ZodRawShape> {
  sorts: readonly [S, ...S[]];
  defaultSort: S;
  defaultOrder?: SortOrder;
  /** Ordre par défaut propre à une clé de tri (ex. montant → desc). */
  sortDefaultOrders?: Partial<Record<S, SortOrder>>;
  defaultPageSize?: number;
  /** Un schéma zod par filtre ; une valeur qui ne passe pas est ignorée. */
  filters: Shape;
  /** Anciens noms de paramètres acceptés (liens enregistrés) : { q: ["search"] }. */
  aliases?: Partial<Record<string, string[]>>;
}

/** Première valeur non vide parmi plusieurs noms de paramètre. */
export function firstParam(raw: RawSearchParams, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = raw[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string" && first.trim() !== "") return first.trim();
  }
  return undefined;
}

function parsePositiveInt(value: string | undefined): number | null {
  if (!value || !/^\d{1,6}$/.test(value)) return null;
  const n = Number.parseInt(value, 10);
  return n >= 1 ? n : null;
}

export function parseListQuery<S extends string, Shape extends z.ZodRawShape>(
  raw: RawSearchParams,
  config: ListQueryConfig<S, Shape>,
): ListQuery<S, Partial<z.infer<z.ZodObject<Shape>>>> {
  const alias = (key: string) => [key, ...(config.aliases?.[key] ?? [])];

  const q = (firstParam(raw, ...alias("q")) ?? "").slice(0, MAX_SEARCH_LENGTH);
  const page = parsePositiveInt(firstParam(raw, ...alias("page"))) ?? 1;
  const rawSize = parsePositiveInt(firstParam(raw, ...alias("taille")));
  const fallbackSize = config.defaultPageSize ?? DEFAULT_LIST_PAGE_SIZE;
  const pageSize =
    rawSize && (LIST_PAGE_SIZES as readonly number[]).includes(rawSize) ? rawSize : fallbackSize;

  const rawSort = firstParam(raw, ...alias("tri"));
  const sort = (config.sorts as readonly string[]).includes(rawSort ?? "")
    ? (rawSort as S)
    : config.defaultSort;
  const rawOrder = firstParam(raw, ...alias("ordre"));
  const order: SortOrder =
    rawOrder === "asc" || rawOrder === "desc"
      ? rawOrder
      : (config.sortDefaultOrders?.[sort] ?? config.defaultOrder ?? "asc");

  const filters: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(config.filters)) {
    const value = firstParam(raw, ...alias(key));
    if (value === undefined) continue;
    const parsed = (schema as z.ZodTypeAny).safeParse(value);
    if (parsed.success && parsed.data !== undefined && parsed.data !== null) {
      filters[key] = parsed.data;
    }
  }

  return {
    q,
    page,
    pageSize,
    sort,
    order,
    filters: filters as Partial<z.infer<z.ZodObject<Shape>>>,
  };
}

/* ── Schémas de filtres réutilisables ───────────────────────────────── */

/** Identifiant (cuid/uuid) : lettres, chiffres, tirets — rien d'autre. */
export const idFilter = z.string().max(64).regex(/^[A-Za-z0-9_-]+$/);

/** Date du jour au format AAAA-MM-JJ (champ <input type="date">). */
export const isoDateFilter = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()));

/** Valeur d'une liste fermée (énumération Prisma, options d'un filtre). */
export function enumFilter<T extends string>(values: readonly T[]) {
  return z.enum(values as unknown as [T, ...T[]]);
}

/** Clés d'un dictionnaire de libellés, typées (source des valeurs d'un filtre). */
export function labelKeys<T extends string>(labels: Record<T, string>): T[] {
  return Object.keys(labels) as T[];
}

/** Début du jour (UTC) pour une borne « du ». */
export function startOfDayUtc(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

/** Fin du jour (UTC) pour une borne « au ». */
export function endOfDayUtc(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999Z`);
}

/** Filtre de plage de dates Prisma, ou undefined si aucune borne. */
export function dateRange(from?: string, to?: string): { gte?: Date; lte?: Date } | undefined {
  if (!from && !to) return undefined;
  return {
    ...(from ? { gte: startOfDayUtc(from) } : {}),
    ...(to ? { lte: endOfDayUtc(to) } : {}),
  };
}

/* ── Recherche ───────────────────────────────────────────────────────── */

/** Découpe la recherche en mots (6 au plus) ; chaque mot devra correspondre. */
export function searchTokens(q: string): string[] {
  return q
    .slice(0, MAX_SEARCH_LENGTH)
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, MAX_SEARCH_TOKENS);
}

/**
 * Une clause `{ OR: [...] }` par mot : « dupont 2024 » trouve les lignes où
 * « dupont » ET « 2024 » apparaissent, chacun dans l'un des champs.
 */
export function tokenSearchClauses<W>(q: string, clausesForToken: (token: string) => W[]): { OR: W[] }[] {
  return searchTokens(q).map((token) => ({ OR: clausesForToken(token) }));
}

/** Montant saisi (« 1250 », « 1250,50 », « 1 250.5 € ») → nombre, sinon null. */
export function parseAmountToken(token: string): number | null {
  const cleaned = token.replace(/[\s €]/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** Plage Prisma d'égalité à un centime près (montants stockés en Float). */
export function amountEquals(amount: number): { gte: number; lte: number } {
  return { gte: amount - 0.005, lte: amount + 0.005 };
}

/* ── Pagination ──────────────────────────────────────────────────────── */

export function totalPages(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}

/** Page bornée à [1, dernière page]. */
export function clampPage(page: number, total: number, pageSize: number): number {
  const safe = Number.isFinite(page) ? Math.floor(page) : 1;
  return Math.min(Math.max(1, safe), totalPages(total, pageSize));
}

export function pageWindow(page: number, pageSize: number): { skip: number; take: number } {
  return { skip: (Math.max(1, page) - 1) * pageSize, take: pageSize };
}

export interface ListPage<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * Compte et page lancés en parallèle ; si la page demandée dépasse la
 * dernière (lien ancien, filtre resserré), la dernière page est rechargée.
 */
export async function fetchListPage<T>(opts: {
  page: number;
  pageSize: number;
  count: () => Promise<number>;
  find: (window: { skip: number; take: number }) => Promise<T[]>;
}): Promise<ListPage<T>> {
  const [total, firstTry] = await Promise.all([
    opts.count(),
    opts.find(pageWindow(opts.page, opts.pageSize)),
  ]);
  const page = clampPage(opts.page, total, opts.pageSize);
  const data = page === opts.page ? firstTry : await opts.find(pageWindow(page, opts.pageSize));
  return { data, total, page, pageSize: opts.pageSize, totalPages: totalPages(total, opts.pageSize) };
}

/**
 * Numéros de page à afficher, avec « null » pour une ellipse :
 * 1 … 4 5 [6] 7 8 … 20.
 */
export function pageNumbers(page: number, pages: number, siblings = 1): (number | null)[] {
  if (pages <= 1) return [1];
  const result: (number | null)[] = [];
  const start = Math.max(2, page - siblings);
  const end = Math.min(pages - 1, page + siblings);
  result.push(1);
  if (start > 2) result.push(null);
  for (let p = start; p <= end; p++) result.push(p);
  if (end < pages - 1) result.push(null);
  result.push(pages);
  return result;
}

/* ── Adresses ────────────────────────────────────────────────────────── */

/** Paramètres d'URL à plat (première valeur) pour les composants. */
export function flattenSearchParams(raw: RawSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string" && first !== "") out[key] = first;
  }
  return out;
}

/**
 * Adresse de la liste après modification de certains paramètres : les
 * autres sont conservés ; `null` ou "" retire le paramètre ; page=1 n'est
 * jamais écrit (adresse canonique).
 */
export function buildListHref(
  pathname: string,
  current: Record<string, string>,
  updates: Record<string, string | null | undefined>,
): string {
  const params = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined || value === "") params.delete(key);
    else params.set(key, value);
  }
  if (params.get("page") === "1") params.delete("page");
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** Vrai si un filtre ou une recherche est actif (hors pagination / tri / clés de vue). */
export function hasActiveListFilters(
  current: Record<string, string>,
  ignoredKeys: readonly string[] = [],
): boolean {
  const ignored = new Set<string>(["page", "taille", "tri", "ordre", ...ignoredKeys]);
  return Object.entries(current).some(([key, value]) => !ignored.has(key) && value !== "");
}

/* ── Raccourcis de période ───────────────────────────────────────────── */

function isoDay(year: number, monthIndex: number, day: number): string {
  // Date.UTC normalise les débordements (mois 12 → janvier suivant, jour 0 → veille).
  return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
}

/** Bornes AAAA-MM-JJ des raccourcis de période usuels, par rapport à `now`. */
export function periodPresets(now: Date = new Date()): { label: string; from: string; to: string }[] {
  const y = now.getFullYear();
  const m = now.getMonth();
  const quarterStart = Math.floor(m / 3) * 3;
  return [
    { label: "Ce mois-ci", from: isoDay(y, m, 1), to: isoDay(y, m + 1, 0) },
    { label: "Mois dernier", from: isoDay(y, m - 1, 1), to: isoDay(y, m, 0) },
    { label: "Ce trimestre", from: isoDay(y, quarterStart, 1), to: isoDay(y, quarterStart + 3, 0) },
    { label: "Cette année", from: isoDay(y, 0, 1), to: isoDay(y, 11, 31) },
    { label: "Année dernière", from: isoDay(y - 1, 0, 1), to: isoDay(y - 1, 11, 31) },
    { label: `Année ${y - 2}`, from: isoDay(y - 2, 0, 1), to: isoDay(y - 2, 11, 31) },
  ];
}
