import { resolveLogoStoragePath } from "@/lib/logo-path";
import { BANK_TEXT_ERROR, containsBankCoordinates } from "@/lib/bank-coordinates-detection";
import { z } from "zod";

export const createSocietySchema = z.object({
  name: z
    .string()
    .min(2, "La raison sociale doit contenir au moins 2 caractères")
    .max(200).refine(value => !containsBankCoordinates(value), BANK_TEXT_ERROR),
  legalForm: z.enum(["PERSONNE_PHYSIQUE", "EI", "EURL", "SASU", "SARL", "SAS", "SA", "SNC", "SCS", "SCA", "SCI", "SCM", "SCP", "SCPI", "SCCV", "SELARL", "SELAS", "SPFPL", "GIE", "GFA", "ASSOCIATION", "FONDATION", "FONDS_DOTATION", "MUTUELLE", "SYNDICAT", "SCOP", "SCIC", "GIP", "EPIC", "EPA", "SEM", "SPL", "COLLECTIVITE", "CHAMBRE_CONSULAIRE", "AUTRE"]),
  siret: z
    .string()
    .regex(/^\d{14}$/, "Le SIRET doit contenir exactement 14 chiffres")
    .optional()
    .or(z.literal("")),
  vatNumber: z
    .string()
    .regex(/^FR\d{2}\d{9}$/, "Format TVA invalide (ex: FR12345678901)")
    .optional()
    .or(z.literal("")),
  addressLine1: z.string().min(1, "L'adresse est obligatoire"),
  addressLine2: z.string().optional().or(z.literal("")),
  city: z.string().min(1, "La ville est obligatoire"),
  postalCode: z
    .string()
    .regex(/^\d{5}$/, "Le code postal doit contenir 5 chiffres"),
  country: z.string().default("France"),
  taxRegime: z.enum(["IS", "IR"]),
  vatRegime: z.enum(["TVA", "FRANCHISE"]),
  // Coordonnées bancaires (optionnelles à la création)
  iban: z.string().optional().or(z.literal("")),
  bic: z.string().optional().or(z.literal("")),
  bankName: z.string().optional().or(z.literal("")),
  // Expert-comptable
  accountantName: z.string().optional().or(z.literal("")),
  accountantFirm: z.string().optional().or(z.literal("")),
  accountantEmail: z.string().email("Email invalide").optional().or(z.literal("")),
  accountantPhone: z.string().optional().or(z.literal("")),
  // Branding
  logoUrl: z.string().optional().or(z.literal("")),
  invoicePrefix: z
    .string()
    .regex(/^[A-Za-z0-9_-]*$/, "Préfixe limité aux lettres, chiffres, tirets et tirets bas")
    .max(10, "Le préfixe ne peut pas dépasser 10 caractères")
    .optional()
    .or(z.literal("")),
  legalMentions: z.string().refine(value => !containsBankCoordinates(value), BANK_TEXT_ERROR).optional().or(z.literal("")),
  phone: z.string().max(30).optional().or(z.literal("")),
  email: z.string().email("Email invalide").optional().or(z.literal("")),
  shareCapital: z.coerce.number().min(0).optional().nullable(),
  signatoryName: z.string().max(100).refine(value => !containsBankCoordinates(value), BANK_TEXT_ERROR).optional().or(z.literal("")),
  proprietaireId: z.string().cuid().optional(),
  // Bailleur personne physique ou défini à l'article 13 (décision du 16/12/2026) ;
  // absent à la création → déduit de la forme juridique (`defaultNaturalPersonLessor`).
  naturalPersonLessor: z.boolean().optional(),
});

export const updateSocietySchema = createSocietySchema.partial().extend({
  id: z.string().cuid(),
  /** Mot de passe de l'utilisateur, exigé pour modifier l'IBAN ou le BIC (revue du 20/12/2026). */
  currentPassword: z.string().max(200).optional(),
}).refine(data => !data.logoUrl || !!resolveLogoStoragePath(data.logoUrl, data.id), { path: ["logoUrl"], message: "Logo hors société ou chemin invalide" });

export type CreateSocietyInput = z.infer<typeof createSocietySchema>;
export type UpdateSocietyInput = z.infer<typeof updateSocietySchema>;
