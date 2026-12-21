import { afterEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { isBankDocument } from "./bank-document";
import { processSupplierRequests } from "./supplier-bank-change";
import { eligibleBankApprover } from "./bank-approval";
import { GET as bank } from "@/app/api/bank-job-health/route";
import { GET as security } from "@/app/api/security-health/route";
import { probeAuthorized } from "./probe-auth";

vi.mock("./bank-change", () => ({ BANK_CHANGE_DELAY_MS: 172800000, sendBankChangeAlerts: vi.fn().mockResolvedValue(true) }));
vi.mock("./bank-approval", async importOriginal => ({
  ...await importOriginal<typeof import("./bank-approval")>(), eligibleBankApprover: vi.fn(),
}));

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("protège aussi les versions et les fichiers XML bancaires", () => {
  expect(isBankDocument({ storagePath: "documents/s/SEPA/lot" })).toBe(true);
  expect(isBankDocument({ versions: [{ fileName: "ordre.XML" }] })).toBe(true);
  expect(isBankDocument({ fileName: "bail.pdf" })).toBe(false);
});

it("refuse les deux sondes sans jeton dédié avant toute lecture", async () => {
  const request = new Request("https://example.invalid/");
  vi.stubEnv("MYGESTIA_PROBE_TOKEN", "");
  expect((await bank(request)).status).toBe(401);
  const token = "x".repeat(40);
  vi.stubEnv("MYGESTIA_PROBE_TOKEN", token);
  expect((await security(request)).status).toBe(401);
  expect(prismaMock.bankJobStatus.findUnique).not.toHaveBeenCalled();
  expect(probeAuthorized(new Request(request, { headers: { authorization: "Bearer " + token } }))).toBe(true);
});

it.each([[null, true, 0], ["a", true, 0], ["b", false, 0], ["b", true, 1]] as const)(
  "contrôle à échéance le second administrateur %s éligible %s", async (approver, eligible, count) => {
    vi.stubEnv("MYGESTIA_BANK_DUAL_APPROVAL", "enabled");
    vi.mocked(eligibleBankApprover).mockResolvedValue(eligible);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([{ id: "i", societyId: "s", pendingBankRequestId: "r",
      pendingBankAlertSentAt: new Date(), pendingBankRequestedBy: "a", pendingBankApprovedBy: approver }] as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 });
    expect((await processSupplierRequests()).applied).toBe(count);
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledTimes(count);
    if (count) expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ societyId: "s", pendingBankRequestId: "r", pendingBankApprovedBy: "b" }),
      data: expect.objectContaining({ pendingBankApprovedBy: null }),
    }));
  });
