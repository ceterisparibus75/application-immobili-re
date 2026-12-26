// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPgliteDatabase, type PgliteDatabase } from "@/test/pglite-database";
import { POST } from "./route";

const state = vi.hoisted(() => ({
  db: null as unknown, session: vi.fn(), mail: vi.fn(), deferred: async () => {},
}));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/after-response", () => ({
  runAfterResponse: (_: string, job: () => Promise<void>) => { state.deferred = job; },
}));
vi.mock("@/lib/email", () => ({ sendPortalLoginCodeEmail: state.mail }));
vi.mock("@/lib/portal-auth", () => ({ createPortalSession: state.session }));
vi.mock("@/lib/rate-limit", () => {
  const quota = () => ({ limit: async () => ({ success: true }) });
  return { getPortalRatelimit: quota, getPortalCodeRequestRatelimit: quota, getPortalLoginAttemptRatelimit: quota };
});

const email = "contact@example.test";
let pg: PgliteDatabase;
beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.db = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  for (const id of ["a", "b"]) {
    await pg.prisma.society.create({ data: {
      id, name: "SCI", addressLine1: "A", postalCode: "75001", city: "Paris",
      legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    await pg.prisma.tenant.create({ data: {
      id: "loc-" + id, entityType: "PERSONNE_PHYSIQUE", societyId: id,
      email: id === "a" ? email : "b@example.test", firstName: "Test",
      portalAccess: { create: { token: "fixture-" + id } },
    } });
  }
  await pg.prisma.tenantMandataire.create({ data: { id: "m", tenantId: "loc-b", email } });
}, 240_000);
afterAll(async () => { await pg?.close(); });

const submit = (data: object) => POST(new NextRequest("https://app.test/api/portal/login", {
  method: "POST", body: JSON.stringify({ email, ...data }), headers: { "content-type": "application/json" },
}));
async function choose() {
  const start = await submit({});
  expect(await start.json()).toEqual({ codeSent: true });
  await state.deferred();
  const { code } = state.mail.mock.calls.at(-1)![0];
  const response = await submit({ code });
  const result = await response.json();
  expect(result.choices).toEqual(["SCI — Test — Paris — Dossier 1 · loc-a", "SCI — Test — Paris — Dossier 2 · loc-b"]);
  expect((await submit({ code })).status).toBe(400);
  return result.ticket;
}

it("ouvre le dossier mandaté une seule fois après contrôle du code", async () => {
  const ticket = await choose();
  const results = await Promise.all([submit({ ticket, index: 1 }), submit({ ticket, index: 1 })]);
  expect(results.map(r => r.status).sort()).toEqual([200, 400]);
  expect(state.session).toHaveBeenCalledExactlyOnceWith("loc-b", email, "b");
});

it("invalide le choix quand le mandat est retiré entre les deux écrans", async () => {
  const ticket = await choose();
  state.session.mockClear();
  await pg.prisma.tenantMandataire.update({ where: { id: "m" }, data: { canAccessPortal: false } });
  expect((await submit({ ticket, index: 1 })).status).toBe(400);
  expect(state.session).not.toHaveBeenCalled();
});
