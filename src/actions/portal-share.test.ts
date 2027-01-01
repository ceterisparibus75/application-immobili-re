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
