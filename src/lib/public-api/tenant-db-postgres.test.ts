// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { createPgliteDatabase } from "@/test/pglite-database";
import { createWebhookForSociety, deleteWebhookForSociety } from "@/lib/webhooks/manage";
import { GET as buildings } from "@/app/api/v1/buildings/route";
import { GET as detail } from "@/app/api/v1/buildings/[id]/route";
import { GET as lots } from "@/app/api/v1/lots/route";
import { GET as tenants } from "@/app/api/v1/tenants/route";
import { GET as leases } from "@/app/api/v1/leases/route";
import { GET as invoices } from "@/app/api/v1/invoices/route";
import { GET as webhooks } from "@/app/api/v1/webhooks/route";
import { withApiTenant } from "./tenant-db";
import { buildingSelect, invoiceSelect, leaseSelect, lotSelect, tenantSelect, webhookSelect } from "./serializers";

const state = vi.hoisted(() => ({ prisma: null as unknown, societyId: "a" }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/public-api/auth", () => ({
  withPublicApi: (_req: Request, _options: unknown, handler: (ctx: { societyId: string }) => unknown) =>
    handler({ societyId: state.societyId }),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/encryption", () => ({ encrypt: () => "fixture" }));
vi.mock("@/lib/webhooks/url-safety", () => ({ checkWebhookUrl: (url: string) => ({ ok: true, url: new URL(url) }) }));

const real = process.env.RLS_POOL_TEST === "1";
const hook = (societyId: string) => ({ societyId, url: "https://example.test", events: ["invoice.created"], secretEncrypted: "fixture" });
let owner: PrismaClient;
let runtime: PrismaClient;
let close: () => Promise<void>;
function connect(connectionString: string) {
  const url = new URL(connectionString);
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/mygestia_rls_ci" || url.search) {
    throw new Error("Seule la base locale de test RLS est admise");
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 5 }) });
}
beforeAll(async () => {
  if (real) {
    owner = connect(process.env.RLS_OWNER_URL!);
    runtime = connect(process.env.RLS_APP_URL!);
    close = async () => { await Promise.all([owner.$disconnect(), runtime.$disconnect()]); };
    expect(await runtime.$queryRaw`SELECT current_user::text AS role`).toEqual([{ role: "mygestia_rls_ci_app" }]);
    expect(await owner.society.count()).toBe(0);
  } else {
    const pg = await createPgliteDatabase();
    close = pg.close;
    runtime = owner = pg.prisma;
    await pg.db.exec("SET session_replication_role = origin");
    await pg.db.exec(readFileSync("scripts/20261226_api_tenant_rls.sql", "utf8"));
  }
  state.prisma = runtime;
  for (const id of ["a", "b"]) {
    await owner.society.create({ data: {
      id, name: id, legalForm: "SCI", addressLine1: "A", postalCode: "75001", city: "Paris", taxRegime: "IS", vatRegime: "TVA",
    } });
    await owner.building.create({ data: {
      id, societyId: id, name: id, addressLine1: "A", postalCode: "75001", city: "Paris", buildingType: "BUREAU",
    } });
    await owner.lot.create({ data: { id, buildingId: id, number: id, area: 12, lotType: "BUREAUX" } });
    await owner.tenant.create({ data: { id, societyId: id, entityType: "PERSONNE_MORALE", companyName: id, email: id + "@example.test" } });
    await owner.lease.create({ data: {
      id, societyId: id, lotId: id, tenantId: id, leaseType: "COMMERCIAL_369", status: "EN_COURS",
      startDate: new Date("2025-01-01"), endDate: new Date("2033-12-31"),
      baseRentHT: 800, currentRentHT: 800, depositAmount: 1600,
    } });
    for (const day of [1, 2]) {
      await owner.invoice.create({ data: {
        id: id+day, societyId: id, tenantId: id, leaseId: id, invoiceType: "APPEL_LOYER", status: "VALIDEE",
        invoiceNumber: id+day, issueDate: new Date(Date.UTC(2025, 1, day)), dueDate: new Date("2025-02-10"),
        totalHT: 800, totalVAT: 160, totalTTC: 960,
      } });
    }
    await owner.webhook.create({ data: { id, ...hook(id) } });
  }
}, 240_000);
afterAll(async () => { await close?.(); });

it("applique le rôle même sans filtres applicatifs et isole les lots liés", async () => {
  for (const id of ["a", "b", "a"]) {
    await withApiTenant(id, async tx => {
      expect(await tx.building.findMany({ select: buildingSelect })).toMatchObject([{ id, _count: { lots: 1 } }]);
      expect(await tx.lot.findMany({ select: lotSelect })).toMatchObject([{ id }]);
      expect(await tx.lot.count({ where: { building: { societyId: id } } })).toBe(1);
      expect(await tx.webhook.findMany({ select: webhookSelect })).toMatchObject([{ id }]);
      expect(await tx.tenant.findMany({ select: tenantSelect, where: { deletedAt: null } })).toMatchObject([{ id }]);
      expect(await tx.lease.findMany({ select: leaseSelect, where: { deletedAt: null } })).toMatchObject([{ id }]);
      expect(await tx.invoice.findMany({ select: invoiceSelect, orderBy: { id: "asc" } })).toMatchObject([{ id: id+"1" }, { id: id+"2" }]);
      expect(await tx.building.count()).toBe(1);
    });
  }
});
it("n'accorde aucun accès implicite sans contexte et rejette une société vide", async () => {
  await expect(withApiTenant(" ", async () => true)).rejects.toThrow("Société invalide");
  await runtime.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL ROLE mygestia_api_tenant`;
    expect(await tx.building.count()).toBe(0);
  });
});
it("autorise seulement la création et la suppression du webhook de la société", async () => {
  await withApiTenant("a", async tx => {
    const row = await tx.webhook.create({ data: hook("a"), select: webhookSelect });
    expect((await tx.webhook.deleteMany({ where: { id: row.id } })).count).toBe(1);
    expect((await tx.webhook.deleteMany({ where: { id: "b" } })).count).toBe(0);
  });
  await expect(withApiTenant("a", tx => tx.webhook.create({ data: hook("b"), select: webhookSelect }))).rejects.toThrow();
  expect(await owner.webhook.count()).toBe(2);
});
it("libère le rôle et la société après rollback sur la même connexion", async () => {
  await expect(withApiTenant("a", async () => { throw new Error("annulation"); })).rejects.toThrow("annulation");
  expect(await runtime.$queryRaw`SELECT current_user::text AS role, nullif(current_setting('app.current_society_id',true),'') AS scope`)
    .toEqual([{ role: real ? "mygestia_rls_ci_app" : "postgres", scope: null }]);
});

it("exécute les sept lectures métier avec filtres, pagination et détail absent", async () => {
  const req = (search = "") => new Request("https://example.test/" + search);
  for (const id of ["a", "b"]) {
    state.societyId = id;
    const other = id === "a" ? "b" : "a";
    for (const route of [buildings, lots, tenants, leases, webhooks]) {
      expect(await (await route(req())).json()).toMatchObject({ data: [{ id }], meta: { total: 1 } });
    }
    expect(await (await lots(req("?buildingId="+other))).json()).toMatchObject({ data: [], meta: { total: 0 } });
    expect(await (await invoices(req("?pageSize=1&page=2&status=VALIDEE"))).json())
      .toMatchObject({ data: [{ id: id+"1" }], meta: { page: 2, total: 2, totalPages: 2 } });
    expect(await (await invoices(req("?from=2025-02-02&to=2025-02-02"))).json())
      .toMatchObject({ data: [{ id: id+"2" }], meta: { total: 1 } });
    const get = (key: string) => detail(req(), { params: Promise.resolve({ id: key }) });
    expect(await (await get(id)).json()).toMatchObject({ data: { id } });
    expect((await get(other)).status).toBe(404);
    expect((await get("absent")).status).toBe(404);
  }
});

it("limite à dix les créations simultanées et restitue la place après suppression", async () => {
  await owner.webhook.createMany({ data: Array.from({ length: 8 }, () => hook("a")) });
  const create = (id: string) => createWebhookForSociety(id, { url: "https://example.test", events: ["invoice.created"] }, {});
  // En PostgreSQL, retenir la société A jusqu’à ce que deux connexions
  // distinctes attendent le même verrou. B doit pouvoir finir entre-temps.
  const start = () => Promise.all([create("a"), create("a"), create("b")]);
  let pending: ReturnType<typeof start> | undefined;
  if (real) {
    await owner.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('a', 81203))`;
      const first = create("a");
      const second = create("a");
      const other = create("b");
      pending = Promise.all([first, second, other]);
      expect((await other).ok).toBe(true);
      await vi.waitFor(async () => {
        const rows = await tx.$queryRaw<{ waiting: number }[]>`
          SELECT count(DISTINCT w.pid)::int AS waiting FROM pg_locks w
          JOIN pg_locks h USING (locktype, database, classid, objid, objsubid)
          WHERE h.pid=pg_backend_pid() AND h.locktype='advisory' AND h.granted AND NOT w.granted`;
        expect(rows[0].waiting).toBe(2);
      }, { timeout: 2500 });
    });
  }
  const results = await (pending ?? start());
  expect(results[2].ok).toBe(true);
  expect(results.filter(x => !x.ok)).toMatchObject([{ code: "WEBHOOK_LIMIT" }]);
  expect(await owner.webhook.count({ where: { societyId: "a" } })).toBe(10);
  const win = results.slice(0, 2).find(x => x.ok);
  if (!win?.ok) throw new Error("Création attendue");
  expect(await deleteWebhookForSociety("b", win.webhook.id, {})).toBe(false);
  expect(await deleteWebhookForSociety("a", win.webhook.id, {})).toBe(true);
  expect((await create("a")).ok).toBe(true);
});
