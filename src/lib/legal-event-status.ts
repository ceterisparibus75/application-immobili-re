// Règle unique de transition du statut d'un événement juridique (audit Codex du 16/12/2026, A167).
// Pas de "use server" : utilisée par legal-event.ts, lease-exit.ts, lease-exit-finalize.ts
// et lease-mutations.ts.

export type LegalEventStatusValue = "OUVERT" | "EN_COURS" | "RESOLU" | "CLASSE";

/** Statuts qui terminent l'événement : il porte alors une date de résolution. */
export const CLOSED_LEGAL_EVENT_STATUSES = ["RESOLU", "CLASSE"] as const;

export function isClosedLegalEventStatus(status: string): boolean {
  return (CLOSED_LEGAL_EVENT_STATUSES as readonly string[]).includes(status);
}

/**
 * Champs de résolution à écrire pour le statut retenu :
 * - résolu ou classé → `resolvedAt` conservé s'il existait déjà sur un événement terminé, sinon
 *   la date fournie (`at`, ex. date de restitution du dépôt) ou maintenant ; commentaire de
 *   résolution = celui fourni, sinon l'existant ;
 * - ouvert ou en cours (création ou réouverture) → `resolvedAt` et commentaire de résolution effacés.
 */
export function legalEventResolutionFields(
  status: string,
  options: {
    previous?: { status: string; resolvedAt: Date | null; resolvedNote: string | null } | null;
    at?: Date;
    note?: string | null;
    now?: Date;
  } = {},
): { resolvedAt: Date | null; resolvedNote: string | null } {
  if (!isClosedLegalEventStatus(status)) return { resolvedAt: null, resolvedNote: null };
  const { previous } = options;
  const keepDate = previous && isClosedLegalEventStatus(previous.status) && previous.resolvedAt;
  const resolvedAt = keepDate ? previous.resolvedAt : options.at ?? options.now ?? new Date();
  const resolvedNote = options.note !== undefined
    ? options.note?.trim() || null
    : previous?.resolvedNote ?? null;
  return { resolvedAt, resolvedNote };
}
