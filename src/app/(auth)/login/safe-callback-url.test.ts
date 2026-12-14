import { describe, it, expect } from "vitest";
import { safeCallbackUrl } from "./safe-callback-url";

describe("safeCallbackUrl", () => {
  it("accepte un chemin interne", () => {
    expect(safeCallbackUrl("/baux/123?onglet=loyers")).toBe("/baux/123?onglet=loyers");
    expect(safeCallbackUrl("/")).toBe("/");
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\\/evil.example",
    "javascript:alert(1)",
    "evil.example",
    " /proprietaire",
    "/\t/evil.example",
    "/foo\\bar",
    "",
  ])("refuse %j", (value) => {
    expect(safeCallbackUrl(value)).toBe("/proprietaire");
  });

  it("valeur absente → page par défaut", () => {
    expect(safeCallbackUrl(null)).toBe("/proprietaire");
    expect(safeCallbackUrl(undefined)).toBe("/proprietaire");
  });
});
