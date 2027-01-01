/**
 * Inventaire des relations traitées par les fusions (`src/actions/merge.ts`).
 *
 * Principe : une fusion ne perd jamais de données. Chaque clé étrangère qui
 * pointe vers un immeuble, un lot ou un locataire (relation Prisma ou simple
 * identifiant sans relation déclarée) figure ici avec la règle appliquée :
 *
 * - `transfert` : `updateMany` de la source vers la cible ;
 * - `fusion`    : transfert avec une règle explicite en cas de doublon
 *                 (clé unique) ou de conflit ;
 * - `exclu`     : la donnée reste sur la source, avec la justification.
 *
 * Le test `src/actions/merge-exhaustivite.test.ts` lit `prisma/schema.prisma`
 * et échoue si une clé étrangère n'est pas listée ici (ou si une entrée ne
 * correspond plus au schéma). Toute nouvelle relation oblige donc à décider
 * de son sort lors d'une fusion.
 *
 * Module sans dépendance serveur : la page `/administration/fusions` en tire
 * la liste exacte des données transférées.
 */

export type MergeAction = "transfert" | "fusion" | "exclu";

export type MergeRule = {
  action: MergeAction;
  /** Libellé visible (ce qui est transféré), au pluriel. */
  libelle: string;
  /** Règle en cas de doublon (fusion) ou justification (exclu). */
  regle?: string;
};

/** Clé = `Modèle.champ` (champ portant l'identifiant de l'entité fusionnée). */
export type MergeRelationMap = Record<string, MergeRule>;

export const BUILDING_MERGE_RELATIONS: MergeRelationMap = {
  "Transfer.buildingId": { action: "transfert", libelle: "transferts de fichiers" },
  "Lot.buildingId": {
    action: "fusion",
    libelle: "lots",
    regle: "Refus si un même numéro de lot existe dans les deux immeubles (fusionnez ou renumérotez d'abord ces lots).",
  },
  "Diagnostic.buildingId": { action: "transfert", libelle: "diagnostics" },
  "Maintenance.buildingId": { action: "transfert", libelle: "interventions et travaux" },
  "ChargeCategory.buildingId": {
    action: "fusion",
    libelle: "catégories de charges",
    regle: "Une catégorie de même nom dans l'immeuble cible absorbe celle de la source : charges, clés de répartition, factures fournisseurs et lignes de relevés y sont rattachées, puis la catégorie source vidée est supprimée.",
  },
  "Charge.buildingId": { action: "transfert", libelle: "charges" },
  "Invoice.buildingId": { action: "transfert", libelle: "factures rattachées à l'immeuble" },
  "SyndicSource.buildingId": { action: "fusion", libelle: "connexions syndic",
    regle: "Transfert uniquement si la cible n’a pas déjà une connexion." },
  "SyndicEvidence.buildingId": { action: "fusion", libelle: "justificatifs du syndic",
    regle: "Transfert avec les documents. Une même empreinte sur les deux immeubles interrompt la fusion." },
  "Document.buildingId": { action: "transfert", libelle: "documents" },
  "Loan.buildingId": { action: "transfert", libelle: "emprunts" },
  "AdditionalAcquisition.buildingId": { action: "transfert", libelle: "acquisitions complémentaires" },
  "PropertyValuation.buildingId": { action: "transfert", libelle: "valorisations" },
  "ThirdPartyStatement.buildingId": { action: "transfert", libelle: "relevés de tiers (syndic, gestionnaire)" },
  "SupplierInvoice.buildingId": { action: "transfert", libelle: "factures fournisseurs" },
  "FixedAsset.buildingId": { action: "transfert", libelle: "immobilisations" },
};

export const LOT_MERGE_RELATIONS: MergeRelationMap = {
  "Transfer.unitId": { action: "transfert", libelle: "transferts de fichiers" },
  "LotOwnership.lotId": {
    action: "fusion",
    libelle: "propriétaires (quotes-parts, démembrement, usufruit)",
    regle: "Refus si les deux lots ont déjà des propriétaires : rien n'est écrasé.",
  },
  "Lease.lotId": { action: "transfert", libelle: "baux (lot principal)" },
  "LeaseLot.lotId": {
    action: "fusion",
    libelle: "rattachements des baux multi-lots",
    regle: "Si un bail est déjà rattaché aux deux lots, le rattachement de la source est retiré (le bail reste rattaché à la cible, lot principal conservé).",
  },
  "AllocationKeyEntry.lotId": {
    action: "fusion",
    libelle: "parts dans les clés de répartition",
    regle: "Si une clé contient les deux lots, leurs pourcentages sont additionnés sur la cible (le total de la clé est inchangé).",
  },
  "ChargeProvision.lotId": { action: "transfert", libelle: "provisions de charges" },
  "MeterReading.lotId": { action: "transfert", libelle: "relevés de compteurs" },
  "Announcement.lotId": { action: "transfert", libelle: "annonces" },
  "Document.lotId": { action: "transfert", libelle: "documents" },
  "Maintenance.lotId": { action: "transfert", libelle: "interventions et travaux" },
  "Message.lotId": { action: "transfert", libelle: "demandes de visite" },
  "Ticket.lotId": { action: "transfert", libelle: "demandes du portail locataire" },
  "SeasonalProperty.lotId": { action: "transfert", libelle: "biens en location saisonnière" },
  "Candidate.lotId": { action: "transfert", libelle: "candidats" },
};

export const TENANT_MERGE_RELATIONS: MergeRelationMap = {
  "PortalDocumentGrant.tenantId": { action: "exclu", libelle: "autorisations documentaires", regle: "Les partages actifs sont révoqués. Les traces restent liées au titulaire initial." },
  "TenantPurposeDecision.tenantId": { action: "exclu", libelle: "décisions de consentement", regle: "Les décisions actives sont révoquées sans transfert au titulaire conservé." },
  "Lease.tenantId": { action: "transfert", libelle: "baux" },
  "LeaseTenantHistory.tenantId": { action: "transfert", libelle: "historique des titulaires de bail" },
  "Invoice.tenantId": { action: "transfert", libelle: "factures, avoirs et quittances" },
  "TenantBalanceAdjustment.tenantId": { action: "transfert", libelle: "ajustements de solde (reprises de solde, crédits)" },
  "Guarantee.tenantId": { action: "transfert", libelle: "garanties" },
  "TenantContact.tenantId": { action: "transfert", libelle: "contacts secondaires" },
  "TenantDocument.tenantId": { action: "transfert", libelle: "pièces du dossier locataire" },
  "Document.tenantId": { action: "transfert", libelle: "documents" },
  "Reminder.tenantId": { action: "transfert", libelle: "relances" },
  "ChargeStatementDelivery.tenantId": { action: "transfert", libelle: "envois de décomptes de charges" },
  "EmailDeliveryProof.tenantId": { action: "transfert", libelle: "preuves d'envoi" },
  "PostalLetter.tenantId": { action: "transfert", libelle: "courriers postaux et preuves" },
  "SepaMandate.tenantId": { action: "transfert", libelle: "mandats de prélèvement SEPA" },
  "Ticket.tenantId": { action: "transfert", libelle: "demandes du portail" },
  "SupplierInvoice.tenantId": { action: "transfert", libelle: "factures fournisseurs refacturables" },
  "SignatureRequest.tenantId": { action: "transfert", libelle: "demandes de signature électronique (titulaire visé)" },
  "RentCallDraftDeletion.tenantId": { action: "transfert", libelle: "brouillons d'appel de loyer automatiques supprimés" },
  "Message.linkedTenantId": { action: "transfert", libelle: "messages rattachés" },
  "RgpdStorageDeletion.tenantId": {
    action: "exclu",
    libelle: "fichiers RGPD restant à supprimer",
    regle: "Trace technique d'un locataire déjà anonymisé (file de suppression des fichiers du stockage) : jamais transférée, elle disparaît quand les fichiers sont supprimés.",
  },
  "Candidate.convertedTenantId": { action: "transfert", libelle: "candidatures converties" },
  "TenantMandataire.tenantId": {
    action: "fusion",
    libelle: "mandataires",
    regle: "Un mandataire de même adresse électronique chez la cible est conservé ; les liens de connexion de celui de la source lui sont rattachés.",
  },
  "PortalMagicLink.tenantId": {
    action: "fusion",
    libelle: "historique des liens de connexion au portail",
    regle: "Transférés pour la traçabilité ; les liens encore valides sont expirés.",
  },
  "TenantPortalAccess.tenantId": {
    action: "fusion",
    libelle: "accès au portail",
    regle: "Transféré si la cible n'en a pas ; sinon l'accès de la cible est conservé et celui de la source supprimé.",
  },
  "Contact.tenantId": {
    action: "fusion",
    libelle: "fiche de l'annuaire",
    regle: "Transférée si la cible n'en a pas. Sinon, ses notes, interventions, baux suivis et relevés de tiers passent sur la fiche de la cible, ses notes libres sont ajoutées à la suite, son adresse n'est reprise que si la cible n'en a pas ; elle reste liée au locataire archivé, retirée de l'annuaire.",
  },
};

/**
 * Relations de la fiche d'annuaire (`Contact`) transférées de la fiche de la
 * source vers celle de la cible quand les deux locataires en ont une
 * (décision D1 du 17/12/2026, src/lib/tenant-contact-merge.ts). Le test
 * d'exhaustivité vérifie que chaque clé étrangère vers `Contact` y figure
 * (hors `Contact.tenantId`, traité ci-dessus).
 */
export const TENANT_CONTACT_MERGE_RELATIONS: MergeRelationMap = {
  "ContactNote.contactId": { action: "transfert", libelle: "notes de la fiche d'annuaire" },
  "Maintenance.contactId": { action: "transfert", libelle: "interventions" },
  "Lease.managingContactId": { action: "transfert", libelle: "baux suivis par ce contact" },
  "ThirdPartyStatement.contactId": { action: "transfert", libelle: "relevés de tiers (syndic, agence)" },
};

/** Libellés des données réellement transférées, pour l'interface. */
export function mergeTransferLabels(map: MergeRelationMap): string[] {
  return [...new Set(Object.values(map).filter((r) => r.action !== "exclu").map((r) => r.libelle))];
}

/** Conflit qui interdit la fusion : message destiné à l'utilisateur. */
export class MergeConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeConflictError";
  }
}
