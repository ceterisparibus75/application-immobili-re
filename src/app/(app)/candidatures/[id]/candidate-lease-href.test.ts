import { describe, expect, it } from "vitest";
import { candidateLeaseHref } from "./candidate-lease-href";

describe("candidateLeaseHref (A370)", () => {
  it("transmet le lot et le locataire", () => {
    expect(candidateLeaseHref({ lotId: "lot-1", tenantId: "tenant-1" })).toBe("/baux/nouveau/complet?lotId=lot-1&tenantId=tenant-1");
  });
  it("omet ce qui manque", () => {
    expect(candidateLeaseHref({ lotId: null, tenantId: "tenant-1" })).toBe("/baux/nouveau/complet?tenantId=tenant-1");
    expect(candidateLeaseHref({ lotId: null, tenantId: null })).toBe("/baux/nouveau/complet");
  });
});
