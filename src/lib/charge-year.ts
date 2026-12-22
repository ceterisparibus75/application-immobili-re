import { getParisDateParts } from "./paris-date";
import { z } from "zod";

export const reviewStates = {
  CHECK: "À vérifier",
  EXTERNAL: "Déjà régularisé",
  HOLD: "En attente",
  IMPORTED: "Calcul avec provisions externes vérifiées (HT)",
  READY: "Calcul autorisé",
} as const;
export const paymentStates = {
  UNKNOWN: "À rapprocher", PAID: "Paiement identifié", CREDIT: "Avoir déduit", GAP: "Écart à examiner",
} as const;

const money = z.string().trim().regex(/^(?:-?\d{1,7}(?:[.,]\d{1,2})?)?$/).transform(value =>
  value === "" ? null : Math.round(Number(value.replace(",", ".")) * 100));

export const chargeReviewInput = z.object({
  leaseId: z.string().min(1).max(128), fiscalYear: z.number().int().min(2000).max(2099),
  version: z.number().int().nonnegative(), targetDay: z.union([z.string().date(),z.literal("")]).optional().transform(x=>x||null),
  status: z.enum(["IMPORTED","CHECK","EXTERNAL","HOLD","READY"]),
  payment: z.enum(["UNKNOWN","PAID","CREDIT","GAP"]),
  reference: z.string().trim().max(500), note: z.string().trim().max(2500),
  calledCents: money, adjustmentCents: money,
}).refine(v => (v.calledCents ?? 0) >= 0 && !!(v.note || v.reference)
  && (v.status !== "EXTERNAL" || (!!v.reference && v.adjustmentCents !== null))
  && (!v.targetDay || (Number(v.targetDay.slice(0,4))>=v.fiscalYear && Number(v.targetDay.slice(0,4))<=v.fiscalYear+5))
  && (v.status !== "IMPORTED" || (v.calledCents !== null && !!v.reference && v.adjustmentCents === null && v.payment !== "GAP"))
  && (v.status !== "IMPORTED" && v.status !== "READY" || !!v.note)
  && (v.status !== "READY" || (v.adjustmentCents === null && v.payment === "UNKNOWN" && v.calledCents === null)));

export function isManualReview(details: unknown) {
  return typeof details === "object" && details !== null && "reviewRequired" in details && details.reviewRequired === true;
}

export function reviewBlocked(review?: {status: string} | null) {
  return !!review && !["READY","IMPORTED"].includes(review.status);
}

export function matchesReviewYear(year:number,start:Date,end:Date) {
  return Number.isInteger(year) && year>=2000 && year<=2099 && start<=end &&
    getParisDateParts(start).year===year && getParisDateParts(end).year===year;
}
