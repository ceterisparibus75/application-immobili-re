/**
 * Fiche d'annuaire liée à un locataire (audit A590, 17/12/2026).
 *
 * Le locataire est la source des champs ci-dessous : `createTenant`,
 * `updateTenant` et « Sync locataires » (`syncTenantsToContacts`) les
 * recopient sur la fiche liée (`Contact.tenantId`). Ils ne se modifient donc
 * que sur la fiche du locataire ; `updateContact` refuse de les changer sur la
 * fiche liée, et la synchronisation annonce puis fait confirmer tout
 * remplacement d'une valeur différente (divergences antérieures au correctif).
 */

export const TENANT_SYNCED_CONTACT_FIELDS = ["name", "company", "email", "phone", "mobile"] as const;
export type TenantSyncedContactField = (typeof TENANT_SYNCED_CONTACT_FIELDS)[number];

export const TENANT_SYNCED_CONTACT_LABELS: Record<TenantSyncedContactField, string> = {
  name: "nom",
  company: "société",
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

export type TenantSyncedContactData = Record<TenantSyncedContactField, string | null> & { name: string };

/** Valeurs de la fiche d'annuaire tirées du locataire. */
export function contactDataFromTenant(tenant: TenantContactSource): TenantSyncedContactData {
  const isCompany = tenant.entityType === "PERSONNE_MORALE";
  return {
    name: isCompany
      ? (tenant.companyName ?? "—")
      : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—",
    company: isCompany ? (tenant.legalRepName ?? null) : null,
    email: tenant.email ?? null,
    phone: tenant.phone ?? null,
    mobile: tenant.mobile ?? null,
  };
}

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
      changes.push({ field, label: TENANT_SYNCED_CONTACT_LABELS[field], current: before, next: after });
    }
  }
  return changes;
}

const LABELS_WITH_ARTICLE: Record<TenantSyncedContactField, string> = {
  name: "le nom",
  company: "la société",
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
