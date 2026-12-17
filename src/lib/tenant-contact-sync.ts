import { z } from "zod";

/**
 * Fiche d'annuaire liée à un locataire (audit A590, 17/12/2026).
 *
 * Le locataire est la source des champs ci-dessous : `createTenant`,
 * `updateTenant` et « Synchroniser les locataires » (`syncTenantsToContacts`) les
 * recopient sur la fiche liée (`Contact.tenantId`). Ils ne se modifient donc
 * que sur la fiche du locataire ; `updateContact` refuse de les changer sur la
 * fiche liée, et la synchronisation annonce chaque fiche divergente
 * (divergences antérieures au correctif) : seules les fiches cochées sont
 * remplacées, et seulement si leurs valeurs sont toujours celles annoncées
 * (décisions D2 et D3 du 17/12/2026, voir plus bas).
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

// ------------------------------------------------------------
// Synchronisation fiche par fiche (décisions D2 et D3 du 17/12/2026)
// ------------------------------------------------------------

/** Valeurs annoncées d'une fiche, telles que le client les a reçues puis renvoyées. */
export type AnnouncedFieldChange = Pick<ContactFieldChange, "field" | "current" | "next">;

export type AnnouncedContactOverwrite = {
  contactId: string;
  fields: AnnouncedFieldChange[];
};

/**
 * Réponse de l'utilisateur à l'annonce de la synchronisation (D2) :
 * - `replace` : fiches cochées « remplacer », avec les valeurs annoncées ;
 * - `keep` : fiches annoncées laissées décochées (gardées telles quelles) ;
 * - `deactivate` : fiches de locataires archivés annoncées comme retirées.
 * Les créations se font dans tous les cas.
 */
export type SyncTenantsConfirmation = {
  replace: AnnouncedContactOverwrite[];
  keep: string[];
  deactivate: string[];
};

const idSchema = z.string().min(1).max(64);
const valueSchema = z.string().max(2000).nullable();

export const syncTenantsConfirmationSchema = z.object({
  replace: z
    .array(
      z.object({
        contactId: idSchema,
        fields: z
          .array(z.object({ field: z.enum(TENANT_SYNCED_CONTACT_FIELDS), current: valueSchema, next: valueSchema }))
          .min(1)
          .max(TENANT_SYNCED_CONTACT_FIELDS.length),
      }),
    )
    .max(10_000),
  keep: z.array(idSchema).max(10_000),
  deactivate: z.array(idSchema).max(10_000),
});

/**
 * Vrai si les champs qui diffèrent aujourd'hui sont exactement ceux annoncés,
 * avec les mêmes valeurs actuelles et nouvelles (D3) : sinon, une divergence
 * est apparue ou une valeur annoncée a changé, et la fiche est réannoncée.
 */
export function sameAnnouncedChanges(current: ContactFieldChange[], announced: AnnouncedFieldChange[]): boolean {
  if (current.length !== announced.length) return false;
  const byField = new Map(announced.map((a) => [a.field, a]));
  if (byField.size !== announced.length) return false;
  return current.every((c) => {
    const a = byField.get(c.field);
    return a !== undefined && a.current === c.current && a.next === c.next;
  });
}
