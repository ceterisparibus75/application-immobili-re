// @vitest-environment node
import { createHmac } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: process.env }));
const afterMock = vi.hoisted(() => ({ tasks: [] as Array<() => Promise<unknown>> }));
vi.mock("@/lib/after-response", () => ({
  runAfterResponse: (_label: string, task: () => Promise<unknown>) => afterMock.tasks.push(task),
}));

const notifyMock = vi.hoisted(() => ({ notifyWebhookDisabled: vi.fn(async () => undefined) }));
vi.mock("./notify", () => notifyMock);

import { prismaMock } from "@/test/mocks/prisma";
import { encrypt } from "@/lib/encryption";
import {
  deliverWebhook,
  emitWebhookEvent,
  emitWebhookEvents,
  postWebhook,
  recordWebhookFailure,
  MAX_ATTEMPTS,
  nextRetryDelayMs,
  processDueWebhookDeliveries,
  purgeOldWebhookDeliveries,
  signWebhookPayload,
  type WebhookPoster,
} from "./delivery";
import { WEBHOOK_DISABLE_THRESHOLD } from "./events";

const SECRET = "whsec_test";

function delivery(overrides: Record<string, unknown> = {}) {
  return {
    id: "del-1",
    event: "building.created",
    payload: { id: "evt_1", type: "building.created", createdAt: "2026-12-17T00:00:00.000Z", data: { id: "b-1" } },
    attempts: 0,
    societyId: "soc-a",
    webhook: { id: "wh-1", societyId: "soc-a", url: "https://hooks.exemple.fr/x", isActive: true, secretEncrypted: encrypt(SECRET), consecutiveFailures: 0 },
    ...overrides,
  };
}

beforeEach(() => {
  afterMock.tasks.length = 0;
  prismaMock.webhookDelivery.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.webhookDelivery.findUnique.mockResolvedValue(delivery() as never);
  prismaMock.webhookDelivery.update.mockResolvedValue({} as never);
  prismaMock.webhook.update.mockResolvedValue({ consecutiveFailures: 1, isActive: true } as never);
  prismaMock.webhook.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.webhookDelivery.updateMany.mockResolvedValue({ count: 1 } as never);
  notifyMock.notifyWebhookDisabled.mockClear();
});

describe("signature", () => {
  it("HMAC-SHA256 hexadécimal de « <t>.<corps> »", () => {
    const expected = createHmac("sha256", SECRET).update("1700000000.{\"a\":1}").digest("hex");
    expect(signWebhookPayload(SECRET, 1700000000, "{\"a\":1}")).toBe(expected);
  });

  it("recul croissant des nouveaux essais", () => {
    expect([1, 2, 3, 4, 5].map(nextRetryDelayMs)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 43_200_000]);
  });
});

describe("postWebhook — aucune requête vers une URL non conforme", () => {
  it.each(["http://hooks.exemple.fr/x", "https://localhost/x", "https://169.254.169.254/latest/meta-data/", "https://10.0.0.1/x"])(
    "%s : rejetée avant toute connexion",
    async (url) => {
      await expect(postWebhook(url, "{}", {})).rejects.toThrow();
    }
  );
});

describe("deliverWebhook", () => {
  it("envoie le corps signé avec les en-têtes attendus ; 2xx → SUCCEEDED", async () => {
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 204 }));
    expect(await deliverWebhook("del-1", poster)).toBe("succeeded");
    const [url, body, headers] = poster.mock.calls[0];
    expect(url).toBe("https://hooks.exemple.fr/x");
    expect(JSON.parse(body)).toEqual(delivery().payload);
    expect(headers["X-MyGestia-Event"]).toBe("building.created");
    expect(headers["X-MyGestia-Delivery"]).toBe("del-1");
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers["X-MyGestia-Signature"])!;
    expect(v1).toBe(signWebhookPayload(SECRET, Number(t), body));
    expect(prismaMock.webhookDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SUCCEEDED", attempts: 1, responseStatus: 204 }) })
    );
  });

  it("prise en charge atomique : déjà prise ou pas encore due → aucun envoi", async () => {
    prismaMock.webhookDelivery.updateMany.mockResolvedValue({ count: 0 } as never);
    const poster = vi.fn<WebhookPoster>();
    expect(await deliverWebhook("del-1", poster)).toBe("skipped");
    expect(poster).not.toHaveBeenCalled();
  });

  it("réponse 500 : nouvel essai programmé", async () => {
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 500 }));
    expect(await deliverWebhook("del-1", poster)).toBe("retry");
    expect(prismaMock.webhookDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PENDING", attempts: 1, lastError: "Réponse HTTP 500", nextAttemptAt: expect.any(Date) }) })
    );
  });

  it("redirection 302 : échec (jamais suivie)", async () => {
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 302 }));
    expect(await deliverWebhook("del-1", poster)).toBe("retry");
  });

  it("erreur réseau ou adresse interne refusée : nouvel essai, message conservé", async () => {
    const poster = vi.fn<WebhookPoster>(async () => { throw new Error("Adresse de destination interne ou privée refusée"); });
    expect(await deliverWebhook("del-1", poster)).toBe("retry");
    expect(prismaMock.webhookDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastError: "Adresse de destination interne ou privée refusée" }) })
    );
  });

  it(`après ${MAX_ATTEMPTS} essais : FAILED, plus de nouvel essai`, async () => {
    prismaMock.webhookDelivery.findUnique.mockResolvedValue(delivery({ attempts: MAX_ATTEMPTS - 1 }) as never);
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 503 }));
    expect(await deliverWebhook("del-1", poster)).toBe("failed");
    expect(prismaMock.webhookDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", nextAttemptAt: null, attempts: MAX_ATTEMPTS }) })
    );
  });

  it("webhook désactivé ou d'une autre société : abandon sans envoi", async () => {
    const poster = vi.fn<WebhookPoster>();
    prismaMock.webhookDelivery.findUnique.mockResolvedValue(delivery({ webhook: { ...delivery().webhook, isActive: false } }) as never);
    expect(await deliverWebhook("del-1", poster)).toBe("failed");
    prismaMock.webhookDelivery.findUnique.mockResolvedValue(delivery({ webhook: { ...delivery().webhook, societyId: "soc-b" } }) as never);
    expect(await deliverWebhook("del-1", poster)).toBe("failed");
    expect(poster).not.toHaveBeenCalled();
  });
});

describe("emitWebhookEvent", () => {
  it("crée une livraison par webhook actif abonné de la société, puis l'envoie après la réponse", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([{ id: "wh-1" }, { id: "wh-2" }] as never);
    prismaMock.webhookDelivery.createManyAndReturn.mockResolvedValue([{ id: "del-1" }, { id: "del-2" }] as never);
    await emitWebhookEvent("soc-a", "building.created", () => ({ id: "b-1" }));
    expect(prismaMock.webhook.findMany).toHaveBeenCalledWith({
      where: { societyId: "soc-a", isActive: true, events: { has: "building.created" }, society: { isDemo: false } },
      select: { id: true },
    });
    const args = vi.mocked(prismaMock.webhookDelivery.createManyAndReturn).mock.calls[0][0] as unknown as { data: Array<Record<string, unknown>> };
    expect(args.data).toHaveLength(2);
    expect(args.data.every((d) => d.societyId === "soc-a" && d.event === "building.created")).toBe(true);
    expect(new Set(args.data.map((d) => d.eventId)).size).toBe(1);
    expect(afterMock.tasks).toHaveLength(1);
  });

  it("aucun webhook abonné : rien n'est créé", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([] as never);
    await emitWebhookEvent("soc-a", "tenant.created", () => ({ id: "t-1" }));
    expect(prismaMock.webhookDelivery.createManyAndReturn).not.toHaveBeenCalled();
  });

  it("sans abonné, la ressource n'est même pas sérialisée", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([] as never);
    const build = vi.fn(() => ({ id: "t-1" }));
    await emitWebhookEvent("soc-a", "tenant.updated", build);
    expect(build).not.toHaveBeenCalled();
  });

  it("une sérialisation qui échoue ne remonte pas à l'action métier", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([{ id: "wh-1" }] as never);
    await expect(
      emitWebhookEvent("soc-a", "lease.created", () => { throw new TypeError("champ manquant"); })
    ).resolves.toBeUndefined();
    expect(prismaMock.webhookDelivery.createManyAndReturn).not.toHaveBeenCalled();
  });

  it("une erreur ne remonte jamais à l'action métier", async () => {
    prismaMock.webhook.findMany.mockRejectedValue(new Error("base indisponible"));
    await expect(emitWebhookEvent("soc-a", "lease.created", () => ({ id: "l-1" }))).resolves.toBeUndefined();
  });
});

describe("emitWebhookEvents — plusieurs ressources", () => {
  it("un événement (identifiant distinct) par ressource et par webhook", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([{ id: "wh-1" }, { id: "wh-2" }] as never);
    prismaMock.webhookDelivery.createManyAndReturn.mockResolvedValue([{ id: "d1" }, { id: "d2" }, { id: "d3" }, { id: "d4" }] as never);
    await emitWebhookEvents("soc-a", "invoice.overdue", () => [{ id: "i-1" }, { id: "i-2" }]);
    const args = vi.mocked(prismaMock.webhookDelivery.createManyAndReturn).mock.calls[0][0] as unknown as {
      data: Array<{ eventId: string; webhookId: string; payload: { data: { id: string }; type: string } }>;
    };
    expect(args.data).toHaveLength(4);
    expect(new Set(args.data.map((d) => d.eventId)).size).toBe(2);
    expect(args.data.filter((d) => d.payload.data.id === "i-1").map((d) => d.webhookId).sort()).toEqual(["wh-1", "wh-2"]);
    expect(args.data.every((d) => d.payload.type === "invoice.overdue")).toBe(true);
  });

  it("aucune ressource retenue (ex. quittance filtrée) : aucune livraison", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([{ id: "wh-1" }] as never);
    await emitWebhookEvents("soc-a", "invoice.paid", () => []);
    expect(prismaMock.webhookDelivery.createManyAndReturn).not.toHaveBeenCalled();
  });

  it("société de démonstration : écartée par la requête des abonnés", async () => {
    prismaMock.webhook.findMany.mockResolvedValue([] as never);
    await emitWebhookEvents("soc-demo", "payment.received", () => [{ id: "p-1" }]);
    expect(prismaMock.webhook.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ society: { isDemo: false } }) })
    );
  });
});

describe(`désactivation automatique après ${WEBHOOK_DISABLE_THRESHOLD} échecs d'affilée`, () => {
  it("chaque échec est compté ; sous le seuil, nouvel essai ordinaire", async () => {
    prismaMock.webhook.update.mockResolvedValue({ consecutiveFailures: WEBHOOK_DISABLE_THRESHOLD - 1, isActive: true } as never);
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 500 }));
    expect(await deliverWebhook("del-1", poster)).toBe("retry");
    expect(prismaMock.webhook.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "wh-1" }, data: { consecutiveFailures: { increment: 1 } } })
    );
    expect(prismaMock.webhook.updateMany).not.toHaveBeenCalled();
    expect(notifyMock.notifyWebhookDisabled).not.toHaveBeenCalled();
  });

  it("au seuil : webhook désactivé, livraisons en attente abandonnées, administrateurs prévenus", async () => {
    prismaMock.webhook.update.mockResolvedValue({ consecutiveFailures: WEBHOOK_DISABLE_THRESHOLD, isActive: true } as never);
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 503 }));
    expect(await deliverWebhook("del-1", poster)).toBe("failed");
    expect(prismaMock.webhook.updateMany).toHaveBeenCalledWith({
      where: { id: "wh-1", societyId: "soc-a", isActive: true },
      data: { isActive: false, disabledAt: expect.any(Date), disabledReason: "AUTO_FAILURES" },
    });
    expect(prismaMock.webhookDelivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { webhookId: "wh-1", societyId: "soc-a", status: "PENDING" }, data: expect.objectContaining({ status: "FAILED" }) })
    );
    expect(notifyMock.notifyWebhookDisabled).toHaveBeenCalledWith(
      expect.objectContaining({ societyId: "soc-a", webhookId: "wh-1", failures: WEBHOOK_DISABLE_THRESHOLD, lastError: "Réponse HTTP 503" })
    );
    expect(prismaMock.webhookDelivery.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", nextAttemptAt: null }) })
    );
  });

  it("déjà désactivé par un autre processus : aucune seconde notification", async () => {
    prismaMock.webhook.update.mockResolvedValue({ consecutiveFailures: WEBHOOK_DISABLE_THRESHOLD + 1, isActive: true } as never);
    prismaMock.webhook.updateMany.mockResolvedValue({ count: 0 } as never);
    expect(await recordWebhookFailure("wh-1", "soc-a", "https://hooks.exemple.fr/x", "Réponse HTTP 500")).toBe(false);
    expect(notifyMock.notifyWebhookDisabled).not.toHaveBeenCalled();
  });

  it("un succès remet le compteur à zéro", async () => {
    prismaMock.webhookDelivery.findUnique.mockResolvedValue(delivery({ webhook: { ...delivery().webhook, consecutiveFailures: 7 } }) as never);
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 200 }));
    expect(await deliverWebhook("del-1", poster)).toBe("succeeded");
    expect(prismaMock.webhook.updateMany).toHaveBeenCalledWith({ where: { id: "wh-1", societyId: "soc-a" }, data: { consecutiveFailures: 0 } });
  });

  it("succès sans échec en cours : aucune écriture inutile", async () => {
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 200 }));
    await deliverWebhook("del-1", poster);
    expect(prismaMock.webhook.updateMany).not.toHaveBeenCalled();
  });

  it("une erreur du compteur ne bloque pas la livraison", async () => {
    prismaMock.webhook.update.mockRejectedValue(new Error("base indisponible"));
    const poster = vi.fn<WebhookPoster>(async () => ({ status: 500 }));
    expect(await deliverWebhook("del-1", poster)).toBe("retry");
  });
});

describe("tâche planifiée", () => {
  it("traite les livraisons dues et en fait le bilan", async () => {
    prismaMock.webhookDelivery.findMany.mockResolvedValue([{ id: "del-1" }, { id: "del-2" }] as never);
    const poster = vi.fn<WebhookPoster>().mockResolvedValueOnce({ status: 200 }).mockResolvedValueOnce({ status: 500 });
    const summary = await processDueWebhookDeliveries({ poster });
    expect(summary).toEqual({ processed: 2, succeeded: 1, retry: 1, failed: 0, skipped: 0 });
    // Société de démonstration exclue de la tâche planifiée (A264).
    expect(prismaMock.webhookDelivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ society: { isDemo: false } }) }),
    );
  });

  it("purge les livraisons terminées de plus de 30 jours", async () => {
    prismaMock.webhookDelivery.deleteMany.mockResolvedValue({ count: 3 } as never);
    const now = new Date("2026-12-31T00:00:00Z");
    expect(await purgeOldWebhookDeliveries(now)).toBe(3);
    expect(prismaMock.webhookDelivery.deleteMany).toHaveBeenCalledWith({
      where: { status: { in: ["SUCCEEDED", "FAILED"] }, createdAt: { lt: new Date("2026-12-01T00:00:00Z") } },
    });
  });
});
