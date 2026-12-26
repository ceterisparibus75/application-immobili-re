import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { investmentDesk } from "./dataroom-invest";
import { collectSummary, suggestedFiles } from "@/lib/dataroom-invest-source";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { requireModulePermission } from "@/lib/permissions";

vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: vi.fn(async () => ({ userId: "admin" })),
}));
vi.mock("@/lib/permissions", () => ({ requireModulePermission: vi.fn() }));
vi.mock("@/lib/dataroom-entitlements", () => ({ hasDataroomTier: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const room = {
  id: "r",
  invitations: [],
  groups: [],
  status: "ACTIF",
  expiresAt: new Date("2099-01-01"),
  investment: null,
};
const now = new Date("2026-10-12T12:00:00Z");
function populate() {
  db.building.findMany.mockResolvedValue([{ id: "a", name: "Bureau", city: "Lyon" }] as never);
  db.lot.findMany.mockResolvedValue(["l1", "l2"].map((id) => ({ id, buildingId: "a", area: 40 })) as never);
  db.lease.findMany.mockResolvedValue([
    {
      id: "b",
      lotId: "l1",
      leaseLots: [{ lotId: "l2" }],
      status: "EN_COURS",
      startDate: new Date("2020-01-01"),
      endDate: new Date("2027-01-01"),
      paymentFrequency: "TRIMESTRIEL",
      currentRentHT: 3000,
      amendments: [],
      rentRevisions: [],
    },
  ] as never);
  db.charge.findMany.mockResolvedValue([
    { buildingId: "a", amount: 1500, category: { nature: "MIXTE", recoverableRate: 80 } },
  ] as never);
  db.maintenance.findMany.mockResolvedValue([]);
  db.diagnostic.findMany.mockResolvedValue([]);
  db.invoice.aggregate.mockResolvedValue({ _sum: { totalTTC: 11000 } } as never);
  db.payment.aggregate.mockResolvedValue({ _sum: { amount: 9700 } } as never);
  db.dataroomBid.findMany.mockResolvedValue([]);
  db.document.findMany.mockResolvedValue([]);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasDataroomTier).mockResolvedValue(true);
  db.dataroom.findFirstOrThrow.mockResolvedValue(room as never);
  populate();
});
it("exige le forfait et les droits des modules financiers avant toute lecture", async () => {
  vi.mocked(hasDataroomTier).mockResolvedValueOnce(false);
  await expect(investmentDesk("s", "r", { action: "open" })).rejects.toThrow();
  vi.mocked(requireModulePermission).mockRejectedValueOnce(Error("Permission"));
  await expect(investmentDesk("s", "r", { action: "open" })).rejects.toThrow();
  expect(db.dataroom.findFirstOrThrow).not.toHaveBeenCalled();
});
it("refuse un périmètre incomplet ou modifié en parallèle", async () => {
  const cmd = {
    action: "prepare",
    buildings: ["a", "autre"],
    mode: "AUTO",
    bank: false,
    revision: 0,
  } as const;
  await expect(investmentDesk("s", "r", { ...cmd, buildings: [...cmd.buildings] })).rejects.toThrow();
  await expect(investmentDesk("s", "r", { ...cmd, buildings: ["a"], revision: 1 })).rejects.toThrow();
  expect(db.dataroomInvestment.upsert).not.toHaveBeenCalled();
});
it("comptabilise une seule fois les loyers trimestriels des baux multi-lots et applique la quote-part", async () => {
  const result = await collectSummary(db, "s", ["a"], false, now);
  expect(result).toMatchObject({
    invoiced: 11000,
    collected: 9700,
    debt: null,
    buildings: [{ occupied: 2, rent: 12000, ownerCosts: 300, activeLeases: 1, expiring: 1 }],
  });
  expect(db.loan.findMany).not.toHaveBeenCalled();
  expect(db.lease.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ societyId: "s" }) }),
  );
});
it("n’expose pas le prêteur ou la pièce bancaire", async () => {
  db.loan.findMany.mockResolvedValue([
    { amount: 23000, lender: "CONFIDENTIEL", amortizationLines: [{ remainingBalance: 17000 }] },
  ] as never);
  db.loanAmortizationLine.aggregate.mockResolvedValue({ _sum: { totalPayment: 900 } } as never);
  const result = await collectSummary(db, "s", ["a"], true, now);
  expect(result.debt).toEqual({ loans: 1, outstanding: 17000, payments: 900 });
  expect(JSON.stringify(result)).not.toContain("CONFIDENTIEL");
  db.document.findMany.mockResolvedValue([
    { id: "a", fileName: "diagnostic.pdf" },
    { id: "b", fileName: "RIB.pdf" },
  ] as never);
  expect(await suggestedFiles(db, "s", "r", ["a"])).toEqual([
    { id: "a", name: "diagnostic.pdf", section: "Diagnostics", expired: false },
  ]);
});
it("détecte les écarts en mode assisté puis enregistre uniquement le brouillon en automatique", async () => {
  db.building.count.mockResolvedValue(1);
  const draft = await collectSummary(db, "s", ["a"], false, now);
  const investment = {
    buildingIds: ["a"],
    syncMode: "ASSISTED",
    revision: 4,
    draft: { ...draft, collected: 400 },
  };
  db.dataroom.findFirstOrThrow.mockResolvedValueOnce({ ...room, investment } as never);
  const state = await investmentDesk("s", "r", { action: "open" });
  expect(state.changed).toBe(true);
  expect(state.draft?.collected).toBe(400);
  expect(db.dataroomInvestment.update).not.toHaveBeenCalled();
  db.dataroom.findFirstOrThrow.mockResolvedValueOnce({
    ...room,
    investment: { ...investment, syncMode: "AUTO" },
  } as never);
  db.dataroomInvestment.update.mockResolvedValueOnce({
    ...investment,
    syncMode: "AUTO",
    revision: 5,
  } as never);
  expect((await investmentDesk("s", "r", { action: "open" })).draft?.collected).toBe(9700);
  expect(db.dataroomInvestment.update.mock.calls[0][0].data).not.toHaveProperty("published");
});
it("bloque une publication pour une invitation étrangère", async () => {
  db.building.count.mockResolvedValue(1);
  const draft = await collectSummary(db, "s", ["a"], false, now);
  db.dataroom.findFirstOrThrow.mockResolvedValueOnce({
    ...room,
    investment: { draft, revision: 3, buildingIds: ["a"] },
  } as never);
  await expect(
    investmentDesk("s", "r", {
      action: "publish",
      audience: ["633e07c1-3a64-490f-81bf-5dadf15dcb81"],
      stage: 1,
      offerType: "CLOSED",
      deadline: null,
      revision: 3,
    }),
  ).rejects.toThrow();
  expect(db.dataroomInvestment.update).not.toHaveBeenCalled();
});
it("n’autorise que les destinataires choisis et préserve le brouillon lors d’une publication", async () => {
  const draft = await collectSummary(db, "s", ["a"], false, now);
  const investment = { buildingIds: ["a"], draft, syncMode: "MANUAL", revision: 2 };
  const target = { id: "633e07c1-3a64-490f-81bf-5dadf15dcb81", groupId: "A", email: "a@b.fr" };
  db.dataroom.findFirstOrThrow.mockResolvedValue({
    ...room,
    investment,
    groups: [{ id: "A", name: "Banques", permission: "VIEW_DOWNLOAD" }],
    invitations: [target, { ...target, id: "other", email: "other@example.fr" }],
  } as never);
  db.building.count.mockResolvedValue(1);
  db.dataroomInvestment.update.mockResolvedValueOnce({ ...investment, revision: 3 } as never);
  const cmd = {
    action: "publish",
    audience: [target.id],
    stage: 1,
    offerType: "ACQUISITION",
    deadline: "2098-01-01T10:00:00Z",
    revision: 2,
  } as const;
  await expect(
    investmentDesk("s", "r", { ...cmd, audience: [target.id], deadline: "2100-01-01T10:00:00Z" }),
  ).rejects.toThrow();
  await expect(investmentDesk("s", "r", { ...cmd, audience: [target.id], stage: 3 })).rejects.toThrow();
  await investmentDesk("s", "r", { ...cmd, audience: [target.id] });
  expect(db.dataroomInvestment.update).toHaveBeenCalledTimes(1);
  const data = db.dataroomInvestment.update.mock.calls[0][0].data;
  expect(data.published).toMatchObject({ contacts: [target], summary: draft });
  expect(data).not.toHaveProperty("draft");
});
it("permet d’ouvrir les commandes de retrait en cas de perte du périmètre et de dépassement GED", async () => {
  const draft = await collectSummary(db, "s", ["a"], false, now);
  const investment = { buildingIds: ["a"], draft, syncMode: "AUTO", revision: 2 };
  db.dataroom.findFirstOrThrow.mockResolvedValue({ ...room, investment } as never);
  db.building.findMany.mockResolvedValue([]);
  db.document.findMany.mockResolvedValue(Array(10001).fill({}) as never);
  expect(await investmentDesk("s", "r", { action: "open" })).toMatchObject({
    syncBlocked: true,
    tooManyFiles: true,
    buildingIds: [],
    draft,
  });
  expect(db.dataroomInvestment.update).not.toHaveBeenCalled();
});
