import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { POST } from "./route";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
vi.mock("@/lib/dataroom-share-access", () => ({ getDataroomViewer: vi.fn() }));
vi.mock("@/lib/dataroom-entitlements", () => ({ hasDataroomTier: vi.fn() }));

const invite = { id: "guest", email: "a@b.fr", groupId: "A" };
const access = {
  invite,
  dataroom: { id: "room", societyId: "s", shareToken: "x", updatedAt: new Date() },
  group: { id: "A" },
  viewerEmail: invite.email,
  viewerEmailVerified: true,
};
const at = "2026-01-02T00:00:00Z";
const summary = {
  at,
  from: at,
  buildings: [
    {
      name: "Actif",
      city: "Lyon",
      area: 12,
      lots: 1,
      occupied: 1,
      rent: 50,
      ownerCosts: 10,
      completedWorks: 0,
      futureWorks: 0,
      activeLeases: 1,
      expiring: 0,
      diagnostics: 1,
      expired: 0,
    },
  ],
  collected: 0,
  invoiced: 0,
  expiry: [],
  debt: null,
};
const published = {
  summary,
  contacts: [invite, { ...invite, id: "other", email: "secret@test.fr" }],
  stage: 1,
  issuedAt: at,
};
const packet = {
  deadline: new Date("2099-01-01"),
  published,
  revision: 7,
  offerType: "ACQUISITION",
  draft: "SECRET",
  audience: ["guest", "other"],
};
const bid = {
  kind: "ACQUISITION",
  amount: 12345,
  requestId: "97fd10da-5fb7-47a5-b518-3ff5a9ade4b4",
  revision: 7,
  conditions: "",
  financing: "Mixte",
};
const stored = { ...bid, id: "bid", terms: bid, createdAt: new Date(), status: "SHORTLIST" };
const post = (input: unknown, token = "i-guest") =>
  POST(
    new Request("https://example.test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    { params: Promise.resolve({ token }) },
  );
function setup(changes: object = {}) {
  db.dataroomInvitation.findFirst.mockResolvedValue({
    room: { investment: { ...packet, ...changes } },
  } as never);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDataroomViewer).mockResolvedValue(access as never);
  vi.mocked(hasDataroomTier).mockResolvedValue(true);
  db.dataroomBid.findMany.mockResolvedValue([]);
  db.dataroomBid.create.mockResolvedValue(stored as never);
  setup();
});
it("refuse lien général, adresse non vérifiée, invitation révoquée ou forfait incompatible", async () => {
  expect((await post(bid, "abc")).status).toBe(403);
  vi.mocked(getDataroomViewer).mockResolvedValueOnce({ ...access, viewerEmailVerified: false } as never);
  expect((await post(bid)).status).toBe(403);
  vi.mocked(hasDataroomTier).mockResolvedValueOnce(false);
  expect((await post(bid)).status).toBe(403);
  db.dataroomInvitation.findFirst.mockResolvedValue(null);
  expect((await post(bid)).status).toBe(403);
  expect(db.dataroomBid.create).not.toHaveBeenCalled();
});
it("n’attribue jamais le dossier à un autre groupe ou une autre étape", async () => {
  for (const patch of [
    { stage: 2 },
    { contacts: [{ ...invite, groupId: "B" }] },
    { contacts: [{ ...invite, email: "other@domain.fr" }] },
  ]) {
    setup({ published: { ...published, ...patch } });
    expect((await post({ kind: "open" })).status).toBe(403);
  }
  expect(db.dataroomBid.findMany).not.toHaveBeenCalled();
});
it("borne les offres au délai, à leur type et à la version soumise", async () => {
  for (const changes of [
    { deadline: new Date(1) },
    { revision: 8 },
    { offerType: "FINANCING" },
    { offerType: "CLOSED" },
  ]) {
    setup(changes);
    expect((await post(bid)).status).toBe(409);
  }
  expect(db.dataroomBid.create).not.toHaveBeenCalled();
});
it("renvoie uniquement les chiffres diffusés et les offres du visiteur", async () => {
  const response = await post(bid);
  expect(response.status).toBe(200);
  expect(db.dataroomBid.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { invitationId: invite.id } }),
  );
  expect(db.dataroomBid.create).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ invitationId: invite.id }) }),
  );
  const result = await response.json();
  expect(result.history).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/SECRET|secret@test.fr|SHORTLIST/);
});
it("évite les doublons en cas de réponse interrompue sans accepter une modification sous la même clé", async () => {
  db.dataroomBid.findMany.mockResolvedValue([stored] as never);
  expect((await post(bid)).status).toBe(200);
  expect((await post({ ...bid, amount: 12 })).status).toBe(409);
  expect(db.dataroomBid.create).not.toHaveBeenCalled();
});
