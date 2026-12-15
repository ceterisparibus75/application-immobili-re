/**
 * Onglets de la page « Modifier le bail » (/baux/[id]/modifier) et
 * rattachement de chaque champ (attribut `id`) à son onglet, pour signaler
 * une erreur de validation sur l'onglet qui la contient (pastille) et ouvrir
 * cet onglet à l'envoi. Décision du propriétaire du 15/12/2026.
 */

export const LEASE_EDIT_TABS = [
  { id: "general", label: "Général" },
  { id: "duree", label: "Durée et dates" },
  { id: "loyer", label: "Loyer" },
  { id: "indexation", label: "Indexation" },
  { id: "clauses", label: "Clauses" },
  { id: "gestion", label: "Gestion tiers" },
] as const;

export type LeaseEditTabId = (typeof LEASE_EDIT_TABS)[number]["id"];

export const LEASE_EDIT_FIELD_TAB: Record<string, LeaseEditTabId> = {
  leaseType: "general",
  status: "general",
  destination: "general",

  startDate: "duree",
  endDate: "duree",
  durationMonths: "duree",
  entryDate: "duree",
  exitDate: "duree",

  baseRentHT: "loyer",
  currentRentHT: "loyer",
  depositAmount: "loyer",
  rentFreeMonths: "loyer",
  entryFee: "loyer",
  paymentFrequency: "loyer",
  billingTerm: "loyer",
  billingAnchorDay: "loyer",
  billingAnchorMonth: "loyer",
  vatApplicable: "loyer",
  vatRate: "loyer",

  indexType: "indexation",
  fixedAnnualIndexationRate: "indexation",
  baseIndexValue: "indexation",
  baseIndexQuarter: "indexation",
  indexationRegime: "indexation",
  comparisonIndexMode: "indexation",
  tenantIsSme: "indexation",
  indexationFloorPct: "indexation",
  indexationCapPct: "indexation",
  revisionFrequency: "indexation",
  revisionDateBasis: "indexation",
  revisionCustomDay: "indexation",
  revisionCustomMonth: "indexation",

  tenantWorksClauses: "clauses",

  isThirdPartyManaged: "gestion",
  managingContactId: "gestion",
  managementFeeValue: "gestion",
  managementFeeBasis: "gestion",
  managementFeeVatRate: "gestion",
};

export function tabForField(field: string): LeaseEditTabId | null {
  return LEASE_EDIT_FIELD_TAB[field] ?? null;
}

/** Onglets contenant au moins un champ en erreur (ordre des onglets). */
export function tabsWithErrors(fields: Iterable<string>): LeaseEditTabId[] {
  const set = new Set<LeaseEditTabId>();
  for (const field of fields) {
    const tab = tabForField(field);
    if (tab) set.add(tab);
  }
  return LEASE_EDIT_TABS.map((t) => t.id).filter((id) => set.has(id));
}

/** Onglet à ouvrir à l'envoi : le premier onglet en erreur (ordre des onglets), sinon l'onglet courant. */
export function tabToOpen(fields: Iterable<string>, current: LeaseEditTabId): LeaseEditTabId {
  return tabsWithErrors(fields)[0] ?? current;
}

/** Trie des erreurs { id } dans l'ordre des onglets (ordre de saisie conservé dans un onglet). */
export function sortErrorsByTab<E extends { id: string }>(errors: E[]): E[] {
  const order = new Map<string, number>(LEASE_EDIT_TABS.map((t, i) => [t.id, i]));
  const rank = (e: E) => order.get(tabForField(e.id) ?? "") ?? LEASE_EDIT_TABS.length;
  return errors
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
    .map(({ e }) => e);
}
