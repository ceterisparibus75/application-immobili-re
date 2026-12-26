import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { sendInactiveReminders } from "./dataroom-reminders";
import { defaults } from "./dataroom-workspace";
import { sendMail } from "./email";
import { hasDataroomTier } from "./dataroom-entitlements";
vi.mock("./email", () => ({ sendMail: vi.fn() }));
vi.mock("./email-quota", () => ({ consumeEmailQuota: vi.fn(async () => false) }));
vi.mock("./dataroom-entitlements", () => ({ hasDataroomTier: vi.fn() }));
vi.mock("./env", () => ({ env: { AUTH_URL: "https://example.test" } }));

const id = "cf441aed-9743-4f34-9631-214c5740dbb8";
const now = new Date();
const expiresAt = new Date(+now + 86400000);
const room = {
  id: "room",
  name: "Agence",
  societyId: "s",
  society: { isActive: true, isDemo: false },
  updatedAt: now,
  workspace: {
    presentation: defaults,
    comments: [],
    revision: 1,
    followUps: [{ id, days: 2, message: "<b>texte</b>" }],
  },
  status: "ACTIF",
  password: "present",
  expiresAt,
  groups: [{ id: "A", name: "A", permission: "VIEW" }],
};
const row = {
  id,
  groupId: "A",
  email: "test@example.invalid",
  openedAt: new Date(+now - 3 * 86400000),
  revokedAt: null,
  expiresAt,
  reminderCount: 0,
  delivery: "SENT",
  room,
};
const claimed = { ...row, delivery: "PENDING", reminderCount: 3 };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasDataroomTier).mockResolvedValue(true);
  db.dataroom.findMany.mockResolvedValue([room] as never);
  db.dataroomInvitation.findMany.mockResolvedValue([row] as never);
  db.dataroomInvitation.updateMany.mockResolvedValue({ count: 1 });
  db.dataroomInvitation.findUnique.mockResolvedValue(claimed as never);
  db.dataroomBid.findFirst.mockResolvedValue(null);
  vi.mocked(sendMail).mockResolvedValue({ success: true } as never);
});
it("filtre les accès sans offre et réserve une seule fois avant envoi personnalisé", async () => {
  expect(await sendInactiveReminders(now)).toBe(0);
  expect(db.dataroomInvitation.updateMany).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      where: expect.objectContaining({
        id,
        openedAt: row.openedAt,
        delivery: "SENT",
        reminderCount: 0,
        bids: { none: {} },
        room: expect.objectContaining({ updatedAt: now }),
      }),
      data: { delivery: "PENDING", reminderCount: 3 },
    }),
  );
  expect(sendMail).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sendMail).mock.calls[0][2]).toContain("&lt;b&gt;texte&lt;/b&gt;");
});
it("ignore les relances sans activation et les baisses de formule", async () => {
  db.dataroom.findMany.mockResolvedValueOnce([
    { ...room, workspace: { ...room.workspace, followUps: [] } },
  ] as never);
  await sendInactiveReminders(now);
  vi.mocked(hasDataroomTier).mockResolvedValue(false);
  await sendInactiveReminders(now);
  expect(db.dataroomInvitation.updateMany).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});
it("empêche le second envoi concurrent", async () => {
  db.dataroomInvitation.updateMany.mockResolvedValueOnce({ count: 0 });
  await sendInactiveReminders(now);
  expect(sendMail).not.toHaveBeenCalled();
});
it("réévalue l’offre et la dernière ouverture avant transmission", async () => {
  db.dataroomBid.findFirst.mockResolvedValueOnce({ id: "offre" } as never);
  await sendInactiveReminders(now);
  db.dataroomInvitation.findUnique.mockResolvedValueOnce({ ...claimed, openedAt: now } as never);
  await sendInactiveReminders(now);
  expect(sendMail).not.toHaveBeenCalled();
});
it("conserve un envoi incertain pour contrôle humain", async () => {
  vi.mocked(sendMail).mockRejectedValue(new Error("network"));
  expect(await sendInactiveReminders(now)).toBe(1);
  expect(db.dataroomInvitation.updateMany).toHaveBeenCalledTimes(1);
});

it("diffère le rappel après une consultation, y compris si elle arrive juste après la réservation", async () => {
  db.dataroomEvent.findFirst.mockResolvedValueOnce({ id: "recent" } as never);
  expect(await sendInactiveReminders(now)).toBe(0);
  expect(db.dataroomInvitation.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: { delivery: "SENT", reminderCount: 0 } }),
  );
  expect(db.dataroomInvitation.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        events: { none: { createdAt: { gt: new Date(+now - 2 * 86400000) } } },
      }),
    }),
  );
  expect(sendMail).not.toHaveBeenCalled();
});
