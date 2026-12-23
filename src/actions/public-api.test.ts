import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("dns", () => {
  const lookup = (host: string, _opts: unknown, cb: (err: Error | null, addrs?: Array<{ address: string; family: number }>) => void) => {
    if (host === "hooks.exemple.fr") cb(null, [{ address: "93.184.216.34", family: 4 }]);
    else if (host === "interne.exemple.fr") cb(null, [{ address: "192.168.1.10", family: 4 }]);
    else cb(new Error("ENOTFOUND"));
  };
  return { lookup, default: { lookup } };
});

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { UserRole } from "@/generated/prisma/client";
import { checkApiAccess } from "@/lib/plan-limits";
import { hashApiKey } from "@/lib/public-api/keys";
import { createAuditLog } from "@/lib/audit";
import { createApiKey, createWebhook, deleteWebhook, getPublicApiOverview, revokeApiKey, setWebhookActive } from "./public-api";

const SOC = "society-1";

beforeEach(() => {
  vi.mocked(checkApiAccess).mockReset();
  vi.mocked(checkApiAccess).mockResolvedValue({ allowed: true });
  prismaMock.apiKey.count.mockResolvedValue(0 as never);
  prismaMock.apiKey.create.mockImplementation((async (args: { data: { prefix: string } }) => ({ id: "k-1", prefix: args.data.prefix })) as never);
});

describe("actions Clés API et webhooks — rôle administrateur", () => {
  it("non authentifié : refusé", async () => {
    mockUnauthenticated();
    const result = await createApiKey(SOC, "Clé");
    expect(result.success).toBe(false);
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
  });

  it.each([UserRole.GESTIONNAIRE, UserRole.COMPTABLE, UserRole.LECTURE])("rôle %s : refusé partout", async (role) => {
    mockAuthSession(role, SOC);
    expect((await createApiKey(SOC, "Clé")).success).toBe(false);
    expect((await revokeApiKey(SOC, "k-1")).success).toBe(false);
    expect((await createWebhook(SOC, { url: "https://hooks.exemple.fr/x", events: ["lease.created"] })).success).toBe(false);
    expect((await deleteWebhook(SOC, "wh-1")).success).toBe(false);
    expect((await setWebhookActive(SOC, "wh-1", true)).success).toBe(false);
    expect((await setWebhookActive(SOC, "wh-1", false)).success).toBe(false);
    expect((await getPublicApiOverview(SOC)).success).toBe(false);
    expect(prismaMock.webhook.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
    expect(prismaMock.webhook.create).not.toHaveBeenCalled();
  });
});

describe("createApiKey", () => {
  it("ADMIN_SOCIETE sous Enterprise : clé rendue une fois, seule l'empreinte est stockée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    const result = await createApiKey(SOC, "Logiciel comptable");
    expect(result.success).toBe(true);
    const key = result.data!.key;
    const written = vi.mocked(prismaMock.apiKey.create).mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(written.data.keyHash).toBe(hashApiKey(key));
    expect(Object.values(written.data)).not.toContain(key);
    expect(checkApiAccess).toHaveBeenCalledWith(SOC);
  });

  it("société hors Enterprise : refus avec message clair, aucune clé créée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    vi.mocked(checkApiAccess).mockResolvedValue({ allowed: false, code: "PLAN_REQUIRED", message: "L'API publique est réservée à l'offre Enterprise." });
    const result = await createApiKey(SOC, "Clé");
    expect(result).toEqual({ success: false, error: expect.stringContaining("Enterprise") });
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
  });
});

describe("revokeApiKey", () => {
  it("reste possible hors Enterprise (couper un accès doit toujours marcher)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    vi.mocked(checkApiAccess).mockResolvedValue({ allowed: false, code: "PLAN_REQUIRED", message: "x" });
    prismaMock.apiKey.findFirst.mockResolvedValue({ id: "k-1", name: "A", prefix: "mgk_aaaaaaaa" } as never);
    prismaMock.apiKey.updateMany.mockResolvedValue({ count: 1 } as never);
    expect((await revokeApiKey(SOC, "k-1")).success).toBe(true);
  });

  it("clé d'une autre société : introuvable", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    prismaMock.apiKey.findFirst.mockResolvedValue(null as never);
    expect(await revokeApiKey(SOC, "k-autre")).toEqual({ success: false, error: "Clé introuvable ou déjà révoquée." });
  });
});

describe("createWebhook", () => {
  beforeEach(() => {
    prismaMock.webhook.count.mockResolvedValue(0 as never);
    prismaMock.webhook.create.mockImplementation((async (args: { data: Record<string, unknown> }) => ({
      id: "wh-1", url: args.data.url, events: args.data.events, isActive: true, createdAt: new Date(),
    })) as never);
  });

  it("URL publique : créé, secret rendu une fois, auteur enregistré", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    const result = await createWebhook(SOC, { url: "https://hooks.exemple.fr/x", events: ["tenant.created"] });
    expect(result.success).toBe(true);
    expect(result.data!.secret).toMatch(/^whsec_/);
    const written = vi.mocked(prismaMock.webhook.create).mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(written.data).toEqual(expect.objectContaining({ societyId: SOC, createdById: "user-1", apiKeyId: null }));
    expect(written.data.secretEncrypted).not.toBe(result.data!.secret);
  });

  it("URL qui résout vers une adresse privée : refusée (SSRF)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    const result = await createWebhook(SOC, { url: "https://interne.exemple.fr/x", events: ["tenant.created"] });
    expect(result).toEqual({ success: false, error: expect.stringContaining("interne ou privée") });
    expect(prismaMock.webhook.create).not.toHaveBeenCalled();
  });
});

describe("deleteWebhook", () => {
  it("webhook d'une autre société : introuvable, rien n'est supprimé", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC, { parametres: ["delete"] });
    prismaMock.webhook.findFirst.mockResolvedValue(null as never);
    expect(await deleteWebhook(SOC, "wh-autre")).toEqual({ success: false, error: "Webhook introuvable." });
    expect(prismaMock.webhook.deleteMany).not.toHaveBeenCalled();
  });
});

describe("getPublicApiOverview", () => {
  it("lit uniquement les données de la société, sans secret ni empreinte", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    prismaMock.apiKey.findMany.mockResolvedValue([] as never);
    prismaMock.webhook.findMany.mockResolvedValue([
      { id: "wh-1", url: "https://hooks.exemple.fr/x", events: ["tenant.created"], isActive: true, createdAt: new Date(), apiKeyId: "k-1" },
    ] as never);
    prismaMock.webhookDelivery.findMany.mockResolvedValue([] as never);
    const result = await getPublicApiOverview(SOC);
    expect(result.success).toBe(true);
    expect(result.data!.webhooks[0].via).toBe("api");
    const webhookArgs = vi.mocked(prismaMock.webhook.findMany).mock.calls[0][0] as { where: unknown; select: Record<string, unknown> };
    expect(webhookArgs.where).toEqual({ societyId: SOC });
    expect(webhookArgs.select).not.toHaveProperty("secretEncrypted");
    const deliveryArgs = vi.mocked(prismaMock.webhookDelivery.findMany).mock.calls[0][0] as { where: unknown };
    expect(deliveryArgs.where).toEqual({ societyId: SOC });
  });
});

describe("createApiKey — lecture seule", () => {
  it("case « Lecture seule » cochée : clé créée en lecture seule", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    const result = await createApiKey(SOC, "Tableau de bord", { readOnly: true });
    expect(result.success).toBe(true);
    const written = vi.mocked(prismaMock.apiKey.create).mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(written.data.readOnly).toBe(true);
  });

  it("par défaut : lecture et écriture", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    await createApiKey(SOC, "Logiciel comptable");
    const written = vi.mocked(prismaMock.apiKey.create).mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(written.data.readOnly).toBe(false);
  });
});

describe("setWebhookActive — bouton activer / désactiver", () => {
  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.webhook.findFirst.mockResolvedValue({
      id: "wh-1", url: "https://hooks.exemple.fr/x", isActive: false, consecutiveFailures: 15, disabledReason: "AUTO_FAILURES",
    } as never);
    prismaMock.webhook.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("réactivation : compteur d'échecs remis à zéro, motif effacé, journalisée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    const result = await setWebhookActive(SOC, "wh-1", true);
    expect(result.success).toBe(true);
    expect(prismaMock.webhook.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "wh-1", societyId: SOC } }));
    expect(prismaMock.webhook.updateMany).toHaveBeenCalledWith({
      where: { id: "wh-1", societyId: SOC },
      data: { isActive: true, consecutiveFailures: 0, disabledAt: null, disabledReason: null },
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "Webhook", entityId: "wh-1", details: expect.objectContaining({ active: true, failuresReset: 15 }) })
    );
  });

  it("désactivation manuelle : datée, motif MANUAL", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    prismaMock.webhook.findFirst.mockResolvedValue({ id: "wh-1", url: "https://hooks.exemple.fr/x", isActive: true, consecutiveFailures: 0, disabledReason: null } as never);
    const result = await setWebhookActive(SOC, "wh-1", false);
    expect(result.success).toBe(true);
    expect(prismaMock.webhook.updateMany).toHaveBeenCalledWith({
      where: { id: "wh-1", societyId: SOC },
      data: { isActive: false, disabledAt: expect.any(Date), disabledReason: "MANUAL" },
    });
  });

  it("webhook d'une autre société : introuvable, rien n'est modifié", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    prismaMock.webhook.findFirst.mockResolvedValue(null as never);
    const result = await setWebhookActive(SOC, "wh-autre", true);
    expect(result).toEqual({ success: false, error: "Webhook introuvable." });
    expect(prismaMock.webhook.updateMany).not.toHaveBeenCalled();
  });

  it("réactivation hors Enterprise : refusée ; désactivation toujours possible", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    vi.mocked(checkApiAccess).mockResolvedValue({ allowed: false, code: "PLAN_REQUIRED", message: "L'API publique est réservée à l'offre Enterprise." });
    expect((await setWebhookActive(SOC, "wh-1", true)).success).toBe(false);
    expect(prismaMock.webhook.updateMany).not.toHaveBeenCalled();
    expect((await setWebhookActive(SOC, "wh-1", false)).success).toBe(true);
  });

  it("aperçu : état, compteur et motif de désactivation renvoyés à l'écran", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOC);
    prismaMock.apiKey.findMany.mockResolvedValue([] as never);
    prismaMock.webhook.findMany.mockResolvedValue([
      {
        id: "wh-1", url: "https://hooks.exemple.fr/x", events: ["invoice.paid"], isActive: false, createdAt: new Date(), apiKeyId: null,
        consecutiveFailures: 15, disabledAt: new Date("2026-12-18T09:00:00Z"), disabledReason: "AUTO_FAILURES",
      },
    ] as never);
    prismaMock.webhookDelivery.findMany.mockResolvedValue([] as never);
    const result = await getPublicApiOverview(SOC);
    expect(result.data!.webhooks[0]).toEqual(
      expect.objectContaining({ isActive: false, consecutiveFailures: 15, disabledAt: "2026-12-18T09:00:00.000Z", disabledReason: "AUTO_FAILURES" })
    );
  });
});
