/**
 * Fiche d'annuaire à la fusion de deux locataires (décision D1 de
 * l'utilisateur, 17/12/2026 : « Les transférer »).
 *
 * - La cible n'a pas de fiche : celle de la source lui est rattachée.
 * - Les deux en ont une : tout ce qui est rattaché à la fiche de la source
 *   passe sur celle de la cible (`TENANT_CONTACT_MERGE_RELATIONS`, dans
 *   src/lib/merge-relations.ts : notes, interventions, baux suivis, relevés de
 *   tiers). Les notes libres non vides de la source sont toujours ajoutées à la
 *   suite de celles de la cible, sous un en-tête. L'adresse de la cible n'est jamais écrasée ; si elle n'en a pas,
 *   celle de la source est reprise (les trois champs ensemble). La fiche de la
 *   source reste liée au locataire archivé, retirée de l'annuaire actif.
 *
 * Module sans dépendance serveur (calcul et libellés testés à part).
 */

export type MergeableContact = {
  id: string;
  name: string;
  notes: string | null;
  addressLine1: string | null;
  city: string | null;
  postalCode: string | null;
};

function blank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === "";
}

/** Vrai si la fiche porte au moins un élément d'adresse. */
export function contactHasAddress(contact: Pick<MergeableContact, "addressLine1" | "city" | "postalCode">): boolean {
  return !blank(contact.addressLine1) || !blank(contact.city) || !blank(contact.postalCode);
}

/** Adresse sur une ligne : « 3 rue des Lilas, 69003 Lyon ». */
export function contactAddressText(contact: Pick<MergeableContact, "addressLine1" | "city" | "postalCode">): string {
  const town = [contact.postalCode, contact.city].filter((v) => !blank(v)).map((v) => v!.trim()).join(" ");
  return [contact.addressLine1?.trim() ?? "", town].filter(Boolean).join(", ");
}

export type ContactMergeAddressChoice = "cible" | "source" | "aucune";

export type ContactMergePlan = {
  /** Champs à écrire sur la fiche de la cible (vide : rien à écrire). */
  data: Partial<Pick<MergeableContact, "notes" | "addressLine1" | "city" | "postalCode">>;
  address: ContactMergeAddressChoice;
  addressText: string | null;
  notesAppended: boolean;
};

/** Ce que la fiche de la cible reprend de celle de la source. */
export function planContactMerge(target: MergeableContact, source: MergeableContact): ContactMergePlan {
  const data: ContactMergePlan["data"] = {};

  let address: ContactMergeAddressChoice;
  if (contactHasAddress(target)) {
    address = "cible";
  } else if (contactHasAddress(source)) {
    address = "source";
    data.addressLine1 = source.addressLine1;
    data.city = source.city;
    data.postalCode = source.postalCode;
  } else {
    address = "aucune";
  }
  const kept = address === "cible" ? target : address === "source" ? source : null;

  const sourceNotes = source.notes?.trim() ?? "";
  const targetNotes = target.notes?.trim() ?? "";
  // Toujours ajoutées sous l'en-tête, même si le texte figure déjà dans la
  // cible (décision de l'utilisateur du 17/12/2026) ; seule une note vide ne
  // l'est pas.
  const notesAppended = sourceNotes !== "";
  if (notesAppended) {
    const header = `Notes reprises de la fiche « ${source.name} » (fusion de locataires) :`;
    data.notes = targetNotes === "" ? `${header}\n${sourceNotes}` : `${targetNotes}\n\n${header}\n${sourceNotes}`;
  }

  return { data, address, addressText: kept ? contactAddressText(kept) : null, notesAppended };
}

export type ContactMergeMoved = {
  notes: number;
  maintenances: number;
  managedLeases: number;
  statements: number;
};

export type TenantContactMergeOutcome =
  | { kind: "aucune" }
  | { kind: "rattachee"; sourceName: string }
  | {
      kind: "fusionnee";
      sourceName: string;
      targetName: string;
      moved: ContactMergeMoved;
      plan: Omit<ContactMergePlan, "data">;
    };

function plural(count: number, one: string, many: string): string {
  return `${count} ${count > 1 ? many : one}`;
}

/** Phrase affichée après la fusion (et consignée au journal). Null : aucune fiche. */
export function describeContactMerge(outcome: TenantContactMergeOutcome): string | null {
  if (outcome.kind === "aucune") return null;
  if (outcome.kind === "rattachee") {
    return `Annuaire : la fiche « ${outcome.sourceName} » est désormais celle du locataire conservé.`;
  }
  const { moved, plan } = outcome;
  const items = [
    moved.notes > 0 ? plural(moved.notes, "note", "notes") : null,
    moved.maintenances > 0 ? plural(moved.maintenances, "intervention", "interventions") : null,
    moved.managedLeases > 0 ? plural(moved.managedLeases, "bail suivi", "baux suivis") : null,
    moved.statements > 0 ? plural(moved.statements, "relevé de tiers", "relevés de tiers") : null,
  ].filter((v): v is string => v !== null);
  const list = items.length > 1 ? `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}` : items[0];
  const transferred = items.length === 0
    ? `aucun élément n'était rattaché à la fiche « ${outcome.sourceName} »`
    : `repris de la fiche « ${outcome.sourceName} » sur la fiche « ${outcome.targetName} » : ${list}`;
  const notes = plan.notesAppended ? " ; notes libres de la source ajoutées à la suite" : "";
  const address = plan.address === "cible"
    ? ` ; adresse conservée : celle de la fiche « ${outcome.targetName} » (${plan.addressText})`
    : plan.address === "source"
      ? ` ; adresse reprise de la fiche « ${outcome.sourceName} », la fiche conservée n'en avait pas (${plan.addressText})`
      : " ; aucune des deux fiches n'avait d'adresse";
  return `Annuaire : ${transferred}${notes}${address}. La fiche « ${outcome.sourceName} » est retirée de l'annuaire.`;
}
