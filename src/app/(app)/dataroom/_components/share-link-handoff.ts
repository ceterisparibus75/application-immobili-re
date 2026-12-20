/**
 * Transmission unique du lien de partage d'une dataroom entre la création (liste) et
 * la fiche : le jeton n'est plus stocké en clair (revue de sécurité du 20/12/2026),
 * il n'est connu qu'au moment où il est généré. Il transite par le stockage de
 * session du navigateur, lu une seule fois puis effacé.
 */
const KEY_PREFIX = "mygestia-dataroom-new-link:";

export function rememberNewShareToken(dataroomId: string, token: string): void {
  try {
    sessionStorage.setItem(KEY_PREFIX + dataroomId, token);
  } catch {
    // Stockage indisponible : le lien se régénère depuis la fiche.
  }
}

export function takeNewShareToken(dataroomId: string): string | null {
  try {
    const token = sessionStorage.getItem(KEY_PREFIX + dataroomId);
    sessionStorage.removeItem(KEY_PREFIX + dataroomId);
    return token;
  } catch {
    return null;
  }
}
