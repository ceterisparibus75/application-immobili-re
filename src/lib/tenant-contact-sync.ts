/**
 * Fiche d'annuaire liée à un locataire (audit A590, 17/12/2026).
 *
 * Le locataire est la source des champs ci-dessous : `createTenant`,
 * `updateTenant` et « Synchroniser les locataires » (`syncTenantsToContacts`) les
 * recopient sur la fiche liée (`Contact.tenantId`). Ils ne se modifient donc
 * que sur la fiche du locataire ; `updateContact` refuse de les changer sur la
 * fiche liée, et la synchronisation annonce puis fait confirmer tout
 * remplacement d'une valeur différente (divergences antérieures au correctif).
 * Le type de contact (« Locataire ») en fait partie (revue R17, M4). Le champ
 * « Société » de la fiche reçoit, pour une personne morale, le nom du
 * représentant légal (la raison sociale est le nom de la fiche) ; il est vide
 * pour une personne physique. Mêmes valeurs à la conversion d'une candidature
 * (`candidate.ts`) et à la modification des coordonnées depuis le portail.
 */

export const TENANT_SYNCED_CONTACT_FIELDS = ["contactType", "name", "company", "email", "phone", "mobile"] as const;
export type TenantSyncedContactField = (typeof TENANT_SYNCED_CONTACT_FIELDS)[number];

export const TENANT_SYNCED_CONTACT_LABELS: Record<TenantSyncedContactField, string> = {
  contactType: "type de contact",
  name: "nom",
  company: "société (représentant légal)",
  email: "courriel",
  phone: "téléphone",
  mobile: "mobile",
};

export type TenantContactSource = {
  entityType: string;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  legalRepName?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
};

export type TenantSyncedContactData = Record<Exclude<TenantSyncedContactField, "contactType">, string | null> & {
  contactType: "LOCATAIRE";
  name: string;
};

/** Valeurs de la fiche d'annuaire tirées du locataire. */
export function contactDataFromTenant(tenant: TenantContactSource): TenantSyncedContactData {
  const isCompany = tenant.entityType === "PERSONNE_MORALE";
  return {
    contactType: "LOCATAIRE",
    name: isCompany
      ? (tenant.companyName ?? "—")
      : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—",
    company: isCompany ? (tenant.legalRepName ?? null) : null,
    email: tenant.email ?? null,
    phone: tenant.phone ?? null,
    mobile: tenant.mobile ?? null,
  };
}

const CONTACT_TYPE_LABELS: Record<string, string> = {
  LOCATAIRE: "Locataire",
  PRESTATAIRE: "Prestataire",
  NOTAIRE: "Notaire",
  EXPERT: "Expert",
  SYNDIC: "Syndic",
  AGENCE: "Agence",
  AUTRE: "Autre",
};

/** Valeur comparable : vide, espaces seuls et null sont équivalents. */
function comparable(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

export type ContactFieldChange = {
  field: TenantSyncedContactField;
  label: string;
  current: string | null;
  next: string | null;
};

/**
 * Champs repris du locataire que `next` changerait sur la fiche `current`.
 * Seuls les champs présents dans `next` sont comparés (absent = inchangé).
 */
export function tenantSyncedFieldChanges(
  current: Partial<Record<TenantSyncedContactField, string | null>>,
  next: Partial<Record<TenantSyncedContactField, string | null | undefined>>,
): ContactFieldChange[] {
  const changes: ContactFieldChange[] = [];
  for (const field of TENANT_SYNCED_CONTACT_FIELDS) {
    if (!(field in next) || next[field] === undefined) continue;
    const before = comparable(current[field]);
    const after = comparable(next[field]);
    if (before !== after) {
      const shown = (value: string | null) =>
        field === "contactType" && value !== null ? (CONTACT_TYPE_LABELS[value] ?? value) : value;
      changes.push({ field, label: TENANT_SYNCED_CONTACT_LABELS[field], current: shown(before), next: shown(after) });
    }
  }
  return changes;
}

const LABELS_WITH_ARTICLE: Record<TenantSyncedContactField, string> = {
  contactType: "le type de contact",
  name: "le nom",
  company: "le champ « Société » (représentant légal d'une personne morale)",
  email: "le courriel",
  phone: "le téléphone",
  mobile: "le mobile",
};

/** Liste lisible des champs : « le courriel et le téléphone ». */
export function joinFieldLabels(fields: TenantSyncedContactField[]): string {
  const items = fields.map((f) => LABELS_WITH_ARTICLE[f]);
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}`;
}
