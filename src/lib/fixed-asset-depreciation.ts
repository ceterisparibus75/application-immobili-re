/**
 * Lien entre dotation d'amortissement et écriture comptable (audit Codex,
 * anomalie A118).
 *
 * `FixedAssetDepreciationLine.journalEntryId` pointe vers l'écriture OD de la
 * dotation (relation « FixedAssetDepreciationEntry », `onDelete: SetNull`).
 * Supprimer l'écriture laissait la dotation « POSTED » sans écriture et
 * l'immobilisation « FULLY_DEPRECIATED » : la régénération était refusée et la
 * charge disparaissait des comptes. Tout chemin qui supprime une écriture
 * appelle donc `releaseDepreciationLinesForEntries` dans la MÊME transaction,
 * avant la suppression.
 */

import { Prisma } from "@/generated/prisma/client";
import { computeSupplierInvoiceAmounts } from "@/lib/supplier-invoice-accounting";
import { isServiceStartBeforeAcquisition } from "@/lib/fixed-assets";

type DepreciationClient = Pick<Prisma.TransactionClient, "fixedAssetDepreciationLine" | "fixedAsset"> &
  Partial<Pick<Prisma.TransactionClient, "$queryRaw">>;

/**
 * Plus petit montant de dotation que la génération accepte (relecture R17) :
 * l'écriture est contrôlée en centimes entiers (`toCents` = Math.round(× 100),
 * `assertBalancedEntry` refuse une écriture à 0 centime). `toCents(montant) ≥ 1`
 * équivaut à `montant ≥ 0,005 €` : une dotation de 0,004 € n'est pas exigée
 * par la clôture, une dotation de 0,005 € (1 centime) l'est.
 */
export const MIN_POSTABLE_DEPRECIATION_AMOUNT = 0.005;

/**
 * Dotation encore à comptabiliser : prévue, ou marquée comptabilisée alors que
 * son écriture n'existe plus (suppression antérieure au correctif).
 */
export const DEPRECIATION_LINE_TO_POST_WHERE = {
  OR: [{ status: "PLANNED" as const }, { status: "POSTED" as const, journalEntryId: null }],
};

/**
 * Remet à « PLANNED » les dotations liées aux écritures supprimées, détache
 * l'écriture et repasse leurs immobilisations « FULLY_DEPRECIATED » à
 * « ACTIVE » (il leur reste au moins une dotation à comptabiliser). Retourne
 * le nombre de dotations remises à comptabiliser.
 */
export async function releaseDepreciationLinesForEntries(
  client: DepreciationClient,
  entryIds: readonly string[]
): Promise<number> {
  const ids = [...new Set(entryIds.filter(Boolean))];
  if (ids.length === 0) return 0;

  const lines =
    (await client.fixedAssetDepreciationLine.findMany({
      where: { journalEntryId: { in: ids } },
      select: { id: true, fixedAssetId: true },
    })) ?? [];
  if (lines.length === 0) return 0;

  await client.fixedAssetDepreciationLine.updateMany({
    where: { id: { in: lines.map((line) => line.id) } },
    data: { status: "PLANNED", journalEntryId: null },
  });
  const assetIds = [...new Set(lines.map((line) => line.fixedAssetId))].sort();
  // Verrou des immobilisations (triées) APRÈS celui des dotations, ordre de la
  // génération (relecture A363) : une génération en cours qui va passer
  // l'actif « amorti » termine d'abord ; la mise à jour ci-dessous, nouvelle
  // instruction, voit alors ce statut et le remet à « ACTIVE ». Sans ce
  // verrou, `updateMany` lisait encore « ACTIVE », ne touchait rien, et l'actif
  // restait « amorti » avec une dotation à comptabiliser.
  if (typeof client.$queryRaw === "function") {
    await client.$queryRaw`
      SELECT "id" FROM "FixedAsset"
      WHERE "id" IN (${Prisma.join(assetIds)})
      ORDER BY "id"
      FOR UPDATE`;
  }
  await client.fixedAsset.updateMany({
    where: { id: { in: assetIds }, status: "FULLY_DEPRECIATED" },
    data: { status: "ACTIVE" },
  });
  return lines.length;
}

/**
 * Écriture de dotation non modifiable hors du module Immobilisations (audit
 * A363, 16/12/2026). Le plan est la source de vérité : une dotation de
 * 12 000 € ramenée à 1 200 € au journal restait comptée 12 000 € au registre
 * (écart de 10 800 €). Pour corriger, on supprime le brouillon (la dotation
 * redevient « à comptabiliser ») puis on la régénère depuis Immobilisations.
 */
export class DepreciationEntryLockedError extends Error {
  constructor(assetName: string | null) {
    super(
      `Cette écriture est la dotation d'amortissement${assetName ? ` de l'immobilisation « ${assetName} »` : ""} : ` +
        "ses montants, comptes et date suivent le plan d'amortissement et ne se modifient pas au journal. " +
        "Supprimez le brouillon, puis régénérez la dotation depuis Comptabilité › Immobilisations."
    );
    this.name = "DepreciationEntryLockedError";
  }
}

type DepreciationEntryClient = Pick<Prisma.TransactionClient, "fixedAssetDepreciationLine">;

/**
 * Lève `DepreciationEntryLockedError` si l'écriture est liée à une dotation.
 * Appelée sous le verrou de l'écriture (`FOR UPDATE`) : le lien est posé à la
 * création de l'écriture et ne disparaît qu'avec sa suppression, qui prend le
 * même verrou.
 */
export async function assertNotDepreciationEntry(
  client: DepreciationEntryClient,
  entryId: string
): Promise<void> {
  const linked = await client.fixedAssetDepreciationLine.findFirst({
    where: { journalEntryId: entryId },
    select: { fixedAsset: { select: { name: true } } },
  });
  if (linked) throw new DepreciationEntryLockedError(linked.fixedAsset?.name ?? null);
}

/**
 * Écritures d'une sortie d'immobilisation (parcours du 16/12/2026) : la
 * dotation jusqu'à la sortie, la sortie de l'actif et le produit de cession
 * suivent la fiche de l'immobilisation. Elles ne se modifient ni ne se
 * suppriment au journal : la sortie s'annule depuis la fiche (tant que ses
 * écritures sont en brouillon), ce qui supprime ses écritures et rétablit le
 * plan. Les dotations antérieures d'une immobilisation sortie par
 * l'application sont aussi protégées : leur cumul figure dans l'écriture de
 * sortie.
 */
export class DisposalEntryLockedError extends Error {
  constructor(assetName: string | null, action: "modifier" | "supprimer") {
    super(
      `Cette écriture fait partie de la sortie de l'immobilisation${assetName ? ` « ${assetName} »` : ""} : ` +
        `elle ne se ${action === "modifier" ? "modifie" : "supprime"} pas au journal. ` +
        "Annulez la sortie depuis la fiche de l'immobilisation (Comptabilité › Immobilisations) tant que ses écritures sont en brouillon."
    );
    this.name = "DisposalEntryLockedError";
  }
}

type DisposalEntryClient = Pick<Prisma.TransactionClient, "fixedAsset" | "fixedAssetDepreciationLine">;

/**
 * Lève `DisposalEntryLockedError` si l'écriture est une écriture de sortie
 * (dotation jusqu'à la sortie, sortie de l'actif, produit de cession), ou — à
 * la suppression — une dotation d'une immobilisation sortie par l'application. À appeler sous le
 * verrou de l'écriture (FOR UPDATE, après l'exercice FOR SHARE) : la sortie
 * prend ce même verrou sur les écritures des dotations déjà passées avant de
 * calculer (relecture A363), l'annulation de la sortie le prend avant de
 * délier les écritures. La lecture ci-dessous, faite après l'obtention du
 * verrou, voit donc une sortie validée entre-temps.
 */
export async function assertNotDisposalEntry(
  client: DisposalEntryClient,
  entryId: string,
  action: "modifier" | "supprimer"
): Promise<void> {
  const asset = await client.fixedAsset.findFirst({
    where: {
      OR: [
        { disposalDepreciationEntryId: entryId },
        { disposalEntryId: entryId },
        { disposalSaleEntryId: entryId },
      ],
    },
    select: { name: true },
  });
  if (asset) throw new DisposalEntryLockedError(asset.name ?? null, action);
  // Modification : toute dotation est déjà refusée par
  // `assertNotDepreciationEntry` ; seule la suppression est à contrôler ici.
  if (action === "modifier") return;
  const line = await client.fixedAssetDepreciationLine.findFirst({
    where: { journalEntryId: entryId, fixedAsset: { disposalDate: { not: null } } },
    select: { fixedAsset: { select: { name: true } } },
  });
  if (line) throw new DisposalEntryLockedError(line.fixedAsset?.name ?? null, action);
}

/** Statuts d'une immobilisation sortie du patrimoine : plus aucune dotation. */
export const FIXED_ASSET_EXITED_STATUSES = ["DISPOSED", "ARCHIVED"] as const;

export function isFixedAssetExited(status: string | null | undefined): boolean {
  return (FIXED_ASSET_EXITED_STATUSES as readonly string[]).includes(status ?? "");
}

/**
 * Génération des dotations refusée par `postFixedAssetDepreciation` (relecture
 * R13 de l'audit A554) : immobilisation sortie du patrimoine (A366), ou plan
 * enregistré avec une mise en service antérieure à l'acquisition. Le registre
 * et la fiche n'affichent alors pas le bouton de génération : ils annoncent la
 * régularisation à faire.
 */
export function isDepreciationGenerationRefused(asset: {
  status: string | null | undefined;
  acquisitionDate: Date;
  serviceStartDate: Date;
}): boolean {
  return isFixedAssetExited(asset.status) || isServiceStartBeforeAcquisition(asset);
}

/**
 * Rapprochement registre ↔ journal d'une dotation comptabilisée (A363) : le
 * débit du compte de dotation et le crédit du compte d'amortissement de son
 * écriture doivent égaler le montant du plan, au centime. Retourne vrai en cas
 * d'écart (écriture modifiée avant le correctif, par exemple).
 */
export function depreciationEntryDiffers(
  line: { amount: number; expenseAccountId: string; depreciationAccountId: string },
  entryLines: ReadonlyArray<{ accountId: string; debit: number; credit: number }>
): boolean {
  const cents = (value: number) => Math.round(value * 100);
  const expected = cents(line.amount);
  let expenseDebit = 0;
  let depreciationCredit = 0;
  let otherCents = 0;
  for (const entryLine of entryLines) {
    if (entryLine.accountId === line.expenseAccountId) {
      expenseDebit += cents(entryLine.debit) - cents(entryLine.credit);
    } else if (entryLine.accountId === line.depreciationAccountId) {
      depreciationCredit += cents(entryLine.credit) - cents(entryLine.debit);
    } else {
      otherCents += cents(entryLine.debit) + cents(entryLine.credit);
    }
  }
  return expenseDebit !== expected || depreciationCredit !== expected || otherCents !== 0;
}

function eurosFromCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const units = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${units},${String(abs % 100).padStart(2, "0")} €`;
}

/**
 * Montant immobilisé d'une facture fournisseur, en centimes (audit A364) :
 * de préférence le débit net du compte de classe 2 dans son écriture d'achat
 * (ce qui figure réellement au bilan) ; à défaut, HT pour une société
 * assujettie, TTC en franchise de TVA (règle de l'écriture d'achat). `null`
 * si les montants de la facture sont inconnus ou incohérents.
 */
export function supplierInvoiceImmobilizedCents(input: {
  purchaseDebit: number | null;
  amountHT: number | null;
  amountVAT: number | null;
  amountTTC: number | null;
  vatFranchise: boolean;
}): number | null {
  if (input.purchaseDebit != null && Math.round(input.purchaseDebit * 100) > 0) {
    return Math.round(input.purchaseDebit * 100);
  }
  if (input.amountTTC != null && Number.isFinite(input.amountTTC)) {
    try {
      const amounts = computeSupplierInvoiceAmounts({
        amountTTC: input.amountTTC,
        amountHT: input.amountHT,
        amountVAT: input.amountVAT,
      });
      return Math.round((input.vatFranchise || amounts.vat === 0 ? amounts.ttc : amounts.ht) * 100);
    } catch {
      return null;
    }
  }
  if (input.amountHT != null && Number.isFinite(input.amountHT) && input.amountHT > 0) {
    return Math.round(input.amountHT * 100);
  }
  return null;
}

/**
 * Contrôle d'affectation d'une facture fournisseur aux plans d'amortissement
 * (audit A364) : le cumul des bases amortissables des immobilisations liées à
 * la facture ne dépasse jamais son montant immobilisé. Une facture de
 * 12 000 € ne peut plus alimenter deux plans de 12 000 € (24 000 € de
 * dotations) ; sa répartition entre composants (toiture 8 000 €, façade
 * 4 000 €) reste possible. Montant inconnu : un seul plan par facture.
 * Retourne le message de refus, ou `null`.
 */
export function supplierInvoiceAllocationError(input: {
  immobilizedCents: number | null;
  allocatedCents: number;
  allocatedCount: number;
  requestedCents: number;
  /** Source immobilisée : facture fournisseur (défaut) ou écriture d'achat sans facture. */
  source?: "facture" | "ecriture";
}): string | null {
  const { immobilizedCents, allocatedCents, allocatedCount, requestedCents } = input;
  const isEntry = input.source === "ecriture";
  const subject = isEntry ? "Cette écriture d'achat" : "Cette facture fournisseur";
  if (immobilizedCents == null) {
    if (allocatedCount === 0) return null;
    return isEntry
      ? "Cette écriture d'achat alimente déjà un plan d'amortissement et ne débite pas le compte d'immobilisation choisi : un seul plan est possible."
      : "Cette facture fournisseur alimente déjà un plan d'amortissement et son montant n'est pas renseigné : complétez les montants de la facture avant de la répartir entre plusieurs immobilisations.";
  }
  if (allocatedCents + requestedCents <= immobilizedCents) return null;
  const remaining = Math.max(immobilizedCents - allocatedCents, 0);
  return (
    `${subject} est déjà immobilisée à hauteur de ${eurosFromCents(allocatedCents)} sur ${eurosFromCents(immobilizedCents)} ` +
    `(${allocatedCount} immobilisation${allocatedCount > 1 ? "s" : ""}) : il reste ${eurosFromCents(remaining)} à affecter, ` +
    `pour une base demandée de ${eurosFromCents(requestedCents)}. Réduisez la base amortissable ou consultez les immobilisations liées dans le registre.`
  );
}

/**
 * Message d'une clé étrangère rompue à la création d'une immobilisation
 * (`P2003`, relecture A364) : nomme l'élément supprimé entre la lecture et la
 * création (facture, immeuble, écriture d'achat ou compte). Les métadonnées de
 * Prisma varient selon le moteur (`field_name`, contrainte de l'adaptateur) :
 * on y cherche le nom de la colonne.
 */
export function fixedAssetForeignKeyMessage(error: unknown): string {
  const meta = (error as { meta?: unknown } | null)?.meta;
  let text = "";
  try {
    text = JSON.stringify(meta ?? "") ?? "";
  } catch {
    text = "";
  }
  if (text.includes("supplierInvoiceId")) {
    return "La facture fournisseur vient d'être supprimée : rechargez la page";
  }
  if (text.includes("buildingId")) return "L'immeuble vient d'être supprimé : rechargez la page";
  if (text.includes("acquisitionJournalEntryId")) {
    return "L'écriture d'achat vient d'être supprimée : rechargez la page";
  }
  if (/assetAccountId|depreciationAccountId|expenseAccountId/.test(text)) {
    return "Un compte comptable choisi vient d'être supprimé : rechargez la page";
  }
  return "La facture, l'immeuble ou l'écriture d'achat vient d'être supprimé : rechargez la page";
}
