// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Garde-fou : toute page de l'espace (app) qui lit la société active depuis
 * l'en-tête `x-society-id` ou le cookie `active-society-id` doit vérifier
 * l'appartenance de l'utilisateur (la layout ne protège pas les navigations
 * côté client qui ne rendent que le segment de la page).
 */
const APP_DIR = join(process.cwd(), "src", "app", "(app)");

function listPages(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return listPages(full);
    return entry === "page.tsx" ? [full] : [];
  });
}

describe("pages (app) — vérification de la société active", () => {
  const pages = listPages(APP_DIR).filter((file) => {
    const src = readFileSync(file, "utf8");
    // Les composants client ne lisent pas la base : hors périmètre.
    if (/^\s*["']use client["']/.test(src)) return false;
    return /["'](x-society-id|active-society-id)["']/.test(src);
  });

  it("trouve des pages concernées", () => {
    expect(pages.length).toBeGreaterThan(50);
  });

  it.each(pages.map((file) => [relative(APP_DIR, file), file]))("%s vérifie l'appartenance", (_name, file) => {
    const src = readFileSync(file, "utf8");
    expect(/requirePageSociety(Access|Context)\(|requireSocietyAccess\(/.test(src)).toBe(true);
  });
});
