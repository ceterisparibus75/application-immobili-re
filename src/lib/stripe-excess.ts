/**
 * Trop-perçus des paiements en ligne Stripe Connect (audit A299, 16/12/2026).
 *
 * Un paiement par carte qui dépasse le reste dû (ou arrive sur une facture qui ne
 * se règle pas) est inscrit au crédit du locataire par une reprise
 * `source: "STRIPE_TROP_PERCU"`. Sa note porte le marqueur de la facture, ce qui
 * permet au rejet d'un prélèvement de signaler qu'un crédit carte attend d'être
 * imputé sur cette facture. Module pur.
 */

export const STRIPE_EXCESS_SOURCE = "STRIPE_TROP_PERCU";

/** Marqueur de la facture d'origine dans la note de la reprise. */
export function stripeExcessInvoiceMarker(invoiceId: string): string {
  return `[facture ${invoiceId}]`;
}

/** Libellé des reprises (forme historique, avant le marqueur). */
export function stripeExcessLabel(invoiceNumber: string | null, invoiceId: string): string {
  return `Trop-perçu paiement en ligne — facture ${invoiceNumber ?? invoiceId}`;
}
