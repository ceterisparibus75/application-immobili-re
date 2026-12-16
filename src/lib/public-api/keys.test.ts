// @vitest-environment node
import { createHash } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./access-cache", () => ({ invalidateApiAccessCache: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { createAuditLog } from "@/lib/audit";
import { invalidateApiAccessCache } from "./access-cache";
import { apiKeyMatchesHash, generateApiKey, hashApiKey, parseApiKeyPrefix, readBearerKey } from "./keys";
import {
  createApiKeyForSociety,
  listApiKeysForSociety,
  MAX_ACTIVE_API_KEYS_PER_SOCIETY,
  revokeApiKeyForSociety,
} from "./manage-keys";

describe("clés API — génération et vérification", () => {
  it("format mgk_<8 hex>_<43 base64url>, préfixe visible extrait, empreinte SHA-256", () => {
    const { key, prefix, keyHash } = generateApiKey();
    expect(key).toMatch(/^mgk_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
    expect(key.startsWith(`${prefix}_`)).toBe(true);
    expect(parseApiKeyPrefix(key)).toBe(prefix);
    expect(keyHash).toBe(createHash("sha256").update(key).digest("hex"));
    // Le secret (base64url) peut lui-même contenir « _ » : on le découpe après le préfixe.
    expect(keyHash).not.toContain(key.slice(prefix.length + 1));
  });

  it("deux clés générées sont différentes", () => {
    const keys = new Set(Array.from({ length: 50 }, () => generateApiKey().key));
    expect(keys.size).toBe(50);
  });

  it("comparaison d'empreinte : vraie pour la bonne clé, fausse sinon", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(apiKeyMatchesHash(a.key, a.keyHash)).toBe(true);
    expect(apiKeyMatchesHash(b.key, a.keyHash)).toBe(false);
    expect(apiKeyMatchesHash(a.key, "zz")).toBe(false);
    expect(apiKeyMatchesHash(a.key, "")).toBe(false);
  });

  it("préfixe illisible : null", () => {
    expect(parseApiKeyPrefix("mgk_123")).toBeNull();
    expect(parseApiKeyPrefix(`mgk_ABCDEFGH_${"a".repeat(43)}`)).toBeNull();
    expect(parseApiKeyPrefix(`${generateApiKey().key}x`)).toBeNull();
  });

  it("lecture de l'en-tête Authorization : Bearer uniquement", () => {
    expect(readBearerKey("Bearer abc")).toBe("abc");
    expect(readBearerKey("bearer   abc ")).toBe("abc");
    expect(readBearerKey("Basic abc")).toBeNull();
    expect(readBearerKey("Bearer a b")).toBeNull();
    expect(readBearerKey(null)).toBeNull();
  });

  it("hashApiKey est déterministe", () => {
    expect(hashApiKey("x")).toBe(hashApiKey("x"));
  });
});

describe("gestion des clés — la clé n'est jamais stockée en clair", () => {
  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear();
    vi.mocked(invalidateApiAccessCache).mockClear();
    prismaMock.apiKey.count.mockResolvedValue(0 as never);
    prismaMock.apiKey.create.mockImplementation((async (args: { data: { prefix: string } }) => ({ id: "k-1", prefix: args.data.prefix })) as never);
  });

  it("création : seule l'empreinte et le préfixe sont écrits ; la clé est rendue une fois ; journal d'audit sans la clé", async () => {
    const result = await createApiKeyForSociety("soc-1", "  Logiciel comptable  ", "user-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const written = vi.mocked(prismaMock.apiKey.create).mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(written.data).toEqual({
      societyId: "soc-1",
      name: "Logiciel comptable",
      prefix: result.prefix,
      keyHash: hashApiKey(result.key),
      createdById: "user-1",
      readOnly: false,
    });
    const secretPart = result.key.slice(result.prefix.length + 1);
    expect(JSON.stringify(written)).not.toContain(secretPart);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CREATE", entity: "ApiKey", entityId: "k-1", societyId: "soc-1" }));
    expect(JSON.stringify(vi.mocked(createAuditLog).mock.calls)).not.toContain(secretPart);
  });

  it("clé en lecture seule : drapeau écrit et journalisé", async () => {
    const result = await createApiKeyForSociety("soc-1", "Tableau de bord", "user-1", { readOnly: true });
    expect(result.ok).toBe(true);
    const written = vi.mocked(prismaMock.apiKey.create).mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(written.data.readOnly).toBe(true);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ readOnly: true }) }));
  });

  it("nom vide ou trop long : refusé", async () => {
    expect((await createApiKeyForSociety("soc-1", "   ", "user-1")).ok).toBe(false);
    expect((await createApiKeyForSociety("soc-1", "x".repeat(81), "user-1")).ok).toBe(false);
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
  });

  it("limite de clés actives par société", async () => {
    prismaMock.apiKey.count.mockResolvedValue(MAX_ACTIVE_API_KEYS_PER_SOCIETY as never);
    const result = await createApiKeyForSociety("soc-1", "Une de trop", "user-1");
    expect(result).toEqual({ ok: false, message: expect.stringContaining("Limite") });
  });

  it("liste : jamais l'empreinte", async () => {
    prismaMock.apiKey.findMany.mockResolvedValue([
      { id: "k-1", name: "A", prefix: "mgk_aaaaaaaa", createdAt: new Date(), lastUsedAt: null, revokedAt: null, createdBy: { name: "Ana", email: "a@x.fr" } },
    ] as never);
    const list = await listApiKeysForSociety("soc-1");
    const args = vi.mocked(prismaMock.apiKey.findMany).mock.calls[0][0] as { where: unknown; select: Record<string, unknown> };
    expect(args.where).toEqual({ societyId: "soc-1" });
    expect(args.select).not.toHaveProperty("keyHash");
    expect(list[0]).toEqual(expect.objectContaining({ prefix: "mgk_aaaaaaaa", createdBy: "Ana" }));
    expect(list[0]).not.toHaveProperty("keyHash");
  });

  it("révocation : limitée à la société, journalisée", async () => {
    prismaMock.apiKey.findFirst.mockResolvedValue({ id: "k-1", name: "A", prefix: "mgk_aaaaaaaa" } as never);
    prismaMock.apiKey.updateMany.mockResolvedValue({ count: 1 } as never);
    expect(await revokeApiKeyForSociety("soc-1", "k-1", "user-1")).toBe(true);
    expect(prismaMock.apiKey.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "k-1", societyId: "soc-1", revokedAt: null } }));
    expect(prismaMock.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: "k-1", societyId: "soc-1", revokedAt: null },
      data: { revokedAt: expect.any(Date), revokedById: "user-1" },
    });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: "ApiKey", entityId: "k-1", details: expect.objectContaining({ revoked: true }) }));
    // Cache du contrôle d'offre de la société invalidé.
    expect(invalidateApiAccessCache).toHaveBeenCalledWith("soc-1");
  });

  it("révocation d'une clé d'une autre société (ou déjà révoquée) : refusée, rien n'est écrit", async () => {
    prismaMock.apiKey.findFirst.mockResolvedValue(null as never);
    expect(await revokeApiKeyForSociety("soc-1", "k-autre", "user-1")).toBe(false);
    expect(prismaMock.apiKey.updateMany).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
    expect(invalidateApiAccessCache).not.toHaveBeenCalled();
  });
});
