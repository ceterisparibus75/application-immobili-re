import { z } from "zod";

export function cents(value: string) {
  const clean = value.trim().replace(",", ".");
  return /^\d{1,10}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : 0;
}

const money = z.string().refine(v => cents(v) > 0, "Montant positif requis, au centime près.");
const date = z.string().date("Date invalide");
export const invoiceSchema = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  supplier: z.string().trim().min(1, "Indiquez le fournisseur.").max(200),
  reference: z.string().trim().max(120),
  date, periodStart: date, periodEnd: date,
  total: money,
  paid: z.boolean(),
  lines: z.array(z.object({
    description: z.string().trim().min(1, "Libellé requis.").max(500),
    amount: money,
    kind: z.enum(["ordinary","works","fund","adjustment","previous","fee","other"]).optional(),
    periodStart: z.string().optional(), periodEnd: z.string().optional(),
    categoryId: z.string().max(128),
    buildingId: z.string().cuid("Choisissez un immeuble."),
  })).min(1).max(100),
}).refine(v => v.lines.some(l => l.kind !== "previous"), "Un report seul ne crée aucune dépense.")
  .refine(v => v.lines.every(l => l.kind === "previous" || z.string().cuid().safeParse(l.categoryId).success), "Choisissez une catégorie par dépense.")
  .refine(v => v.lines.every(l => l.kind==="previous" || (date.safeParse(l.periodStart ?? v.periodStart).success &&
    date.safeParse(l.periodEnd ?? v.periodEnd).success && (l.periodStart ?? v.periodStart) <= (l.periodEnd ?? v.periodEnd))), "Période de poste invalide.")
  .refine(v => v.periodStart <= v.periodEnd, "Période inversée.")
  .refine(v => v.lines.reduce((sum, line) => sum + cents(line.amount), 0) === cents(v.total),
    "La ventilation doit correspondre au total TTC.");
export type ChargeImport = z.infer<typeof invoiceSchema>;

export type CategoryChoice = { id: string; name: string; buildingId: string; rate: number; method: string };

export function suggestCategory(categories: CategoryChoice[], buildingId: string, hint: string) {
  const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/);
  const words = normalize(hint).filter(w => w.length >= 3 && !["des", "les", "sur", "pour", "autre", "charges"].includes(w));
  const options = categories.filter(c => c.buildingId === buildingId && normalize(c.name).some(w => words.includes(w)));
  return options.length === 1 ? options[0].id : "";
}
