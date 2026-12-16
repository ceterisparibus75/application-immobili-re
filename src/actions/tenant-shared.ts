// Helpers PURS (sans prisma), schémas Zod et helpers de format —
// importables depuis du code client si nécessaire.
// Les fonctions qui touchent Prisma (computeTenantBalance, computeTenantBalances)
// vivent dans tenant-queries.ts pour rester dans la frontière "use server".

import { z } from "zod";
import { parseImportAmount } from "@/lib/import-amount";
import { isValidIsoDay } from "@/lib/tenant-ledger-import";

// ─── Helper pur : montant d'un avoir (signe abs) ─────────────────────────────

export function getCreditNoteAmount(totalTTC: number): number {
  return Math.abs(totalTTC);
}

// ─── Schémas Zod & helpers de format ─────────────────────────────────────────

export const tenantContactSchema = z.object({
  name: z.string().min(1, "Le nom est requis"),
  role: z.string().optional().nullable(),
  email: z.string().email("Email invalide").optional().nullable(),
  phone: z.string().optional().nullable(),
});

export type TenantContactInput = z.infer<typeof tenantContactSchema>;

export function frenchDecimal(schema = z.coerce.number().finite("Le montant doit être un nombre valide")) {
  return z.preprocess(
    (value) => typeof value === "string"
      ? value.trim().replace(/\s/g, "").replace(",", ".")
      : value,
    schema
  );
}

export const tenantBalanceAdjustmentSchema = z.object({
  tenantId: z.string().cuid(),
  label: z.string().min(1, "Le libellé est requis"),
  amount: frenchDecimal().refine((amount) => amount !== 0, "Le montant doit être différent de zéro"),
  dueDate: z.string().min(1, "La date du solde est requise"),
  vatRate: frenchDecimal(z.coerce.number().finite().min(0).max(100)).optional(),
  notes: z.string().optional(),
});

/**
 * Montant d'une cellule de relevé importé → centimes entiers (A203) : nombre
 * ou chaîne (« 1.200,50 », « 1 200,50 € », « -100 »). Cellule vide = 0 ;
 * cellule illisible = erreur, jamais zéro.
 */
function importAmountCents(name: string) {
  return z.unknown().transform((value, ctx) => {
    const parsed = parseImportAmount(value);
    if (parsed.status === "invalid") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${name} « ${String(value)} » illisible` });
      return z.NEVER;
    }
    return parsed.status === "ok" ? parsed.cents : 0;
  });
}

const optionalIsoDay = (name: string) => z
  .string()
  .optional()
  .transform((value) => (value && value.trim() ? value.trim() : undefined))
  .refine((value) => value === undefined || isValidIsoDay(value), `${name} invalide (jour inexistant)`);

/**
 * Ligne d'un relevé locataire importé, contrôlée CÔTÉ SERVEUR (le client ne
 * fait pas foi) : date au calendrier réel (A204), montants en centimes (A203),
 * signe conservé (A202 : débit négatif = contre-passation), débit ET crédit
 * renseignés = confirmation obligatoire (`confirmAmbiguous`).
 */
export const tenantLedgerImportLineSchema = z.object({
  date: z.string().min(1, "La date est requise").refine(isValidIsoDay, "date invalide (jour inexistant ou format autre que AAAA-MM-JJ)"),
  label: z.string().trim().min(1, "Le libellé est requis"),
  debit: importAmountCents("débit"),
  credit: importAmountCents("crédit"),
  balanceAfter: z.unknown().optional().transform((value, ctx) => {
    const parsed = parseImportAmount(value);
    if (parsed.status === "invalid") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `solde « ${String(value)} » illisible` });
      return z.NEVER;
    }
    return parsed.status === "ok" ? parsed.cents : null;
  }),
  reference: z.string().optional(),
  periodLabel: z.string().optional(),
  periodStart: optionalIsoDay("début de période"),
  periodEnd: optionalIsoDay("fin de période"),
  confirmAmbiguous: z.boolean().optional().default(false),
}).refine((line) => line.debit !== 0 || line.credit !== 0, { message: "débit ou crédit requis", path: ["debit"] });

export const tenantLedgerImportSchema = z.object({
  tenantId: z.string().cuid(),
  leaseId: z.string().cuid().optional().nullable(),
  lines: z.array(tenantLedgerImportLineSchema).min(1, "Aucune ligne à importer").max(1000, "Import limité à 1000 lignes"),
  /** Mouvements déjà présents (même jour, même montant, même libellé) importés quand même. */
  acceptDuplicates: z.boolean().optional().default(false),
  /** Crée la ligne « Solde repris au JJ/MM/AAAA » révélée par le solde du fichier. */
  includeOpeningBalance: z.boolean().optional().default(true),
});

export type ParsedTenantLedgerImport = z.infer<typeof tenantLedgerImportSchema>;

/** Messages d'erreur du schéma, préfixés du numéro de ligne du relevé. */
export function formatLedgerImportIssues(error: z.ZodError): string {
  return error.errors
    .map((issue) => {
      const [root, index] = issue.path;
      return root === "lines" && typeof index === "number" ? `Ligne ${index + 1} : ${issue.message}` : issue.message;
    })
    .slice(0, 10)
    .join(" ; ");
}

export const tenantLedgerImportCancelSchema = z.object({
  tenantId: z.string().cuid(),
  batchId: z.string().min(1).max(200),
});
