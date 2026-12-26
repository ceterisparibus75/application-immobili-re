import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { cronSecretSchema } from "./env";
import { checkActivity, IDLE_TIMEOUT_MS } from "./session-idle";
import { processDelivery, recentDelivery } from "./webhook-delivery";
import { issuePowensState, consumePowensState } from "./powens-state";
import { isBankDocument } from "./bank-document";
import { getMailRequestRatelimit } from "./rate-limit";

describe("Contrôles de sécurité", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuse les secrets cron trop courts", () => {
    expect(cronSecretSchema.safeParse(" " + "x".repeat(31)).success).toBe(false);
    expect(cronSecretSchema.safeParse("x".repeat(32)).success).toBe(true);
  });

  it("les lectures ne prolongent pas la session et une mise à jour tardive ne la réactive pas", () => {
    const token = { iat: 1 };
    expect(checkActivity(token, false, false, 2000)).toBe(true);
    expect(checkActivity(token, false, true, 1000 + IDLE_TIMEOUT_MS)).toBe(false);
    expect(checkActivity(token, true, false, 2000000)).toBe(true);
    expect(checkActivity(token, false, true, 2500000)).toBe(true);
    expect(checkActivity(token, false, false, 3000000)).toBe(true);
  });

  it("conserve le classement bancaire de la pièce et de ses versions après renommage", () => {
    expect(isBankDocument({ fileName: "document.pdf", bankRestricted: true })).toBe(true);
    expect(isBankDocument({ versions: [{ bankRestricted: true }] })).toBe(true);
  });

  it("limite les envois par adresse et par usage", async () => {
    const limiter = getMailRequestRatelimit();
    for (let i = 0; i < 3; i++) expect((await limiter.limit("reset:x")).success).toBe(true);
    expect((await limiter.limit("reset:x")).success).toBe(false);
    expect((await limiter.limit("signup:x")).success).toBe(true);
  });

  it("Powens lie le jeton à son auteur et le consomme une seule fois", async () => {
    const state = await issuePowensState("u", "conn");
    const { token } = prismaMock.verificationToken.create.mock.calls[0][0].data;
    expect(token).not.toContain(state);
    prismaMock.verificationToken.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
    expect(await consumePowensState("u", "conn")).toBeNull();
    expect(await consumePowensState("u", state)).toBe("conn");
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "powens:u", token, expires: { gt: expect.any(Date) } },
    });
    expect(await consumePowensState("u", state)).toBeNull();
  });

  it("refuse un événement hors fenêtre, absent ou mal daté", () => {
    const now = Date.now();
    expect(recentDelivery(new Date(now).toISOString(), now)).toBe(true);
    for (const date of [undefined, "invalid", new Date(now - 8 * 86400000).toISOString(), new Date(now + 301000).toISOString()]) {
      expect(recentDelivery(date, now)).toBe(false);
    }
  });

  it("acquitte les doublons terminés et libère la réservation en cas de panne", async () => {
    const db = prismaMock.verificationToken;
    const task = vi.fn().mockRejectedValue(new Error("panne"));
    db.createMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    db.findUnique.mockResolvedValue({ identifier: "delivery:done" } as never);
    await processDelivery("gocardless", "1", task);
    expect(task).not.toHaveBeenCalled();
    await expect(processDelivery("docusign", "2", task)).rejects.toThrow("panne");
    expect(db.deleteMany).toHaveBeenCalledOnce();
  });
});
