// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cronOk: true,
  process: vi.fn(),
  purge: vi.fn(),
}));
vi.mock("@/lib/cron-auth", () => ({ verifyCronSecret: () => mocks.cronOk }));
vi.mock("@/lib/webhooks/delivery", () => ({
  processDueWebhookDeliveries: mocks.process,
  purgeOldWebhookDeliveries: mocks.purge,
}));

import { GET } from "./route";

const req = () => new Request("https://app.test/api/cron/webhook-deliveries", { headers: { authorization: "Bearer x" } });

beforeEach(() => {
  mocks.cronOk = true;
  mocks.process.mockReset().mockResolvedValue({ processed: 2, succeeded: 1, retry: 1, failed: 0, skipped: 0 });
  mocks.purge.mockReset().mockResolvedValue(4);
});

describe("/api/cron/webhook-deliveries", () => {
  it("refuse sans secret de tâche planifiée", async () => {
    mocks.cronOk = false;
    expect((await GET(req())).status).toBe(401);
    expect(mocks.process).not.toHaveBeenCalled();
  });

  it("relance les livraisons dues (50 au plus) et purge le journal", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, processed: 2, succeeded: 1, retry: 1, failed: 0, skipped: 0, purged: 4 });
    expect(mocks.process).toHaveBeenCalledWith({ limit: 50 });
  });

  it("échec : 500 en français", async () => {
    mocks.process.mockRejectedValue(new Error("x"));
    const res = await GET(req());
    expect(res.status).toBe(500);
  });
});
