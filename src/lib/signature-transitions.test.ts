import { describe, expect, it } from "vitest";
import {
  canTransitionSignatureStatus,
  mapDocuSignStatus,
  signatureStatusPredecessors,
} from "./signature-transitions";

describe("transitions des demandes de signature (audit Codex A126)", () => {
  it("COMPLETED, DECLINED et VOIDED sont terminaux", () => {
    for (const terminal of ["COMPLETED", "DECLINED", "VOIDED"] as const) {
      for (const next of ["SENT", "DELIVERED", "COMPLETED", "DECLINED", "VOIDED"] as const) {
        expect(canTransitionSignatureStatus(terminal, next)).toBe(false);
      }
    }
  });

  it("n'autorise que les transitions vers un rang supérieur", () => {
    expect(canTransitionSignatureStatus("SENT", "DELIVERED")).toBe(true);
    expect(canTransitionSignatureStatus("DELIVERED", "SENT")).toBe(false);
    expect(canTransitionSignatureStatus("DELIVERED", "DELIVERED")).toBe(false);
    expect(canTransitionSignatureStatus("CREATING", "COMPLETED")).toBe(true);
    expect(canTransitionSignatureStatus("FAILED", "SENT")).toBe(true);
    expect(signatureStatusPredecessors("DELIVERED")).toEqual(["CREATING", "FAILED", "SENT"]);
  });

  it("un statut DocuSign inconnu n'est pas converti (plus de repli sur SENT)", () => {
    expect(mapDocuSignStatus("Completed")).toBe("COMPLETED");
    expect(mapDocuSignStatus("created")).toBeNull();
    expect(mapDocuSignStatus("authoritativecopy")).toBeNull();
    expect(mapDocuSignStatus(undefined)).toBeNull();
  });
});
