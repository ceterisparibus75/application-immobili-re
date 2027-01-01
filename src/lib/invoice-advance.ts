import type { InvoicePdfData } from "./invoice-pdf";
import { roundCents } from "./invoice-rounding";

/** Part déjà versée à la date d’émission sur cette seule facture (BT-113). */
export function invoiceAdvance(data: Pick<InvoicePdfData, "payments" | "issueDate">): number {
  const cutoff = Date.parse(data.issueDate);
  return roundCents(data.payments.reduce(
    (sum, p) => Date.parse(p.paidAt) <= cutoff ? sum + p.amount : sum, 0
  ));
}
