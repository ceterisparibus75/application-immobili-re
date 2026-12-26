/// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { saveSignatureLimits, unlinkSignatureAccount } from "./signature-center";

const m = vi.hoisted(() => ({ auth: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: m.auth }));
vi.mock("@/lib/audit", () => ({ createAuditLog: m.audit }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://test.invalid" } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "active" }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Error(url);
  },
}));

beforeEach(() => {
  m.auth.mockReset().mockResolvedValue({ userId: "admin", societyId: "active" });
  db.society.findFirstOrThrow.mockResolvedValue({ id: "active" } as never);
});
function fields() {
  const v = new FormData();
  v.set("unit", "4,80");
  v.set("budget", "100");
  v.set("quota", "20");
  return v;
}
it("refuse les formulaires d’une autre société et les gestionnaires sans droit d’administration", async () => {
  await expect(saveSignatureLimits("other", fields())).rejects.toThrow("notice=failure");
  expect(m.auth).not.toHaveBeenCalled();
  m.auth.mockRejectedValueOnce(Error());
  await expect(saveSignatureLimits("active", fields())).rejects.toThrow("notice=failure");
  expect(db.signatureWorkspace.upsert).not.toHaveBeenCalled();
});
it("enregistre les seuils en centimes indépendamment de la liaison", async () => {
  await expect(saveSignatureLimits("active", fields())).rejects.toThrow("notice=saved");
  expect(m.auth).toHaveBeenCalledWith("active", {
    minRole: "ADMIN_SOCIETE",
    module: "documents",
    permission: "write",
  });
  expect(db.signatureWorkspace.upsert.mock.calls[0][0].update).toEqual({
    unitCents: 480,
    monthlyBudgetCents: 10000,
    monthlyQuota: 20,
  });
});
it("dissocie le compte et annule une autorisation en cours sans effacer le budget", async () => {
  await expect(unlinkSignatureAccount("active")).rejects.toThrow("notice=removed");
  const args = db.signatureWorkspace.updateMany.mock.calls[0][0];
  expect(args).toMatchObject({
    where: { societyId: "active" },
    data: { credentials: null, oauthStateHash: null, oauthUserId: null, oauthExpiresAt: null },
  });
  expect(args.data).not.toHaveProperty("monthlyQuota");
});
