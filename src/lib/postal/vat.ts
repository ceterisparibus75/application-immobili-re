import type Stripe from "stripe";
import { z } from "zod";

// Hypothèse de recette uniquement : service unique fourni depuis La Réunion.
export const payerSchema = z.enum(["PRO_FR", "PRO_RE", "PART_FR", "PART_RE"]);
export type Payer = z.infer<typeof payerSchema>;
export function postalTrial() {
  return (
    process.env.VERCEL_ENV === "preview" &&
    process.env.VERCEL_GIT_COMMIT_REF === "codex/recette-postale"
  );
}
export function postalVat(payer: Payer, cents: number) {
  const metro = payer === "PRO_FR";
  const basisPoints = metro ? 2000 : 850;
  const rate = metro
    ? process.env.POSTAL_TEST_VAT_FR
    : process.env.POSTAL_TEST_VAT_RE;
  if (!rate || !/^txr_[A-Za-z0-9]+$/.test(rate))
    throw Error("Taux Stripe absent");
  const tax = Math.floor((cents * basisPoints + 5000) / 10000);
  return { payer, basisPoints, rate, tax, gross: cents + tax };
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
    postalTrial() &&
    !session.livemode &&
    matches &&
    session.automatic_tax?.enabled === false &&
    session.metadata?.postalPayer === vat.payer &&
    session.metadata?.postalRate === expected.rate &&
    vat.rate === expected.rate &&
    session.total_details?.amount_tax === expected.tax &&
    session.amount_total === expected.gross
  );
}
