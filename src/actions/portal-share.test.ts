// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { portalShare } from "./portal-share";
import { requireSocietyActionContext } from "@/lib/action-society";
vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "A" }) }) }));
const doc = { id: "D", societyId: "A", tenantId: "T", storagePath: "documents/A/doc.pdf", versionNumber: 1, versions: [] };
beforeEach(() => {
  vi.mocked(requireSocietyActionContext).mockResolvedValue({ userId: "U", societyId: "A" });
  db.document.findFirst.mockResolvedValue(doc as never);
  db.portalDocumentGrant.findMany.mockResolvedValue([]);
  db.tenant.findFirst.mockResolvedValue({ email: "A@example.test", billingEmail: "a@example.test",
    mandataires: [{ email: "b@example.test" }] } as never);
});
it("partage la version exacte, déduplique et journalise", async () => {
  expect(await portalShare("A","D","D","share","T")).toMatchObject({ count: 2 });
  expect(requireSocietyActionContext).toHaveBeenCalledWith("A",{ minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
  expect(db.portalDocumentGrant.upsert).toHaveBeenCalledTimes(2);
  expect(db.auditLog.create).toHaveBeenCalledOnce();
});
it("révoque même une version expirée", async () => {
  db.portalDocumentGrant.updateMany.mockResolvedValue({ count: 1 });
  expect(await portalShare("A","D","D","revoke")).toMatchObject({ count: 0 });
  expect(db.auditLog.create).toHaveBeenCalledOnce();
});
it.each([{ bankRestricted: true },{ expiresAt: new Date(0) },{ tenantId: "X" },{ societyId: "B" },
 { versions: [{ ...doc, id: "V", versionNumber: 2 }] }])("refuse un document non partageable", async change => {
  db.document.findFirst.mockResolvedValue({ ...doc, ...change } as never);
  expect(await portalShare("A","D","D","share","T")).toBeNull();
  expect(db.portalDocumentGrant.upsert).not.toHaveBeenCalled();
});
it("refuse une autre société et un rôle insuffisant", async () => {
  expect(await portalShare("B","D","D","revoke")).toBeNull();
  vi.mocked(requireSocietyActionContext).mockRejectedValueOnce(new Error());
  expect(await portalShare("A","D","D","revoke")).toBeNull();
  expect(db.portalDocumentGrant.updateMany).not.toHaveBeenCalled();
});

it("exige un nouveau partage pour la nouvelle version et la nouvelle adresse habilitée", async () => {
  db.document.findFirst.mockResolvedValue({ ...doc, versions: [
    { ...doc, id: "V2", versionNumber: 2, storagePath: "documents/A/v2.pdf" },
  ] } as never);
  db.portalDocumentGrant.findMany.mockResolvedValue([{ versionId: "D", email: "a@example.test" }] as never);
  expect(await portalShare("A","D","V2","status")).toMatchObject({ count: 1 });
  expect(db.portalDocumentGrant.upsert).not.toHaveBeenCalled();
  expect(await portalShare("A","D","V2","share","T")).toMatchObject({ count: 2 });
  expect(db.portalDocumentGrant.updateMany).toHaveBeenCalledBefore(db.portalDocumentGrant.upsert);
  expect(db.portalDocumentGrant.upsert).toHaveBeenCalledWith(expect.objectContaining({
    create: expect.objectContaining({ email: "b@example.test", versionId: "V2", tenantId: "T" }),
    update: expect.objectContaining({ versionId: "V2" }),
  }));
});
