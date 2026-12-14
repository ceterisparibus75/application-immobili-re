import { describe, it, expect } from "vitest";
import { escapeHtml } from "./html-escape";

describe("escapeHtml", () => {
  it("échappe les caractères spéciaux HTML", () => {
    expect(escapeHtml(`<a href="x" onclick='y'>A & B</a>`)).toBe(
      "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;A &amp; B&lt;/a&gt;"
    );
  });

  it("renvoie une chaîne vide pour null / undefined et convertit les nombres", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(42)).toBe("42");
  });
});
