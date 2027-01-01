import { describe, expect, it, vi } from "vitest";
import { archiveImportedLeasePdf } from "./import-archive";

const pdf = new File(["%PDF"], "bail.pdf", { type: "application/pdf" });
const target = { societyId: "soc-1", leaseId: "lease-1", lotId: "lot-1" };

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("archiveImportedLeasePdf (A209)", () => {
  it("signale l'échec quand le dépôt du PDF répond HTTP 500", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(500, { error: "Erreur lors de l upload" }));
    const outcome = await archiveImportedLeasePdf(pdf, target, fetchMock as unknown as typeof fetch);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toContain("Erreur lors de l upload");
  });

  it("signale l'échec réseau", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const outcome = await archiveImportedLeasePdf(pdf, target, fetchMock as unknown as typeof fetch);
    expect(outcome.ok).toBe(false);
  });

  it("succès : PDF rattaché au bail et au lot créés", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, { success: true, document: { id: "doc-1" } }));
    const outcome = await archiveImportedLeasePdf(pdf, target, fetchMock as unknown as typeof fetch);
    expect(outcome).toEqual({ ok: true, documentId: "doc-1" });
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect(body.get("leaseId")).toBe("lease-1");
    expect(body.get("lotId")).toBe("lot-1");
    expect(body.get("category")).toBe("bail");
  });
});
