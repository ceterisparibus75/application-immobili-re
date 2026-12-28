import { describe, it, expect, vi } from "vitest";
import { safeCallbackUrl, resumeAfterSecondFactor, navigateAfterSecondFactor } from "./safe-callback-url";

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

it("ne reprend que les deux parcours prévus après validation du code", () => {
  expect(resumeAfterSecondFactor("drive")).toBe("/documents/drive");
  expect(resumeAfterSecondFactor("powens")).toBe("/banque/reprise");
  expect(resumeAfterSecondFactor("//example.invalid")).toBeNull();
  expect(resumeAfterSecondFactor(null)).toBeNull();
});

it.each([
  ["", "/proprietaire", "/proprietaire"],
  ["", undefined, "/dashboard"],
  ["?resume=drive", "/proprietaire", "/documents/drive"],
  ["?resume=powens", "/proprietaire", "/banque/reprise"],
  ["?resume=autre", "/proprietaire", "/proprietaire"],
  ["?resume=%2F%2Fexample.invalid", "//example.invalid", "/dashboard"],
] as const)("effectue une seule navigation complète après MFA (%s, %s)", (search, redirectTo, target) => {
  const assign = vi.fn();
  navigateAfterSecondFactor(redirectTo, { search, assign });
  expect(assign).toHaveBeenCalledExactlyOnceWith(target);
});
