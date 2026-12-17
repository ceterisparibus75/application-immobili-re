import { BUILTIN_TEMPLATES, type LetterVariable } from "@/lib/letter-templates";
import { SUBLEASE_ESTIMATE_NOTE, SUBLEASE_PRINCIPAL_LEASE_NOTE } from "@/lib/lease-furnished";

/**
 * Champs d'un courrier issus du destinataire (A187, audit Codex du 16/12/2026).
 *
 * Règle unique, côté formulaire comme côté serveur : à chaque destinataire, TOUS les champs
 * issus du destinataire (nom, adresse, adresse du bien, dates du bail, loyer, charges, type de
 * bien) sont recalculés depuis les données de CE destinataire. Un champ absent de sa fiche reste
 * vide et est signalé — jamais rempli par la valeur d'un destinataire précédent.
 */

/** Données lues en base pour un destinataire (société, locataire, bail). */
export interface AutoFillData {
  societyName: string;
  societyAddress: string;
  societySiret: string;
  tenantName?: string;
  tenantAddress?: string;
  lotAddress?: string;
  leaseStart?: string;
  leaseEnd?: string;
  /** Sortie du locataire programmée (A542) : distincte de la fin du bail. */
  leaseExit?: string;
  rentAmount?: string;
  chargesAmount?: string;
  destinationBien?: string;
  /** Type du bail du destinataire (avertissements propres à la sous-location). */
  leaseType?: string;
  /** Sous-location : date de fin du bail estimée après reconduction (relecture R17). */
  leaseEndEstimated?: boolean;
}

/** Courriers types fondés sur l'art. 15 de la loi du 6 juillet 1989 (congé du bailleur). */
const ARTICLE_15_NOTICE_TEMPLATES: ReadonlySet<string> = new Set(["conge_bailleur_vente", "conge_bailleur_reprise"]);

/**
 * Avertissements à afficher avant la génération d'un courrier pour ce destinataire
 * (relecture R17, 17/12/2026) — sous-location : date de fin estimée, fin du bail
 * principal ignorée, courriers de congé de l'art. 15 inadaptés (art. 8).
 */
export function letterLeaseWarnings(templateId: string, data: Pick<AutoFillData, "leaseType" | "leaseEndEstimated" | "leaseEnd">): string[] {
  if (data.leaseType !== "SOUS_LOCATION") return [];
  const warnings: string[] = [];
  if (ARTICLE_15_NOTICE_TEMPLATES.has(templateId)) {
    warnings.push(
      "Courrier de congé fondé sur l'art. 15 de la loi du 6 juillet 1989 : il ne convient pas à une sous-location (art. 8) ; reprenez les délais et motifs prévus au contrat de sous-location.",
    );
  }
  if (data.leaseEnd) {
    warnings.push(
      data.leaseEndEstimated
        ? `Date de fin du bail (${data.leaseEnd}) : ${SUBLEASE_ESTIMATE_NOTE} ; ${SUBLEASE_PRINCIPAL_LEASE_NOTE}.`
        : `Date de fin du bail (${data.leaseEnd}) : ${SUBLEASE_PRINCIPAL_LEASE_NOTE}.`,
    );
  }
  return warnings;
}

export type LetterAutoFill = NonNullable<LetterVariable["autoFill"]>;

/** Variable de modèle telle que les actions la connaissent (les modèles personnalisés n'ont que la clé). */
export type LetterVariableLike = { key: string; label?: string; required?: boolean; autoFill?: string };

/** Sources de remplissage propres au destinataire. */
export const RECIPIENT_AUTO_FILLS = [
  "tenant_name",
  "tenant_address",
  "lot_address",
  "lease_start",
  "lease_end",
  "lease_exit",
  "rent_amount",
  "charges_amount",
  "destination_bien",
] as const satisfies readonly LetterAutoFill[];

export type RecipientAutoFill = (typeof RECIPIENT_AUTO_FILLS)[number];

export function isRecipientAutoFill(autoFill: string | undefined | null): autoFill is RecipientAutoFill {
  return !!autoFill && (RECIPIENT_AUTO_FILLS as readonly string[]).includes(autoFill);
}

/** Champs du bloc destinataire imprimé en tête du PDF (`generateLetterPdf`). */
export const RECIPIENT_HEADER_KEYS = { name: "LOCATAIRE_NOM", address: "LOCATAIRE_ADRESSE" } as const;

/**
 * Clés connues des champs du destinataire, tirées des modèles prédéfinis : elles servent aussi aux
 * modèles personnalisés (qui n'ont pas de source de remplissage déclarée) et à vider ces champs
 * même si le modèle courant ne les déclare pas.
 */
export const DEFAULT_RECIPIENT_KEYS: Readonly<Record<string, RecipientAutoFill>> = (() => {
  const map: Record<string, RecipientAutoFill> = {
    [RECIPIENT_HEADER_KEYS.name]: "tenant_name",
    [RECIPIENT_HEADER_KEYS.address]: "tenant_address",
    // Sortie prévue du locataire (A542) : clé disponible pour les modèles personnalisés.
    DATE_SORTIE_PREVUE: "lease_exit",
  };
  for (const template of BUILTIN_TEMPLATES) {
    for (const variable of template.variables) {
      if (isRecipientAutoFill(variable.autoFill)) map[variable.key] = variable.autoFill;
    }
  }
  return map;
})();

const RECIPIENT_LABELS: Record<RecipientAutoFill, string> = {
  tenant_name: "Nom du locataire",
  tenant_address: "Adresse du locataire",
  lot_address: "Adresse du bien",
  lease_start: "Date de début du bail",
  lease_end: "Date de fin du bail",
  lease_exit: "Date de sortie prévue du locataire",
  rent_amount: "Montant du loyer",
  charges_amount: "Montant des charges",
  destination_bien: "Type de bien",
};

export type RecipientField = { key: string; autoFill: RecipientAutoFill; label: string; required: boolean };

/**
 * Liste des champs du destinataire d'un modèle : ceux que le modèle déclare (source de remplissage
 * destinataire), complétés par les clés connues (`DEFAULT_RECIPIENT_KEYS`). Un champ est « requis »
 * s'il est déclaré requis, s'il fait partie du bloc destinataire du PDF, ou — modèle personnalisé —
 * s'il apparaît dans le corps.
 */
export function getRecipientFields(templateVariables: LetterVariableLike[], bodyHtml = ""): RecipientField[] {
  const fields = new Map<string, RecipientField>();
  for (const [key, autoFill] of Object.entries(DEFAULT_RECIPIENT_KEYS)) {
    const isHeader = key === RECIPIENT_HEADER_KEYS.name || key === RECIPIENT_HEADER_KEYS.address;
    const usedInBody = bodyHtml.includes(`{{${key}}}`);
    fields.set(key, {
      key,
      autoFill,
      label: RECIPIENT_LABELS[autoFill],
      required: isHeader || (usedInBody && autoFill !== "destination_bien"),
    });
  }
  for (const variable of templateVariables) {
    if (!isRecipientAutoFill(variable.autoFill)) continue;
    fields.set(variable.key, {
      key: variable.key,
      autoFill: variable.autoFill,
      label: variable.label ?? RECIPIENT_LABELS[variable.autoFill],
      required: !!variable.required || fields.get(variable.key)?.required === true,
    });
  }
  return [...fields.values()];
}

function recipientValue(autoFill: RecipientAutoFill, data: AutoFillData | null): string {
  if (!data) return "";
  switch (autoFill) {
    case "tenant_name": return data.tenantName?.trim() ?? "";
    case "tenant_address": return data.tenantAddress?.trim() ?? "";
    case "lot_address": return data.lotAddress?.trim() ?? "";
    case "lease_start": return data.leaseStart?.trim() ?? "";
    case "lease_end": return data.leaseEnd?.trim() ?? "";
    case "lease_exit": return data.leaseExit?.trim() ?? "";
    case "rent_amount": return data.rentAmount?.trim() ?? "";
    case "charges_amount": return data.chargesAmount?.trim() ?? "";
    // Libellé générique, sans donnée personnelle : « logement » par défaut (comme `interpolateTemplate`).
    case "destination_bien": return data.destinationBien?.trim() || "logement";
  }
}

/** Vide tous les champs du destinataire (changement de destinataire, passage en mode collectif). */
export function clearRecipientValues(
  values: Record<string, string>,
  templateVariables: LetterVariableLike[],
): Record<string, string> {
  const next = { ...values };
  for (const field of getRecipientFields(templateVariables)) delete next[field.key];
  return next;
}

export type RecipientValuesResult = {
  values: Record<string, string>;
  /** Libellés des champs requis restés vides faute de donnée pour ce destinataire. */
  missing: string[];
};

/**
 * Construit les valeurs d'un courrier pour UN destinataire : valeurs communes (bailleur, date,
 * lieu, objet…) conservées, champs du destinataire tous remplacés par ses propres données
 * (vides si absentes), champs société et date du jour complétés s'ils sont vides.
 */
export function buildRecipientValues(
  baseValues: Record<string, string>,
  templateVariables: LetterVariableLike[],
  data: AutoFillData | null,
  options: { bodyHtml?: string; today?: string } = {},
): RecipientValuesResult {
  const values = clearRecipientValues(baseValues, templateVariables);
  const missing: string[] = [];
  for (const field of getRecipientFields(templateVariables, options.bodyHtml)) {
    const value = recipientValue(field.autoFill, data);
    values[field.key] = value;
    if (!value && field.required) missing.push(field.label);
  }
  for (const variable of templateVariables) {
    if (values[variable.key]?.trim()) continue;
    switch (variable.autoFill) {
      case "society_name": if (data) values[variable.key] = data.societyName; break;
      case "society_address": if (data) values[variable.key] = data.societyAddress; break;
      case "society_siret": if (data) values[variable.key] = data.societySiret; break;
      case "today": if (options.today) values[variable.key] = options.today; break;
    }
  }
  return { values, missing };
}

/** Message d'un destinataire dont la fiche ne permet pas de remplir le courrier. */
export function missingRecipientFieldsMessage(missing: string[]): string {
  return `champ${missing.length > 1 ? "s" : ""} à compléter dans la fiche : ${missing.join(", ")}`;
}
