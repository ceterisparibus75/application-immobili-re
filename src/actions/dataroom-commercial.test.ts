import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { participantReport, saveWorkspace } from "./dataroom-workspace";
import { requireModulePermission } from "@/lib/permissions";

vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: vi.fn(async () => ({ userId: "manager" })),
}));
vi.mock("@/lib/permissions", () => ({ requireModulePermission: vi.fn() }));
vi.mock("@/lib/dataroom-entitlements", () => ({
  hasDataroomTier: vi.fn(async () => true),
  dataroomTier: vi.fn(async () => "ENTERPRISE"),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const room = {
  workspace: null,
  groups: [{ id: "A", name: "Acquéreur", permission: "VIEW" }],
  templateKey: null,
  invitations: [],
  documents: [],
};
const invites = ["cf441aed-9743-4f34-9631-214c5740dbb8", "6198cc5a-87b8-40b1-aa63-cde4472cbdfb"].map(
  (id, i) => ({ id, room, email: i + "@example.invalid", groupId: "A" }),
);
const values = invites.map((r, i) => ({ id: r.id, days: 4, message: "Texte " + i }));
beforeEach(() => {
  vi.clearAllMocks();
  db.dataroom.findFirstOrThrow.mockResolvedValue(room as never);
  db.dataroomInvitation.findMany.mockResolvedValue(invites as never);
  (db.dataroomEvent.groupBy as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([]);
});
it("n'interroge aucune offre sans les autorisations financières", async () => {
  vi.mocked(requireModulePermission).mockRejectedValueOnce(Error("Permission"));
  expect((await participantReport("s", "r")).offers).toBeNull();
  expect(db.dataroomBid.findMany).not.toHaveBeenCalled();
});
it("borne les dernières offres aux invitations de cette société", async () => {
  db.dataroomBid.findMany.mockResolvedValue([] as never);
  expect((await participantReport("s", "r")).offers).toEqual([]);
  expect(db.dataroomBid.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        kind: "ACQUISITION",
        invitation: { dataroomId: "r", room: { societyId: "s" } },
      }),
      select: { invitationId: true, amount: true, status: true, createdAt: true },
    }),
  );
});
it("planifie les textes individuels en une opération sans envoyer de message", async () => {
  const result = await saveWorkspace("s", "r", 0, { kind: "schedule", values });
  expect(result.followUps).toEqual(values);
  expect(db.dataroomInvitation.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        dataroomId: "r",
        delivery: "SENT",
        bids: { none: {} },
        room: expect.objectContaining({ societyId: "s" }),
      }),
    }),
  );
  expect(db.dataroom.update).toHaveBeenCalledOnce();
});
it("refuse le lot entier si une invitation manque ou si l’adresse est dupliquée", async () => {
  db.dataroomInvitation.findMany.mockResolvedValueOnce([invites[0]] as never);
  const save = () => saveWorkspace("s", "r", 0, { kind: "schedule", values });
  await expect(save()).rejects.toThrow();
  db.dataroomInvitation.findMany.mockResolvedValueOnce([
    invites[0],
    { ...invites[1], email: invites[0].email },
  ] as never);
  await expect(save()).rejects.toThrow();
  expect(db.dataroom.update).not.toHaveBeenCalled();
});
