import { describe, expect, it } from "vitest";
import {
  isAllowedTemporaryPath,
  isSafeStoragePath,
  isSocietyDocumentPath,
  normalizeRequestedStoragePath,
} from "./storage-paths";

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

const ENCODED_TRAVERSALS = [
  ["simple", "temp/user-1/%2e%2e/user-2/acte.pdf"],
  ["majuscules", "temp/user-1/%2E%2E/user-2/acte.pdf"],
  ["mixte", "temp/user-1/.%2E/user-2/acte.pdf"],
  ["double", "temp/user-1/%252e%252e/user-2/acte.pdf"],
  ["triple", "temp/user-1/%25252e%25252e/user-2/acte.pdf"],
  ["quadruple", "temp/user-1/%2525252e%2525252e/user-2/acte.pdf"],
  ["barre encodée", "temp/user-1/..%2fuser-2/acte.pdf"],
];

describe("storage-paths — traversée encodée", () => {
  it.each(ENCODED_TRAVERSALS)("isSafeStoragePath refuse l'encodage %s", (_label, path) => {
    expect(isSafeStoragePath(path)).toBe(false);
    expect(isAllowedTemporaryPath(path, ctx)).toBe(false);
  });

  it.each(ENCODED_TRAVERSALS)("normalizeRequestedStoragePath refuse l'encodage %s", (_label, path) => {
    expect(normalizeRequestedStoragePath(path)).toBeNull();
  });

  it("refuse « ? », « # » et les caractères de contrôle", () => {
    expect(isSafeStoragePath("temp/user-1/a.pdf?x=1")).toBe(false);
    expect(isSafeStoragePath("temp/user-1/a.pdf#x")).toBe(false);
    expect(isSafeStoragePath("temp/user-1/a\n.pdf")).toBe(false);
  });

  it("normalizeRequestedStoragePath accepte un chemin propre, même doublement encodé", () => {
    expect(normalizeRequestedStoragePath("documents/soc-1/a b.pdf")).toBe("documents/soc-1/a b.pdf");
    expect(normalizeRequestedStoragePath("documents%2Fsoc-1%2Fa.pdf")).toBe("documents/soc-1/a.pdf");
    expect(normalizeRequestedStoragePath("documents%252Fsoc-1%252Fa.pdf")).toBe("documents/soc-1/a.pdf");
    expect(normalizeRequestedStoragePath("documents/soc-1/%zz.pdf")).toBeNull();
    expect(normalizeRequestedStoragePath(undefined)).toBeNull();
  });
});

