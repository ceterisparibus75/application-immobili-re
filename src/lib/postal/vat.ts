import type Stripe from "stripe";
import { z } from "zod";

// Service postal unique fourni depuis La Réunion.
export const payerSchema = z.enum(["PRO_FR", "PRO_RE", "PART_FR", "PART_RE"]);
export type Payer = z.infer<typeof payerSchema>;
export function postalLive() {
  return process.env.VERCEL_ENV === "production";
}
export function manualPostalTax() {
  return postalLive() || postalTrial();
}
function postalTrial() {
  return (
    process.env.VERCEL_ENV === "preview" &&
    process.env.VERCEL_GIT_COMMIT_REF === "codex/recette-postale"
  );
}
export function postalVat(payer: Payer, cents: number) {
  const metro = payer === "PRO_FR";
  const basisPoints = metro ? 2000 : 850;
  const rate = postalLive()
    ? metro
      ? process.env.POSTAL_VAT_FR
      : process.env.POSTAL_VAT_RE
    : metro
      ? process.env.POSTAL_TEST_VAT_FR
      : process.env.POSTAL_TEST_VAT_RE;
  if (!rate || !/^txr_[A-Za-z0-9]+$/.test(rate))
    throw Error("Taux Stripe absent");
  const tax = Math.floor((cents * basisPoints + 5000) / 10000);
  return { payer, basisPoints, rate, tax, gross: cents + tax };
}
export function postalTaxReady() {
  if (!manualPostalTax()) return true;
  try {
    return postalVat("PRO_FR", 100).rate !== postalVat("PRO_RE", 100).rate;
  } catch {
    return false;
  }
}
export function storedVat(addresses: unknown) {
  return (addresses as { vat?: ReturnType<typeof postalVat> } | null)?.vat;
}
export function verifyPostalVat(
  session: Stripe.Checkout.Session,
  vat: ReturnType<typeof postalVat>,
  cents: number,
) {
  const address = session.customer_details?.address;
  const zip = address?.postal_code?.trim() ?? "";
  const matches = vat.payer.endsWith("_RE")
    ? ["RE", "FR"].includes(address?.country ?? "") && /^974\d{2}$/.test(zip)
    : address?.country === "FR" && /^(?:0[1-9]|[1-8]\d|9[0-5])\d{3}$/.test(zip);
  const expected = postalVat(payerSchema.parse(vat.payer), cents);
  return (
    manualPostalTax() &&
    session.livemode === postalLive() &&
    vat.basisPoints === expected.basisPoints &&
    vat.tax === expected.tax &&
    vat.gross === expected.gross &&
    matches &&
    session.automatic_tax?.enabled === false &&
    session.metadata?.postalPayer === vat.payer &&
    session.metadata?.postalRate === expected.rate &&
    vat.rate === expected.rate &&
    session.total_details?.amount_tax === expected.tax &&
    session.amount_total === expected.gross
  );
}

export function validPostalCheckout(
  session: Stripe.Checkout.Session,
  id: string,
  cents: number,
  vat: ReturnType<typeof postalVat> | undefined,
) {
  if (!manualPostalTax()) return !vat;
  if (!vat || !postalTaxReady()) return false;
  const expected = postalVat(payerSchema.parse(vat.payer), cents);
  return (
    session.livemode === postalLive() &&
    session.currency === "eur" &&
    session.mode === "payment" &&
    session.automatic_tax?.enabled === false &&
    session.metadata?.postalId === id &&
    session.metadata.postalRate === expected.rate &&
    session.metadata.postalPayer === vat.payer &&
    vat.rate === expected.rate &&
    vat.gross === expected.gross &&
    vat.tax === expected.tax &&
    vat.basisPoints === expected.basisPoints &&
    session.amount_subtotal === cents &&
    session.amount_total === expected.gross &&
    session.total_details?.amount_tax === expected.tax
  );
}
