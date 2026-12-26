import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const mock = vi.hoisted(() => ({
  secret: vi.fn(),
  lookup: vi.fn(),
  existing: vi.fn(),
  reserve: vi.fn(),
  audit: vi.fn(),
  scan: vi.fn(),
  send: vi.fn(),
  auth: vi.fn(),
}));
vi.mock("@/lib/cron-auth", () => ({ verifyCronSecret: mock.auth }));
vi.mock("@/lib/email", () => ({ sendMail: mock.send }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mock.secret,
    document: { findFirstOrThrow: mock.lookup },
    auditLog: {
      findUnique: mock.existing,
      createMany: mock.reserve,
      create: mock.audit,
    },
  },
}));
vi.mock("@/lib/mail-followup/check", async (original) => ({
  ...(await original<typeof import("@/lib/mail-followup/check")>()),
  inspect: mock.scan,
}));
const plan = {
  society: "c123456789012345678901234",
  document: "c123456789012345678901235",
  from: "a@example.com",
  to: "b@example.org",
  subject: "Re: Convention de toiture",
  keywords: ["toiture"],
  sent: "2026-01-01T10:00:00Z",
  due: "2026-01-08T10:00:00Z",
  enabled: true,
  original: "<id@example.com>",
  text: "Veuillez confirmer le terme.",
};
const run = (suffix = "") =>
  GET(new Request("https://example.com/api/cron/mail-followup" + suffix));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VERCEL_ENV", "production");
  vi.useFakeTimers();
  vi.setSystemTime(new Date(plan.due));
  mock.auth.mockReturnValue(true);
  mock.lookup.mockResolvedValue({
    tenantId: "t",
    leaseId: "l",
    lease: { tenantId: "t" },
  });
  mock.secret.mockResolvedValue([{ plan: JSON.stringify(plan), pass: "test" }]);
  mock.scan.mockResolvedValue(plan.original);
  mock.reserve.mockResolvedValue({ count: 1 });
  mock.send.mockResolvedValue({ success: true, proofId: "proof" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
it("refuse la préproduction et une authentification manquante", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  expect((await run()).status).toBe(403);
  mock.auth.mockReturnValue(false);
  expect((await run()).status).toBe(401);
  expect(mock.secret).not.toHaveBeenCalled();
});
it("le contrôle explicite ne réserve ni envoie", async () => {
  expect((await run("?mode=check")).status).toBe(204);
  mock.scan.mockResolvedValue(null);
  expect((await run("?mode=check")).status).toBe(409);
  mock.secret.mockResolvedValue([]);
  expect((await run("?mode=check")).status).toBe(404);
  expect(mock.reserve).not.toHaveBeenCalled();
  expect(mock.send).not.toHaveBeenCalled();
});
it("une réponse fige la retenue", async () => {
  mock.scan.mockResolvedValue(null);
  await run();
  expect(mock.reserve.mock.calls[0][0].data[0].details.state).toBe("WITHHELD");
  expect(mock.send).not.toHaveBeenCalled();
});
it("une réservation concurrente empêche la remise", async () => {
  mock.reserve.mockResolvedValue({ count: 0 });
  await run();
  expect(mock.send).not.toHaveBeenCalled();
});
it("utilise le fil et une clé identique à la réservation", async () => {
  expect((await run()).status).toBe(204);
  expect(mock.send).toHaveBeenCalledTimes(1);
  expect(mock.send.mock.calls[0][8]).toMatchObject({
    fromOverride: plan.from,
    parentMessageId: plan.original,
    idempotencyKey: mock.reserve.mock.calls[0][0].data[0].id,
  });
  expect(mock.audit).toHaveBeenCalledTimes(1);
});
it("un plan en préparation permet uniquement la lecture initiale", async () => {
  mock.secret.mockResolvedValue([
    { plan: JSON.stringify({ ...plan, enabled: false }), pass: "test" },
  ]);
  vi.setSystemTime(new Date(plan.sent));
  expect((await run()).status).toBe(204);
  expect(mock.reserve.mock.calls[0][0].data[0]).toMatchObject({
    entity: "MailFollowUpCheck",
    details: { stage: "READY" },
  });
  vi.setSystemTime(new Date(plan.due));
  expect((await run()).status).toBe(204);
  expect(mock.scan).toHaveBeenCalledTimes(1);
  expect(mock.reserve).toHaveBeenCalledTimes(1);
  expect(mock.send).not.toHaveBeenCalled();
});
