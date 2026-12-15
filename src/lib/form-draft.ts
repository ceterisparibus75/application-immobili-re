/**
 * Brouillons de formulaire conservés sur l'appareil (localStorage).
 *
 * Logique pure, sans React, testée dans form-draft.test.ts ; le hook
 * `useFormDraft` (src/hooks/use-auto-save.ts) s'appuie dessus.
 *
 * Règles (décision du propriétaire, 15/12/2026) :
 * - une clé par utilisateur, par société et par formulaire ;
 * - un brouillon expire au bout de 30 jours (purgé à la lecture) ;
 * - aucune donnée sensible (IBAN, BIC, mot de passe, carte…) n'est stockée :
 *   les clés correspondantes sont retirées avant l'écriture ;
 * - le brouillon est supprimé à l'enregistrement réussi du formulaire.
 */

export const DRAFT_PREFIX = "mygestia-draft:v1:";
/** Anciennes clés de l'ébauche jamais branchée (`mygestia-draft-<clé>`) : purgées. */
const LEGACY_DRAFT_PREFIX = "mygestia-draft-";
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Mots qui, présents dans un nom de champ (découpé en camelCase, `_` ou `-`),
 * excluent ce champ du brouillon. Le découpage évite les faux positifs
 * (« attribution » ne contient pas le mot « rib », « isPublic » pas « bic »).
 */
const SENSITIVE_WORDS = new Set([
  "iban", "bic", "swift", "rib", "password", "motdepasse", "mdp", "secret", "token",
  "card", "carte", "cvv", "cvc", "pin",
]);

export function isSensitiveKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
  return words.some((w) => SENSITIVE_WORDS.has(w));
}

export interface StoredDraft<T> {
  v: 1;
  savedAt: string;
  data: T;
}

export interface DraftKeyParts {
  userId: string;
  societyId: string;
  formId: string;
}

export function buildDraftKey({ userId, societyId, formId }: DraftKeyParts): string {
  return `${DRAFT_PREFIX}${userId}:${societyId}:${formId}`;
}

/** Copie profonde sans les clés sensibles (objets et tableaux imbriqués compris). */
export function stripSensitive<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => stripSensitive(item)) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(key)) continue;
      out[key] = stripSensitive(item);
    }
    return out as T;
  }
  return value;
}

export function serializeDraft<T>(data: T, now: Date = new Date()): string {
  const payload: StoredDraft<T> = { v: 1, savedAt: now.toISOString(), data: stripSensitive(data) };
  return JSON.stringify(payload);
}

/** Brouillon lisible et non expiré, sinon null. */
export function parseDraft<T>(
  raw: string | null,
  now: Date = new Date(),
  maxAgeMs: number = DRAFT_MAX_AGE_MS,
): StoredDraft<T> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDraft<T>>;
    if (parsed?.v !== 1 || typeof parsed.savedAt !== "string" || parsed.data === undefined) return null;
    const savedAt = Date.parse(parsed.savedAt);
    if (Number.isNaN(savedAt)) return null;
    if (now.getTime() - savedAt > maxAgeMs) return null;
    return parsed as StoredDraft<T>;
  } catch {
    return null;
  }
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function draftKeys(storage: DraftStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(DRAFT_PREFIX) || key?.startsWith(LEGACY_DRAFT_PREFIX)) keys.push(key);
  }
  return keys;
}

/** Supprime les brouillons expirés, illisibles ou à l'ancien format. Renvoie le nombre supprimé. */
export function purgeExpiredDrafts(
  storage: DraftStorage,
  now: Date = new Date(),
  maxAgeMs: number = DRAFT_MAX_AGE_MS,
): number {
  let removed = 0;
  for (const key of draftKeys(storage)) {
    const legacy = !key.startsWith(DRAFT_PREFIX);
    if (legacy || !parseDraft(storage.getItem(key), now, maxAgeMs)) {
      storage.removeItem(key);
      removed++;
    }
  }
  return removed;
}

/** Supprime tous les brouillons de l'appareil (déconnexion volontaire). */
export function clearAllDrafts(storage: DraftStorage): void {
  for (const key of draftKeys(storage)) storage.removeItem(key);
}

/** Lit le brouillon d'une clé ; un brouillon expiré ou illisible est supprimé. */
export function readDraft<T>(storage: DraftStorage, key: string, now: Date = new Date()): StoredDraft<T> | null {
  const raw = storage.getItem(key);
  const draft = parseDraft<T>(raw, now);
  if (raw && !draft) storage.removeItem(key);
  return draft;
}

export function writeDraft<T>(storage: DraftStorage, key: string, data: T, now: Date = new Date()): boolean {
  try {
    storage.setItem(key, serializeDraft(data, now));
    return true;
  } catch {
    // Quota dépassé ou stockage désactivé (navigation privée) : on n'interrompt pas la saisie.
    return false;
  }
}
