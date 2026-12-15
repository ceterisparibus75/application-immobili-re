// Champs qu'un avenant peut modifier selon son type (audit Codex, A123).
//
// Liste blanche unique, lue par le serveur (`createLeaseAmendment`, refus
// explicite d'un champ hors liste), par le formulaire (champs masqués vidés et
// jamais envoyés) et par la lecture IA d'un avenant signé (valeurs hors liste
// retirées de la proposition).

export const LEASE_AMENDMENT_TYPES = [
  "RENOUVELLEMENT",
  "AVENANT_LOYER",
  "AVENANT_DUREE",
  "AVENANT_DIVERS",
  "AVENANT_LOT",
  "RESILIATION",
] as const;

export type LeaseAmendmentType = (typeof LEASE_AMENDMENT_TYPES)[number];

export type LeaseAmendmentField = "newRentHT" | "newEndDate" | "lotsToAdd" | "lotsToRemove" | "newPrimaryLotId";

export const AMENDMENT_ALLOWED_FIELDS: Record<LeaseAmendmentType, readonly LeaseAmendmentField[]> = {
  RENOUVELLEMENT: ["newRentHT", "newEndDate"],
  AVENANT_LOYER: ["newRentHT"],
  AVENANT_DUREE: ["newEndDate"],
  AVENANT_LOT: ["lotsToAdd", "lotsToRemove", "newPrimaryLotId"],
  AVENANT_DIVERS: [],
  RESILIATION: [],
};

const FIELD_LABELS: Record<LeaseAmendmentField, string> = {
  newRentHT: "nouveau loyer",
  newEndDate: "nouvelle date de fin",
  lotsToAdd: "lots ajoutés",
  lotsToRemove: "lots retirés",
  newPrimaryLotId: "nouveau lot principal",
};

const TYPE_LABELS: Record<LeaseAmendmentType, string> = {
  RENOUVELLEMENT: "renouvellement",
  AVENANT_LOYER: "avenant de loyer",
  AVENANT_DUREE: "avenant de durée",
  AVENANT_DIVERS: "avenant divers",
  AVENANT_LOT: "avenant de lots",
  RESILIATION: "résiliation",
};

export function isLeaseAmendmentType(value: string): value is LeaseAmendmentType {
  return (LEASE_AMENDMENT_TYPES as readonly string[]).includes(value);
}

export function amendmentAllowsField(type: string, field: LeaseAmendmentField): boolean {
  return isLeaseAmendmentType(type) && AMENDMENT_ALLOWED_FIELDS[type].includes(field);
}

function isFilled(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Champs renseignés que le type d'avenant ne permet pas de modifier. */
export function disallowedAmendmentFields(
  type: string,
  input: Partial<Record<LeaseAmendmentField, unknown>>,
): LeaseAmendmentField[] {
  return (Object.keys(FIELD_LABELS) as LeaseAmendmentField[]).filter(
    (field) => isFilled(input[field]) && !amendmentAllowsField(type, field),
  );
}

/** Message de refus explicite (serveur). */
export function disallowedAmendmentFieldsMessage(type: string, fields: LeaseAmendmentField[]): string {
  const typeLabel = isLeaseAmendmentType(type) ? TYPE_LABELS[type] : "cet avenant";
  const list = fields.map((f) => FIELD_LABELS[f]).join(", ");
  return `Un ${typeLabel} ne peut pas modifier : ${list}. Retirez ces valeurs ou choisissez le type d'avenant correspondant.`;
}

/** Copie de `input` sans les champs que le type ne permet pas (formulaire, lecture IA). */
export function keepAllowedAmendmentFields<T extends Partial<Record<LeaseAmendmentField, unknown>>>(type: string, input: T): T {
  const out = { ...input };
  for (const field of Object.keys(FIELD_LABELS) as LeaseAmendmentField[]) {
    if (field in out && !amendmentAllowsField(type, field)) {
      (out as Record<string, unknown>)[field] = null;
    }
  }
  return out;
}
