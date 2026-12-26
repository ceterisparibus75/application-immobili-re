import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock as db } from "@/test/mocks/prisma";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { POST } from "./route";
vi.mock("@/lib/env", () => ({ env: { AUTH_SECRET: "unit-test-portfolio-".repeat(3) } }));
vi.mock("@/lib/dataroom-share-access", () => ({ getDataroomViewer: vi.fn() }));

const until = new Date("2099-01-01");
function item(id: string, name: string) {
  return {
    id,
    email: "buyer@example.com",
    groupId: "A",
    expiresAt: until,
    room: {
      id: name,
      name,
      societyId: "s",
      updatedAt: new Date(),
      shareToken: "private-" + name,
      templateKey: null,
      expiresAt: until,
      groups: [{ id: "A", name: "Acquéreur", permission: "VIEW" }],
    },
  };
}
const a = item("6198cc5a-87b8-40b1-aa63-cde4472cbdfb", "A");
const b = item("83a06329-5789-45f9-af47-e89a92a510aa", "B");
async function open(row: typeof a, cookie = "", verified = true, action = "list") {
  const token = "i-" + row.id;
  vi.mocked(getDataroomViewer).mockResolvedValueOnce({
    dataroom: row.room,
    invite: row,
    group: { id: "A" },
    viewerEmail: row.email,
    viewerEmailVerified: verified,
  } as never);
  return POST(
    new NextRequest("https://example.test/api/dataroom/" + token + "/portfolio", {
      method: "POST",
      headers: { cookie, "x-portfolio": action },
    }),
    { params: Promise.resolve({ token }) },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  db.dataroomInvitation.findMany.mockResolvedValue([a, b] as never);
});
it("refuse avant toute recherche si le courriel n'est pas vérifié", async () => {
  expect((await open(a, "", false)).status).toBe(403);
  expect(db.dataroomInvitation.findMany).not.toHaveBeenCalled();
});
it("n’autorise que les invitations vérifiées indépendamment, sans révéler les secrets", async () => {
  const first = await open(a);
  expect(first.status).toBe(200);
  expect((await first.json()).rooms).toHaveLength(1);
  expect(first.cookies.get("mg-room-list")?.httpOnly).toBe(true);
  const cookie = "mg-room-list=" + first.cookies.get("mg-room-list")!.value;
  const next = await open(b, cookie);
  const rows = (await next.json()).rooms;
  expect(rows.map((r: { name: string }) => r.name)).toEqual(["B", "A"]);
  expect(JSON.stringify(rows)).not.toContain("private-");
  expect(db.dataroomInvitation.findMany).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        email: b.email,
        revokedAt: null,
        room: expect.objectContaining({ societyId: "s", status: "ACTIF" }),
      }),
    }),
  );
  db.dataroomInvitation.findMany.mockResolvedValueOnce([
    b,
    { ...a, room: { ...a.room, shareToken: "changed" } },
  ] as never);
  expect((await (await open(b, cookie)).json()).rooms).toHaveLength(1);
  db.dataroomInvitation.findMany.mockResolvedValueOnce([b] as never);
  expect((await (await open(b, cookie)).json()).rooms).toHaveLength(1);
  expect((await (await open(b, cookie + "invalid")).json()).rooms).toHaveLength(1);
  expect((await open(b, cookie, true, "forget")).cookies.get("mg-room-list")?.maxAge).toBe(0);
});

it("regroupe à la demande les seules invitations envoyées à cette adresse vérifiée dans la société", async () => {
  expect((await open(a, "", false, "sent")).status).toBe(403);
  expect(db.dataroomInvitation.findMany).not.toHaveBeenCalled();
  const res = await open(a, "", true, "sent");
  const payload = await res.json();
  expect(payload.rooms.map((r: { name: string }) => r.name)).toEqual(["A", "B"]);
  expect(Object.keys(payload.rooms[1]).sort()).toEqual(["current", "id", "name", "until"]);
  expect(res.cookies.get("mg-room-list")).toBeUndefined();
  expect(db.dataroomInvitation.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        email: a.email,
        delivery: "SENT",
        revokedAt: null,
        room: expect.objectContaining({ societyId: "s", status: "ACTIF" }),
      }),
    }),
  );
});
