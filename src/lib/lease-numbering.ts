// Attribution atomique des numéros de bail (17/12/2026).
//
// Compteur par société et par année : colonnes "Society"."nextLeaseNumber"
// (dernier numéro attribué) et "leaseNumberYear". L'attribution est une seule
// instruction SQL :
//   UPDATE "Society" SET "nextLeaseNumber" = CASE année identique → +1 sinon 1 …
//   RETURNING "nextLeaseNumber", "leasePrefix", "name"
// exécutée DANS la transaction qui crée le bail (`createLeaseInTransaction`,
// `src/lib/lease-creation.ts`, seul point d'attribution). La ligne de la
// société reste verrouillée jusqu'au commit : une création simultanée attend,
// puis PostgreSQL réévalue le CASE sur la ligne à jour (numéros distincts et
// consécutifs) ; une création annulée rend son numéro. Jamais de
// lecture-puis-écriture. Au changement d'année, le compteur repart à 1.
//
// Le préfixe est lu dans la même instruction : `leasePrefix`, sinon le préfixe
// dérivé du nom (`deriveLeasePrefix`), sinon « BAIL ». Changer le préfixe en
// cours d'année ne remet pas le compteur à zéro. L'unicité reste garantie par
// l'index unique ("societyId", "leaseNumber").

import { Prisma } from "@/generated/prisma/client";
import { effectiveLeasePrefix, formatLeaseNumber } from "@/lib/lease-prefix";

/** Requête d'attribution (exportée pour les tests). Paramétrée, sans concaténation. */
export function buildLeaseNumberAllocationQuery(societyId: string, year: number): Prisma.Sql {
  return Prisma.sql`
    UPDATE "Society"
    SET "nextLeaseNumber" = CASE
          WHEN "leaseNumberYear" = ${year}::int THEN COALESCE("nextLeaseNumber", 0) + 1
          ELSE 1
        END,
        "leaseNumberYear" = ${year}::int,
        "updatedAt" = now()
    WHERE "id" = ${societyId}
    RETURNING "nextLeaseNumber" AS "value", "leasePrefix" AS "leasePrefix", "name" AS "name"
  `;
}

/**
 * Attribue le prochain numéro de bail de la société. À appeler uniquement dans
 * la transaction qui crée le bail, juste avant la création (le verrou de la
 * ligne "Society" dure jusqu'au commit).
 */
export async function allocateLeaseNumber(
  tx: Prisma.TransactionClient,
  societyId: string,
  now: Date = new Date(),
): Promise<string> {
  const year = now.getFullYear();
  const rows = await tx.$queryRaw<Array<{ value: number; leasePrefix: string | null; name: string | null }>>(
    buildLeaseNumberAllocationQuery(societyId, year),
  );
  if (!rows || rows.length === 0) throw new Error("Société introuvable pour la numérotation des baux");
  const { value, leasePrefix, name } = rows[0];
  return formatLeaseNumber(effectiveLeasePrefix(leasePrefix, name), year, Number(value));
}
