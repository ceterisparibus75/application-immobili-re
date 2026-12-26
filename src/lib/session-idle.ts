export const IDLE_TIMEOUT_MS = 10 * 60_000;

// Seule une interaction explicite renouvelle la session. Les lectures en arrière-plan
// et la réémission automatique du JWT ne déplacent pas cette échéance.
export function checkActivity(token: { lastActivity?: unknown; iat?: number }, login: boolean, update: boolean, now = Date.now()) {
  const last = typeof token.lastActivity === "number" ? token.lastActivity : (token.iat ?? 0) * 1000;
  if (!login && (!Number.isFinite(last) || last > now || now - last >= IDLE_TIMEOUT_MS)) return false;
  token.lastActivity = login || update ? now : last;
  return true;
}
