// Passage entre deux écrans sans persister le jeton dans le navigateur.
let pending: { id: string; token: string; until: number } | null = null;

export function rememberNewShareToken(id: string, token: string): void {
  if (typeof window !== "undefined") pending = { id, token, until: Date.now() + 60_000 };
}

export function takeNewShareToken(id: string): string | null {
  const saved = pending;
  pending = null;
  return saved && saved.id === id && Date.now() < saved.until ? saved.token : null;
}
