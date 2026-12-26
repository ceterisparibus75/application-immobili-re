import { afterEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { GET } from "@/app/api/dataroom-health/route";
import { classifyHealth, loadIncidents, recordHealth, checkProofs } from "./dataroom-health";

afterEach(() => vi.unstubAllEnvs());
const now = Date.now();
const signal = { checkedAt: new Date(now), healthy: true, failureAt: null };
const token = "test".repeat(12);
const request = () => new Request("https://example.invalid", { headers: { authorization: "Bearer " + token } });

it("ne répond à la sonde qu’avec l’autorisation technique", async () => {
  vi.stubEnv("MYGESTIA_PROBE_TOKEN", "");
  expect((await GET(request())).status).toBe(401);
  expect(db.dataroomHealth.findMany).not.toHaveBeenCalled();
});

it("ne divulgue aucune donnée, y compris si le scanner est absent ou la base en panne", async () => {
  vi.stubEnv("MYGESTIA_PROBE_TOKEN", token);
  vi.stubEnv("TRANSFERS_ENABLED", "true");
  db.dataroomHealth.findMany.mockResolvedValueOnce(
    ["scanner", "purge", "proofs"].map((id) => ({ ...signal, id, reason: null })),
  );
  const ok = await GET(request());
  expect(ok.status).toBe(204);
  expect(ok.headers.get("Cache-Control")).toBe("no-store");
  db.dataroomHealth.findMany.mockResolvedValueOnce([]);
  const failed = await GET(request());
  expect(failed.status).toBe(503);
  expect(await failed.text()).toBe("");
  db.dataroomHealth.findMany.mockRejectedValueOnce(Error("private"));
  expect((await GET(request())).status).toBe(503);
});

it.each([
  ["scanner", 45],
  ["purge", 90],
  ["proofs", 90],
] as const)("détecte le retard %s", (service, minutes) => {
  expect(classifyHealth(service, signal, now + minutes * 60_000)).toBe("ok");
  expect(classifyHealth(service, signal, now + minutes * 60_000 + 1)).toBe("stale");
  expect(classifyHealth(service, { ...signal, healthy: false }, now)).toBe("failed");
  expect(classifyHealth(service, { ...signal, failureAt: new Date(now) }, now)).toBe("recovered");
});

it("conserve l’horodatage du dernier incident à la reprise", async () => {
  await recordHealth("scanner", "mirror");
  await recordHealth("scanner");
  expect(db.dataroomHealth.upsert.mock.calls[0][0].update).toMatchObject({
    healthy: false,
    reason: "mirror",
    failureAt: expect.any(Date),
  });
  expect(db.dataroomHealth.upsert.mock.calls[1][0].update).not.toHaveProperty("failureAt");
});

it("un dossier non conforme reste signalé lors des contrôles suivants", async () => {
  db.dataroomEnvelope.findFirst.mockResolvedValueOnce({ id: "proof" } as never);
  expect(await checkProofs()).toBe(false);
  expect(db.$executeRaw).toHaveBeenCalledTimes(1);
});

it("limite les incidents et les accès à la société active", async () => {
  db.$queryRaw.mockResolvedValueOnce([]);
  db.dataroomEvent.findMany.mockResolvedValueOnce([]);
  db.auditLog.findMany.mockResolvedValueOnce([]);
  db.dataroom.findMany.mockResolvedValueOnce([]);
  await loadIncidents("soc-test");
  expect(db.dataroomEvent.findMany.mock.calls[0][0]?.where).toMatchObject({
    invitation: { room: { societyId: "soc-test" } },
  });
  expect(db.auditLog.findMany.mock.calls[0][0]?.where).toMatchObject({ societyId: "soc-test" });
  expect(db.transferFile.count.mock.calls[0][0]?.where).toMatchObject({ transfer: { societyId: "soc-test" } });
  expect(db.$queryRaw.mock.calls[0][1]).toBe("soc-test");
});
