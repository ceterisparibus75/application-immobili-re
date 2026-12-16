/**
 * Lien « Préparer un bail » d'une candidature (A370) : transmet le lot visé et
 * le locataire créé (s'il est toujours accessible) au bail complet, qui les
 * présélectionne après vérification. Sans l'un ou l'autre, le paramètre est omis.
 */
export function candidateLeaseHref(refs: { lotId: string | null; tenantId: string | null }): string {
  const params = new URLSearchParams();
  if (refs.lotId) params.set("lotId", refs.lotId);
  if (refs.tenantId) params.set("tenantId", refs.tenantId);
  const query = params.toString();
  return `/baux/nouveau/complet${query ? `?${query}` : ""}`;
}
