import { getParisDateParts } from "./paris-date";
import { z } from "zod";

export const reviewStates = {
  CHECK: "À vérifier",
  EXTERNAL: "Déjà régularisé",
  HOLD: "En attente",
  READY: "Calcul autorisé",
} as const;
export const paymentStates = {
  UNKNOWN: "À rapprocher", PAID: "Paiement identifié", CREDIT: "Avoir déduit", GAP: "Écart à examiner",
} as const;

const money = z.string().trim().regex(/^(?:-?\d{1,7}(?:[.,]\d{1,2})?)?$/).transform(value =>
  value === "" ? null : Math.round(Number(value.replace(",", ".")) * 100));

export const chargeReviewInput = z.object({
  leaseId: z.string().min(1).max(128), fiscalYear: z.number().int().min(2000).max(2099),
  version: z.number().int().nonnegative(), status: z.enum(["CHECK","EXTERNAL","HOLD","READY"]),
  payment: z.enum(["UNKNOWN","PAID","CREDIT","GAP"]),
  reference: z.string().trim().max(500), note: z.string().trim().max(2500),
  calledCents: money, adjustmentCents: money,
}).refine(v => (v.calledCents ?? 0) >= 0 && !!(v.note || v.reference)
  && (v.status !== "EXTERNAL" || (!!v.reference && v.adjustmentCents !== null))
  && (v.status !== "READY" || (v.adjustmentCents === null && v.payment === "UNKNOWN" && v.calledCents === null)));

export function isManualReview(details: unknown) {
  return typeof details === "object" && details !== null && "reviewRequired" in details && details.reviewRequired === true;
}

export function reviewBlocked(review?: {status: string} | null) {
  return !!review && review.status !== "READY";
}

export function matchesReviewYear(year:number,start:Date,end:Date) {
  return Number.isInteger(year) && year>=2000 && year<=2099 && start<=end &&
    getParisDateParts(start).year===year && getParisDateParts(end).year===year;
}
