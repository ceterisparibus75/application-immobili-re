import { describe, expect, it } from "vitest";
import { formatFileSize } from "./file-size";

describe("formatFileSize — taille de fichier en français (18/12/2026)", () => {
  it("petits fichiers en Ko avec virgule décimale", () => {
    expect(formatFileSize(820)).toBe("0,8 Ko");
    expect(formatFileSize(12_698)).toBe("12,4 Ko");
    expect(formatFileSize(12_288)).toBe("12 Ko");
    expect(formatFileSize(1)).toBe("0,1 Ko");
    expect(formatFileSize(0)).toBe("0 Ko");
  });

  it("Mo et Go, bascule quand l'arrondi atteint 1 024", () => {
    expect(formatFileSize(1_258_291)).toBe("1,2 Mo");
    expect(formatFileSize(1024 * 1024 - 1)).toBe("1 Mo");
    expect(formatFileSize(10 * 1024 * 1024)).toBe("10 Mo");
    expect(formatFileSize(1023 * 1024)).toBe("1023 Ko");
    expect(formatFileSize(3 * 1024 ** 3)).toBe("3 Go");
  });

  it("taille inconnue ou invalide : tiret", () => {
    expect(formatFileSize(null)).toBe("—");
    expect(formatFileSize(undefined)).toBe("—");
    expect(formatFileSize(-5)).toBe("—");
    expect(formatFileSize(Number.NaN)).toBe("—");
  });
});
