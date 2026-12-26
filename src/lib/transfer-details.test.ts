import { it, expect } from "vitest";
import {
  validDirectory,
  hasCollision,
  proposedCategory,
  usageFor,
  presentationSchema,
} from "./transfer-details";
it.each([
  ".",
  "../hors",
  "/absolu",
  "Nord//Plan",
  "NUL",
  "Nord\\Plan",
  "C:/temp",
  " x",
  "a\u202eb",
  "a/".repeat(12) + "x",
])("refuse le dossier %j", (value) => expect(validDirectory(value)).toBe(false));
it("préserve les dossiers, bloque les collisions de noms normalisés", () => {
  expect(validDirectory("Résidence/Étage 3")).toBe(true);
  const f = { name: "Bail.pdf", directory: "Étage" };
  expect(hasCollision([f, { ...f, directory: "Rez-de-chaussée" }])).toBe(false);
  expect(hasCollision([f, { name: "bail.pdf", directory: "E\u0301TAGE" }])).toBe(true);
  expect(hasCollision([f, { name: "Étage" }])).toBe(true);
});
it("limite la présentation à des couleurs connues et au logo de la société", () => {
  expect(presentationSchema.safeParse({ color: "navy", showLogo: true }).success).toBe(true);
  expect(
    presentationSchema.safeParse({ color: "navy", showLogo: true, logo: "https://example.org" }).success,
  ).toBe(false);
  expect(presentationSchema.safeParse({ color: "red", showLogo: true }).success).toBe(false);
});
it("ne facture pas fictivement la GED, les dépôts non confirmés et les transferts clos", () => {
  const file = { size: 1e9, uploaded: true, documentId: null, status: "PENDING" };
  const row = {
    status: "DRAFT",
    collection: true,
    expiresAt: new Date(100),
    files: [file, { ...file, uploaded: false }, { ...file, documentId: "doc" }],
  };
  expect(
    usageFor([row, { ...row, status: "REVOKED" }, { ...row, expiresAt: new Date(0) }], 50, 0.12),
  ).toEqual({ active: 1, received: 1, total: 3e9, stored: 1e9, monthly: 0.12, pending: 2 });
  expect(proposedCategory("DPE - studio.pdf")).toBe("diagnostic");
  expect(proposedCategory("divers.pdf")).toBe("autre");
});
