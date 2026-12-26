import { beforeEach, expect, it, vi } from "vitest";
import { getDiligence, applyDiligence } from "./dataroom-diligence";
const f = vi.hoisted(() => ({
  tier: vi.fn(),
  room: vi.fn(),
  lot: vi.fn(),
  lease: vi.fn(),
  update: vi.fn(),
  log: vi.fn(),
  tx: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "me" }),
  getOptionalSocietyActionContext: async () => null,
}));
vi.mock("@/lib/dataroom-entitlements", () => ({ hasDataroomTier: f.tier }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    dataroom: { findFirstOrThrow: f.room },
    lot: { findMany: f.lot },
    lease: { findMany: f.lease },
    $transaction: f.tx,
  },
}));
const doc = {
  id: "example",
  versionNumber: 1,
  category: null,
  fileName: "bail.pdf",
  createdAt: new Date("2026-01-01"),
  aiTags: [],
  userTags: [],
  versions: [],
  _count: { dataroomDocuments: 1 },
};
const room = {
  status: "BROUILLON",
  name: "Test",
  documents: [
    { document: doc },
    { document: { ...doc, fileName: "rib.pdf" } },
    { document: doc, vision: {} },
  ],
};
beforeEach(() => {
  vi.resetAllMocks();
  f.tier.mockResolvedValue(true);
  f.room.mockResolvedValue(room);
  f.tx.mockImplementation((cb) =>
    cb({
      dataroom: { findFirstOrThrow: f.room },
      document: { updateMany: f.update },
      auditLog: { create: f.log },
    }),
  );
  f.update.mockResolvedValue({ count: 1 });
});
it("exige Enterprise avant toute consultation", async () => {
  f.tier.mockResolvedValue(false);
  await expect(getDiligence("s", "d")).rejects.toThrow();
  expect(f.room).not.toHaveBeenCalled();
});
async function selection() {
  const { pieces } = await getDiligence("s", "d");
  expect(pieces).toHaveLength(1);
  const { id, name, version, proposal } = pieces[0];
  return { id, name, version, proposal };
}
it("n’accède pas aux référentiels sans droits et retrace chaque modification", async () => {
  const p = await selection();
  await applyDiligence("s", "d", [p]);
  expect(f.lot).not.toHaveBeenCalled();
  expect(f.lease).not.toHaveBeenCalled();
  expect(f.tx).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
  expect(f.update.mock.calls[0][0].data).toEqual({ fileName: p.proposal?.name, category: "bail" });
  expect(f.log.mock.calls[0][0].data).toMatchObject({ userId: "me", societyId: "s", entityId: doc.id });
});
it("refuse un doublon, un renommage libre et une publication entre lecture et validation", async () => {
  const p = await selection();
  await expect(applyDiligence("s", "d", [p, p])).rejects.toThrow();
  await expect(
    applyDiligence("s", "d", [{ ...p, proposal: { ...p.proposal, name: "autre.pdf" } }]),
  ).rejects.toThrow();
  f.room.mockResolvedValue({ ...room, status: "ACTIF" });
  await expect(applyDiligence("s", "d", [p])).rejects.toThrow();
  expect(f.update).not.toHaveBeenCalled();
});
