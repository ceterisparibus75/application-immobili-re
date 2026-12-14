import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/**
 * Signature HMAC-SHA256 (clé AUTH_SECRET) d'une liste de valeurs, séparées
 * par un caractère nul pour éviter les collisions de concaténation.
 * `purpose` cloisonne les usages (une signature TUS ne vaut pas pour un autre usage).
 */
export function signValues(purpose: string, ...values: string[]): string {
  return createHmac("sha256", env.AUTH_SECRET)
    .update([purpose, ...values].join("\u0000"))
    .digest("hex");
}

/** Comparaison en temps constant de deux chaînes. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifySignedValues(
  signature: string | null | undefined,
  purpose: string,
  ...values: string[]
): boolean {
  return safeEqual(signature, signValues(purpose, ...values));
}
