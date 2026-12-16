import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { generateApiKey } from "./keys";
import { invalidateApiAccessCache } from "./access-cache";

/**
 * Gestion des clés API d'une société. Fonctions internes sans contrôle
 * d'accès : l'action serveur appelante a déjà exigé ADMIN_SOCIETE et l'offre
 * Enterprise. Jamais dans un fichier "use server".
 */

export const MAX_ACTIVE_API_KEYS_PER_SOCIETY = 10;

export const apiKeyNameSchema = z
  .string({ required_error: "Le nom de la clé est obligatoire." })
  .trim()
  .min(1, "Le nom de la clé est obligatoire.")
  .max(80, "Le nom de la clé ne doit pas dépasser 80 caractères.");

export type ApiKeySummary = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdBy: string | null;
  /** Lecture seule : toute requête d'écriture est refusée (403). */
  readOnly: boolean;
};

export async function listApiKeysForSociety(societyId: string): Promise<ApiKeySummary[]> {
  const keys = await prisma.apiKey.findMany({
    where: { societyId },
    // Jamais keyHash : l'empreinte ne sort pas de la base.
    select: {
      id: true,
      name: true,
      prefix: true,
      createdAt: true,
      lastUsedAt: true,
      revokedAt: true,
      readOnly: true,
      createdBy: { select: { name: true, email: true } },
    },
    orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
  });
  return keys.map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    revokedAt: k.revokedAt?.toISOString() ?? null,
    createdBy: k.createdBy?.name ?? k.createdBy?.email ?? null,
    readOnly: k.readOnly === true,
  }));
}

export type CreateApiKeyResult =
  | { ok: true; id: string; prefix: string; key: string }
  | { ok: false; message: string };

export async function createApiKeyForSociety(
  societyId: string,
  rawName: unknown,
  userId: string,
  options: { readOnly?: boolean } = {}
): Promise<CreateApiKeyResult> {
  const readOnly = options.readOnly === true;
  const parsedName = apiKeyNameSchema.safeParse(rawName);
  if (!parsedName.success) return { ok: false, message: parsedName.error.errors.map((e) => e.message).join(" ") };

  const active = await prisma.apiKey.count({ where: { societyId, revokedAt: null } });
  if (active >= MAX_ACTIVE_API_KEYS_PER_SOCIETY) {
    return { ok: false, message: `Limite de ${MAX_ACTIVE_API_KEYS_PER_SOCIETY} clés actives atteinte : révoquez une clé avant d'en créer une autre.` };
  }

  const generated = generateApiKey();
  const created = await prisma.apiKey.create({
    data: {
      societyId,
      name: parsedName.data,
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      createdById: userId,
      readOnly,
    },
    select: { id: true, prefix: true },
  });

  await createAuditLog({
    societyId,
    userId,
    action: "CREATE",
    entity: "ApiKey",
    entityId: created.id,
    details: { name: parsedName.data, prefix: created.prefix, readOnly },
  });

  return { ok: true, id: created.id, prefix: created.prefix, key: generated.key };
}

export async function revokeApiKeyForSociety(societyId: string, apiKeyId: string, userId: string): Promise<boolean> {
  const existing = await prisma.apiKey.findFirst({
    where: { id: apiKeyId, societyId, revokedAt: null },
    select: { id: true, name: true, prefix: true },
  });
  if (!existing) return false;

  const result = await prisma.apiKey.updateMany({
    where: { id: apiKeyId, societyId, revokedAt: null },
    data: { revokedAt: new Date(), revokedById: userId },
  });
  if (result.count === 0) return false;
  // Révocation : le contrôle d'offre mis en cache pour la société est oublié
  // (la clé elle-même n'est jamais en cache : elle est refusée dès maintenant).
  await invalidateApiAccessCache(societyId);

  await createAuditLog({
    societyId,
    userId,
    action: "UPDATE",
    entity: "ApiKey",
    entityId: apiKeyId,
    details: { revoked: true, name: existing.name, prefix: existing.prefix },
  });
  return true;
}
