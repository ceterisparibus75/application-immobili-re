import { beforeEach, expect, it, vi } from "vitest";
import { getDiligence, applyDiligence } from "./dataroom-diligence";
const f = vi.hoisted(() => ({
  tier: vi.fn(),
  context: vi.fn(),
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
  getOptionalSocietyActionContext: f.context,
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

it("rapproche l’état locatif au loyer applicable, au bon immeuble et sans exposer ses lignes brutes", async () => {
  f.context.mockResolvedValue({});
  f.lot.mockResolvedValue([]);
  f.room.mockResolvedValue({
    ...room,
    documents: [
      {
        document: {
          ...doc,
          fileName: "État locatif.pdf",
          buildingId: "b",
          aiMetadata: {
            date_etat_locatif: "15/01/2025",
            lignes: [
              { numero_bail: "A", loyer_mensuel_ht: 1000, locataire: "Donnée privée" },
              { numero_bail: "A", loyer_annuel_ht: 13100 },
              { numero_bail: "B", loyer_mensuel_ht: 55 },
              { numero_bail: "A", loyer_mensuel_ht: 500, date_etat: "31/02/2025" },
            ],
          },
        },
      },
    ],
  });
  const contract = {
    id: "idA",
    leaseNumber: "A",
    paymentFrequency: "TRIMESTRIEL",
    lotId: "lot",
    lot: { buildingId: "b" },
    startDate: new Date("2024-01-01"),
    endDate: new Date("2030-01-01"),
    currentRentHT: 3300,
    baseRentHT: 3000,
    amendments: [{ effectiveDate: new Date("2025-02-01"), previousRentHT: 3000, newRentHT: 3300 }],
  };
  f.lease.mockResolvedValue([
    contract,
    { ...contract, id: "idB", leaseNumber: "B", lot: { buildingId: "autre" } },
  ]);
  const report = await getDiligence("s", "d");
  expect(report.pieces[0]).toMatchObject({ rollRows: 4, rollCompared: 2 });
  expect(report.pieces[0].findings).toHaveLength(2);
  expect(report.pieces[0].findings[0]).toContain("ligne 2. Loyer annuel relevé 13100 €, bail 12000 €");
  expect(report.pieces[0].findings[1]).toContain("(3, 4)");
  expect(JSON.stringify(report)).not.toContain("Donnée privée");
  expect(f.lease.mock.calls[0][0].where).toMatchObject({
    societyId: "s",
    deletedAt: null,
    lot: { building: { societyId: "s" } },
  });
  expect(f.lease.mock.calls[1][0].where.id).toEqual({ in: ["idA"] });
  f.lease.mockClear();
  f.context.mockResolvedValue(null);
  const restricted = await getDiligence("s", "d");
  expect(restricted.pieces[0]).toMatchObject({ rollRows: 0, rollCompared: 0, findings: [] });
  expect(restricted.indexation).toBeNull();
  expect(f.lease).not.toHaveBeenCalled();
});

it("refuse un contrôle partiel au-delà de 500 lignes ou de 200 pièces", async () => {
  f.context.mockResolvedValue({});
  f.lot.mockResolvedValue([]);
  const statement = { ...doc, fileName: "Etat locatif.pdf", aiMetadata: { lignes: Array(170).fill({}) } };
  f.room.mockResolvedValue({
    ...room,
    documents: ["a", "b", "c"].map((id) => ({ document: { ...statement, id } })),
  });
  await expect(getDiligence("s", "d")).rejects.toThrow(/500/);
  f.room.mockResolvedValue({ ...room, documents: Array(201).fill({ document: doc }) });
  await expect(getDiligence("s", "d")).rejects.toThrow(/200/);
  expect(f.lease).not.toHaveBeenCalled();
});
