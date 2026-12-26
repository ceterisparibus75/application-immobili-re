import { it, expect } from "vitest";
import { proofWhere } from "./dataroom-proof-search";
const now = new Date("2026-03-31T12:00:00Z");
const search = (mode: string, all = false, query = "") => proofWhere("s", "d", all, { query, mode }, now);
it("applique le délai exact de sept jours avant pagination au seul dossier", () => {
  expect(search("stalled")).toEqual({
    societyId: "s",
    dataroomId: "d",
    status: { in: ["SENT", "DELIVERED"] },
    createdAt: { lte: new Date("2026-03-24T12:00:00Z") },
  });
});
it("ne confond pas anomalie et contrôle absent et conserve la société", () => {
  expect(search("failed", true)).toEqual({ societyId: "s", status: "COMPLETED", integrityValid: false });
  expect(search("unchecked")).toMatchObject({ societyId: "s", dataroomId: "d", integrityValid: null });
});
it("recherche des caractères littéraux et borne le filtre", () => {
  expect(search("any", false, " a_b% ").OR?.[0]).toEqual({
    email: { contains: "a\\_b\\%", mode: "insensitive" },
  });
  expect(() => search("any", false, "a".repeat(121))).toThrow();
  expect(() => search("unknown")).toThrow();
});
