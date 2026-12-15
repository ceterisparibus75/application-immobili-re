/**
 * Écran unique « Révisions » (/baux/revisions), décision du propriétaire du
 * 15/12/2026 : fusion de « Indices et révisions » (/indices) et de
 * « Révisions » (/baux/revisions). Trois onglets dans l'adresse (`?onglet=`).
 */

export const REVISIONS_PATH = "/baux/revisions";

export const REVISIONS_TABS = [
  { id: "suivi", label: "Suivi des révisions" },
  { id: "historique", label: "Historique" },
  { id: "indices", label: "Indices INSEE" },
] as const;

export type RevisionsTabId = (typeof REVISIONS_TABS)[number]["id"];

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Onglet affiché : `onglet` s'il est valide ; sinon un filtre de statut
 * (`statut`, adresse historique de /baux/revisions) ouvre l'historique ;
 * par défaut le suivi (filtres `filtre=` compris).
 */
export function resolveRevisionsTab(params: SearchParams): RevisionsTabId {
  const tab = first(params.onglet);
  if (REVISIONS_TABS.some((t) => t.id === tab)) return tab as RevisionsTabId;
  if (first(params.statut)) return "historique";
  return "suivi";
}

/** Adresse d'un onglet ; `params` complète la requête (ex. `{ statut: "VALIDEE" }`). */
export function revisionsHref(tab: RevisionsTabId, params: Record<string, string> = {}): string {
  const query = new URLSearchParams(tab === "suivi" ? params : { onglet: tab, ...params }).toString();
  return query ? `${REVISIONS_PATH}?${query}` : REVISIONS_PATH;
}

/**
 * Redirections permanentes de l'ancienne adresse /indices (next.config.ts).
 * Next.js transmet la requête d'origine à la destination : `filtre=` (filtre
 * du suivi, lien du courriel quotidien) mène au suivi, sinon l'onglet Indices.
 */
export const LEGACY_REVISIONS_REDIRECTS = [
  {
    source: "/indices",
    has: [{ type: "query" as const, key: "filtre" }],
    destination: REVISIONS_PATH,
    permanent: true,
  },
  {
    source: "/indices",
    destination: `${REVISIONS_PATH}?onglet=indices`,
    permanent: true,
  },
];
