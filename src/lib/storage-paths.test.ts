import { describe, expect, it } from "vitest";
import { isAllowedTemporaryPath, isSafeStoragePath, isSocietyDocumentPath } from "./storage-paths";

const ctx = { societyId: "soc-1", userId: "user-1" };

describe("storage-paths", () => {
  it("accepte les chemins temporaires de l'appelant", () => {
    expect(isAllowedTemporaryPath("temp/user-1/1700_acte.pdf", ctx)).toBe(true);
    expect(isAllowedTemporaryPath("temp/soc-1/import/abc_bail.pdf", ctx)).toBe(true);
  });

  it("refuse les chemins d'autrui, hors temp ou avec traversée", () => {
    expect(isAllowedTemporaryPath("temp/user-2/acte.pdf", ctx)).toBe(false);
    expect(isAllowedTemporaryPath("temp/soc-2/import/bail.pdf", ctx)).toBe(false);
    expect(isAllowedTemporaryPath("temp/soc-1/autre/bail.pdf", ctx)).toBe(false);
    expect(isAllowedTemporaryPath("documents/soc-1/general/bail.pdf", ctx)).toBe(false);
    expect(isAllowedTemporaryPath("temp/user-1/../user-2/acte.pdf", ctx)).toBe(false);
    expect(isAllowedTemporaryPath("temp/user-1//acte.pdf", ctx)).toBe(false);
    expect(isAllowedTemporaryPath(undefined, ctx)).toBe(false);
    expect(isAllowedTemporaryPath({ path: "temp/user-1/a" }, ctx)).toBe(false);
  });

  it("valide les documents d'un dossier de la société", () => {
    expect(isSocietyDocumentPath("documents/soc-1/emprunts/1_pret.pdf", "soc-1", "emprunts")).toBe(true);
    expect(isSocietyDocumentPath("documents/soc-2/emprunts/1_pret.pdf", "soc-1", "emprunts")).toBe(false);
    expect(isSocietyDocumentPath("documents/soc-1/emprunts/../leases/b.pdf", "soc-1", "emprunts")).toBe(false);
  });

  it("refuse les chemins absolus, avec barre oblique inverse ou octet nul", () => {
    expect(isSafeStoragePath("/temp/user-1/a.pdf")).toBe(false);
    expect(isSafeStoragePath("temp\\user-1\\a.pdf")).toBe(false);
    expect(isSafeStoragePath("temp/user-1/a\0.pdf")).toBe(false);
    expect(isSafeStoragePath("")).toBe(false);
  });
});
