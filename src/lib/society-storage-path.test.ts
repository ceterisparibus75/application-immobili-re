import { describe, expect, it } from "vitest";
import { isSocietyStoragePath, storageViewUrl } from "./society-storage-path";

describe("isSocietyStoragePath", () => {
  it("accepte un chemin sous le préfixe de la société", () => {
    expect(isSocietyStoragePath("documents/soc-1/versions/1_a.pdf", "documents", "soc-1")).toBe(true);
    expect(isSocietyStoragePath("diagnostics/soc-1/1_dpe.pdf", "diagnostics", "soc-1")).toBe(true);
  });

  it.each([
    ["documents/soc-2/a.pdf"],
    ["documents/soc-1"],
    ["documents/soc-1/"],
    ["documents/soc-10/a.pdf"],
    ["diagnostics/soc-1/a.pdf"],
    ["/documents/soc-1/a.pdf"],
    ["documents/soc-1/../soc-2/a.pdf"],
    ["documents/soc-1/./a.pdf"],
    ["documents/soc-1//a.pdf"],
    ["documents/soc-1/%2e%2e/soc-2/a.pdf"],
    ["documents\\soc-1\\a.pdf"],
    ["documents/soc-1/a\0.pdf"],
    [""],
  ])("refuse %j", (path) => {
    expect(isSocietyStoragePath(path, "documents", "soc-1")).toBe(false);
  });

  it("refuse une valeur non textuelle", () => {
    expect(isSocietyStoragePath(undefined, "documents", "soc-1")).toBe(false);
    expect(isSocietyStoragePath(42, "documents", "soc-1")).toBe(false);
  });

  it("construit l'URL interne de consultation", () => {
    expect(storageViewUrl("documents/soc-1/a b.pdf")).toBe(
      "/api/storage/view?path=documents%2Fsoc-1%2Fa%20b.pdf"
    );
  });
});
