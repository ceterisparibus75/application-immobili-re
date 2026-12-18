import { z } from "zod";
import { isServiceStartBeforeAcquisition, SERVICE_START_BEFORE_ACQUISITION_MESSAGE } from "@/lib/fixed-assets";

export const fixedAssetCategorySchema = z.enum([
  "STRUCTURE",
  "FACADE_TOITURE",
  "INSTALLATIONS_TECHNIQUES",
  "AGENCEMENTS_AMENAGEMENTS",
  "MOBILIER_EQUIPEMENTS",
  "TRAVAUX_COPROPRIETE",
  "AUTRE",
]);

export const createFixedAssetSchema = z.object({
  name: z.string().min(2, "Le nom de l'immobilisation est obligatoire"),
  description: z.string().optional(),
  category: fixedAssetCategorySchema.default("AUTRE"),
  buildingId: z.string().cuid("Immeuble invalide"),
  supplierInvoiceId: z.string().cuid().optional(),
  acquisitionJournalEntryId: z.string().cuid().optional(),
  assetAccountId: z.string().cuid("Compte d'immobilisation invalide"),
  depreciationAccountId: z.string().cuid("Compte d'amortissement invalide"),
  expenseAccountId: z.string().cuid("Compte de dotation invalide"),
  acquisitionDate: z.coerce.date(),
  serviceStartDate: z.coerce.date(),
  depreciableBase: z.coerce.number().positive("La base amortissable doit être positive"),
  residualValue: z.coerce.number().min(0).default(0),
  durationMonths: z.coerce.number().int().min(1).max(1200),
}).refine((data) => data.residualValue < data.depreciableBase, {
  path: ["residualValue"],
  message: "La valeur résiduelle doit être inférieure à la base amortissable",
}).refine((data) => !isServiceStartBeforeAcquisition(data), {
  // Audit A554 : aucune dotation avant l'acquisition (jour civil).
  path: ["serviceStartDate"],
  message: SERVICE_START_BEFORE_ACQUISITION_MESSAGE,
});

export const postFixedAssetDepreciationSchema = z.object({
  fixedAssetId: z.string().cuid(),
  fiscalYear: z.coerce.number().int().min(1900).max(2200),
});

export type CreateFixedAssetInput = z.input<typeof createFixedAssetSchema>;
export type PostFixedAssetDepreciationInput = z.input<typeof postFixedAssetDepreciationSchema>;

/** Sortie d'une immobilisation (cession ou mise au rebut, 16/12/2026). */
export const disposeFixedAssetSchema = z.object({
  fixedAssetId: z.string().cuid("Immobilisation invalide"),
  disposalDate: z.coerce.date({ message: "Date de sortie invalide" }),
  reason: z.enum(["SALE", "SCRAP"], { message: "Motif de sortie invalide" }),
  salePrice: z.coerce
    .number()
    .positive("Le prix de cession doit être positif")
    .max(1_000_000_000, "Prix de cession trop élevé")
    .nullish(),
  comment: z.string().max(2000, "Commentaire trop long (2 000 caractères au plus)").optional(),
});

export const cancelFixedAssetDisposalSchema = z.object({
  fixedAssetId: z.string().cuid("Immobilisation invalide"),
});

export type DisposeFixedAssetInput = z.input<typeof disposeFixedAssetSchema>;
export type CancelFixedAssetDisposalInput = z.input<typeof cancelFixedAssetDisposalSchema>;
