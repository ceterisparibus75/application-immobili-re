/// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock as db } from "./mocks/prisma";
import { buildMembership } from "./factories";
import { GET as contacts } from "@/app/api/contacts/route";
import { GET as contact } from "@/app/api/contacts/[id]/route";
import { GET as templates } from "@/app/api/lease-templates/route";
import { GET as search } from "@/app/api/search/route";
import { GET as breadcrumb } from "@/app/api/breadcrumb/route";

const current = vi.hoisted(() => ({ society: "A" }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "reader" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: current.society }) }) }));
vi.mock("@/lib/email", () => ({ sendNewUserEmail: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const id = "clh3x2z4k0001qh8g7z1y2v3t";
const loanId = "clh3x2z4k0002qh8g7z1y2v3t";
const get = (path: string) => new NextRequest("https://app.test/api/" + path);
const person = { id, name: "Camille" };
const template = { id: "model", name: "Habitation" };
const directory = [
  ["GET contacts", () => contacts(get("contacts?type=PRESTATAIRE")), db.contact.findMany, "A",
    { isActive: true, contactType: "PRESTATAIRE" }, { data: [person] }],
  ["GET contacts/[id]", () => contact(get("contacts/" + id), { params: Promise.resolve({ id }) }),
    db.contact.findFirst, "A", { id }, person],
  ["GET lease-templates", () => templates(get("lease-templates?leaseType=HABITATION")),
    db.leaseTemplate.findMany, "B", { isActive: true, leaseType: "HABITATION" }, { data: [template] }],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  db.society.findUnique.mockResolvedValue(null);
  const rows = [
    buildMembership("LECTURE", { userId: "reader", societyId: "A", modulePermissions: {
      dashboard: ["read"], contacts: ["read"], documents: ["read"], baux: ["write"],
    } }),
    buildMembership("LECTURE", { userId: "reader", societyId: "B", modulePermissions: {
      dashboard: ["read"], banque: ["read"], baux: ["read"], contacts: ["write"], documents: ["write"],
    } }),
    buildMembership("LECTURE", { userId: "reader", societyId: "C", modulePermissions: {
      documents: ["read"], contacts: ["read"],
    } }),
  ];
  db.userSociety.findUnique.mockImplementation((async ({ where }: {
    where: { userId_societyId: { userId: string; societyId: string } };
  }) => rows.find(row => row.userId === where.userId_societyId.userId &&
    row.societyId === where.userId_societyId.societyId) ?? null) as never);
  db.contact.findMany.mockResolvedValue([person] as never);
  db.contact.findFirst.mockResolvedValue(person as never);
  db.leaseTemplate.findMany.mockResolvedValue([template] as never);
  db.loan.findFirst.mockResolvedValue({ label: "Prêt B" } as never);
  db.document.findMany.mockResolvedValue([{ id, fileName: "Bail.pdf", category: "lease" }] as never);
});

for (const [name, invoke, query, allowed, where, body] of directory) {
  it.each(["A", "B", "hors périmètre"])(name + " dans %s", async societyId => {
    current.society = societyId;
    const result = await invoke();
    if (societyId === allowed) {
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual(body);
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ where: { societyId, ...where } }));
    } else {
      expect(result.status).toBe(403);
      expect(query).not.toHaveBeenCalled();
    }
  });
}

it.each(["A", "B", "C"])("GET search — recherche de documents dans %s", async society => {
  current.society = society;
  const response = await search(get("search?q=bail&type=document"));
  expect(response.status).toBe(society === "C" ? 403 : 200);
  if (society === "A") {
    expect((await response.json()).data).toEqual([expect.objectContaining({ id, title: "Bail.pdf" })]);
    expect(db.document.findMany).toHaveBeenCalled();
    for (const [args] of db.document.findMany.mock.calls) {
      expect(args?.where).toMatchObject({ societyId: "A", deletedAt: null });
    }
  } else {
    if (society === "B") expect(await response.json()).toEqual({ data: [] });
    expect(db.document.findMany).not.toHaveBeenCalled();
  }
});

it("GET breadcrumb — le même utilisateur change de société et retrouve ses libellés au retour", async () => {
  for (const society of ["A", "B", "C", "A"]) {
    current.society = society;
    db.contact.findFirst.mockClear();
    db.loan.findFirst.mockClear();
    const response = await breadcrumb(get(`breadcrumb?path=/contacts/${id}/emprunts/${loanId}`));
    expect(response.status).toBe(society === "C" ? 403 : 200);
    expect(await response.json()).toEqual(society === "A" ? { 1: "Camille" } : society === "B" ? { 3: "Prêt B" } : {});
    if (society !== "C") expect(response.headers.get("cache-control")).toContain("no-store");
    if (society === "A") {
      expect(db.contact.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id, societyId: society } }));
    } else expect(db.contact.findFirst).not.toHaveBeenCalled();
    if (society === "B") {
      expect(db.loan.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: loanId, societyId: society } }));
    } else expect(db.loan.findFirst).not.toHaveBeenCalled();
  }
});
