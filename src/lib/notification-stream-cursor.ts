/**
 * Curseur du flux temps réel des notifications (`/api/notifications/stream`) : dernière
 * notification déjà connue du client, définie par le couple (date de création, identifiant)
 * — le même couple que l'ordre de `/api/notifications` et que la fusion côté client.
 *
 * Audit A500 : sans curseur initial, le premier relevé renvoyait les 10 notifications non lues
 * les plus ANCIENNES (tri croissant sans borne), que la cloche plaçait en tête en écartant les
 * plus récentes. Le curseur part désormais de la dernière notification existante, ou de celui
 * renvoyé par le navigateur à la reconnexion (`Last-Event-ID`, voir `encodeStreamCursor`).
 */

export interface StreamCursor {
  createdAt: Date;
  id: string;
}

/** Identifiants acceptés dans le curseur (cuid) : rien qui puisse casser une ligne SSE. */
const CURSOR_ID = /^[A-Za-z0-9_-]{0,64}$/;

/** Valeur transmise dans le champ SSE `id:` et renvoyée par le navigateur (`Last-Event-ID`). */
export function encodeStreamCursor(cursor: StreamCursor): string {
  return `${cursor.createdAt.toISOString()}|${cursor.id}`;
}

/** Lit un `Last-Event-ID` ; `null` s'il est absent ou mal formé. */
export function decodeStreamCursor(value: string | null | undefined): StreamCursor | null {
  if (!value || value.length > 120) return null;
  const sep = value.indexOf("|");
  if (sep <= 0) return null;
  const createdAt = new Date(value.slice(0, sep));
  const id = value.slice(sep + 1);
  if (Number.isNaN(createdAt.getTime()) || !CURSOR_ID.test(id)) return null;
  return { createdAt, id };
}

/** Condition Prisma « strictement après le curseur » selon le couple (date, identifiant). */
export function afterStreamCursor(cursor: StreamCursor) {
  return {
    OR: [
      { createdAt: { gt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { gt: cursor.id } },
    ],
  };
}
