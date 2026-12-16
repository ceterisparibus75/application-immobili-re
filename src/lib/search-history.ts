/**
 * Historique de la recherche globale dans le navigateur (audit Codex du
 * 16/12/2026, A205).
 *
 * Une clé PAR UTILISATEUR ET PAR SOCIÉTÉ : `mygestia-search-history:<userId>:<societyId>`.
 * L'ancienne clé unique `mygestia-search-history` (intitulés, identifiants et
 * liens partagés entre utilisateurs et sociétés d'un même navigateur) est
 * supprimée au chargement, et tout l'historique est purgé à la déconnexion.
 * Sans utilisateur ou sans société connus, rien n'est lu ni écrit.
 */

export const LEGACY_SEARCH_HISTORY_KEY = "mygestia-search-history";
const PREFIX = `${LEGACY_SEARCH_HISTORY_KEY}:`;
export const MAX_SEARCH_HISTORY = 8;

export interface SearchHistoryEntry {
  id: string;
  type: string;
  title: string;
  href: string;
  timestamp: number;
}

type HistoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export function searchHistoryKey(userId: string | null | undefined, societyId: string | null | undefined): string | null {
  if (!userId || !societyId) return null;
  return `${PREFIX}${userId}:${societyId}`;
}

/** Supprime l'ancienne clé globale (partagée entre utilisateurs et sociétés). */
export function removeLegacySearchHistory(storage: HistoryStorage): void {
  try {
    storage.removeItem(LEGACY_SEARCH_HISTORY_KEY);
  } catch {
    /* stockage indisponible */
  }
}

export function readSearchHistory(storage: HistoryStorage, key: string | null): SearchHistoryEntry[] {
  if (!key) return [];
  try {
    const raw = storage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as SearchHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function addSearchHistory(
  storage: HistoryStorage,
  key: string | null,
  entry: Omit<SearchHistoryEntry, "timestamp">,
  now: number = Date.now(),
): void {
  if (!key) return;
  const history = readSearchHistory(storage, key).filter((h) => h.id !== entry.id);
  history.unshift({ ...entry, timestamp: now });
  try {
    storage.setItem(key, JSON.stringify(history.slice(0, MAX_SEARCH_HISTORY)));
  } catch {
    /* quota dépassé : historique non enregistré */
  }
}

export function clearSearchHistory(storage: HistoryStorage, key: string | null): void {
  if (!key) return;
  try {
    storage.removeItem(key);
  } catch {
    /* stockage indisponible */
  }
}

/** Purge à la déconnexion : toutes les clés d'historique, ancienne clé comprise. */
export function clearAllSearchHistory(storage: HistoryStorage): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && (key === LEGACY_SEARCH_HISTORY_KEY || key.startsWith(PREFIX))) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    /* stockage indisponible */
  }
}
