import { it, vi, expect, beforeEach } from "vitest";
import { GET } from "./route";
const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
  remove: vi.fn(),
  auth: vi.fn(),
  health: vi.fn(),
  proofs: vi.fn(),
}));
vi.mock("@/lib/dataroom-health", () => ({ recordHealth: m.health, checkProofs: m.proofs }));
vi.mock("@/lib/cron-auth", () => ({ verifyCronSecret: m.auth }));
vi.mock("@/lib/prisma", () => ({ prisma: { transfer: m } }));
vi.mock("@/lib/transfer", () => ({
  TRANSFER_BUCKET: "private",
  transferStorage: () => ({ storage: { from: () => ({ remove: m.remove }) } }),
}));
vi.mock("@/lib/transfer-source", () => ({ validUploadPath: (_: unknown, f: { path: string }) => f.path === "copy" }));
const call = () => GET(new Request("https://test.invalid"));
beforeEach(() => {
  vi.resetAllMocks();
  m.auth.mockReturnValue(true);
  m.health.mockResolvedValue(undefined);
  m.proofs.mockResolvedValue(true);
  m.findMany
    .mockResolvedValueOnce([{ id: "1", files: [{ documentId: "doc", path: "original" }, { path: "copy" }] }])
    .mockResolvedValue([]);
  m.updateMany.mockResolvedValue({ count: 1 });
  m.remove.mockResolvedValue({ error: null });
});
it("authentifie la tâche", async () => {
  m.auth.mockReturnValue(false);
  expect((await call()).status).toBe(401);
  expect(m.findMany).not.toHaveBeenCalled();
});
it("révoque avant suppression sans toucher à la GED", async () => {
  expect((await call()).status).toBe(200);
  expect(m.remove).toHaveBeenCalledWith(["copy"]);
  expect(m.updateMany).toHaveBeenCalledTimes(2);
});
it("conserve un échec en attente", async () => {
  m.remove.mockResolvedValue({ error: "indisponible" });
  expect((await call()).status).toBe(500);
  expect(m.updateMany).toHaveBeenCalledTimes(1);
});
it("ignore un brouillon envoyé simultanément", async () => {
  m.updateMany.mockResolvedValue({ count: 0 });
  await call();
  expect(m.remove).not.toHaveBeenCalled();
});
it("reprend les dépôts tardifs puis efface le journal après 30 jours", async () => {
  m.findMany.mockReset().mockResolvedValue([{ id: "a", purgedAt: new Date(1), files: [{ path: "copy" }] }]);
  await call();
  expect(m.remove).toHaveBeenCalledWith(["copy"]);
  expect(m.deleteMany).toHaveBeenCalledTimes(1);
});
it("avertit du contrôle d’intégrité après la suppression physique", async () => {
  m.proofs.mockResolvedValue(false);
  await call();
  expect(m.health).toHaveBeenCalledWith("purge", undefined);
  expect(m.health).toHaveBeenCalledWith("proofs", "proofs");
  expect(m.remove).toHaveBeenCalled();
});
it("détecte une panne de la tâche même avant réservation", async () => {
  m.findMany.mockReset().mockRejectedValueOnce(Error());
  expect((await call()).status).toBe(500);
  expect(m.health).toHaveBeenCalledWith("purge", "storage");
});
it("préserve la purge en cas d’indisponibilité du contrôle du coffre", async () => {
  m.proofs.mockRejectedValueOnce(Error());
  expect((await call()).status).toBe(500);
  expect(m.remove).toHaveBeenCalled();
  expect(m.health).toHaveBeenCalledWith("proofs", "unavailable");
});
