import { timingSafeEqual } from "node:crypto";

/** Chaque service fournit son propre secret. Les sondes imposent le schéma Bearer. */
export function matchesTechnicalToken(
  header: string | null | undefined,
  secret: string | undefined,
  scheme: "bearer" | "bearer-or-raw",
): boolean {
  if (!header || !secret?.trim()) return false;
  const bearer = header.startsWith("Bearer ");
  if (!bearer && scheme === "bearer") return false;
  const given = Buffer.from(bearer ? header.slice(7) : header);
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
