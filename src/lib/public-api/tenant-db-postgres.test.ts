// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "@/test/pglite-database";
import { withApiTenant } from "./tenant-db";
import { buildingSelect, invoiceSelect, leaseSelect, lotSelect, tenantSelect, webhookSelect } from "./serializers";

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
let pg: PgliteDatabase;
const hook = (societyId: string) => ({ societyId, url: "https://example.test", events: ["invoice.created"], secretEncrypted: "fixture" });
beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
  await pg.db.exec(readFileSync("scripts/20261226_api_tenant_rls.sql", "utf8"));
  for (const id of ["a", "b"]) {
    await pg.prisma.building.create({ data: {
      id, societyId: id, name: id, addressLine1: "A", postalCode: "75001", city: "Paris", buildingType: "BUREAU",
    } });
    await pg.prisma.lot.create({ data: { id, buildingId: id, number: id, area: 12, lotType: "BUREAUX" } });
    await pg.prisma.webhook.create({ data: { id, ...hook(id) } });
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });

it("applique le rôle même sans filtres applicatifs et isole les lots liés", async () => {
  for (const id of ["a", "b", "a"]) {
    await withApiTenant(id, async tx => {
      expect(await tx.building.findMany({ select: buildingSelect })).toMatchObject([{ id, _count: { lots: 1 } }]);
      expect(await tx.lot.findMany({ select: lotSelect })).toMatchObject([{ id }]);
      expect(await tx.lot.count({ where: { building: { societyId: id } } })).toBe(1);
      expect(await tx.webhook.findMany({ select: webhookSelect })).toMatchObject([{ id }]);
      expect(await tx.tenant.findMany({ select: tenantSelect, where: { deletedAt: null } })).toEqual([]);
      expect(await tx.lease.findMany({ select: leaseSelect, where: { deletedAt: null } })).toEqual([]);
      expect(await tx.invoice.findMany({ select: invoiceSelect })).toEqual([]);
      expect(await tx.building.count()).toBe(1);
    });
  }
});
it("n'accorde aucun accès implicite sans contexte et rejette une société vide", async () => {
  await expect(withApiTenant(" ", async () => true)).rejects.toThrow("Société invalide");
  await pg.prisma.$transaction(async tx => {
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
  expect(await pg.prisma.webhook.count()).toBe(2);
});
it("libère le rôle et la société après rollback sur la même connexion", async () => {
  await expect(withApiTenant("a", async () => { throw new Error("annulation"); })).rejects.toThrow("annulation");
  expect(await pg.prisma.$queryRaw`SELECT current_user::text AS role, nullif(current_setting('app.current_society_id',true),'') AS scope`)
    .toEqual([{ role: "postgres", scope: null }]);
});
