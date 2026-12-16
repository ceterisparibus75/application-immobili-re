// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A220 (17/12/2026) — le portail locataire n'appelle que des routes du portail.
 *
 * Une route `/api/…` hors `/api/portal` exige une session de gestionnaire : le lien
 * échoue pour le locataire (l'historique des paiements pointait vers
 * `/api/invoices/[id]/pdf`). Ce test parcourt `src/app/portal/**` et
 * `src/components/portal/**` et refuse toute adresse `/api/` qui ne commence pas par
 * `/api/portal`. Exception éventuelle : à ajouter ici, avec sa justification.
 */
const ROOTS = ["src/app/portal", "src/components/portal"];

/** Chemin relatif du fichier → adresses autorisées hors `/api/portal`, avec leur justification. */
const ALLOWED_EXCEPTIONS: Record<string, string[]> = {};

const API_OUTSIDE_PORTAL = /\/api\/(?!portal(?:[/"'`?#]|$))[A-Za-z0-9_\-[\]${}./]*/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("portail — aucun lien vers une route de gestionnaire (A220)", () => {
  const root = process.cwd();
  const files = ROOTS.flatMap((dir) => sourceFiles(join(root, dir)));

  it("trouve les fichiers du portail", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("toute adresse /api/ du portail commence par /api/portal", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(root, file);
      const allowed = ALLOWED_EXCEPTIONS[rel] ?? [];
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        for (const match of line.matchAll(API_OUTSIDE_PORTAL)) {
          if (!allowed.includes(match[0])) offenders.push(`${rel}:${index + 1} ${match[0]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("le motif reconnaît une route de gestionnaire et accepte une route du portail", () => {
    expect("href={`/api/invoices/${id}/pdf`}".match(API_OUTSIDE_PORTAL)).toEqual(["/api/invoices/${id}/pdf"]);
    expect('fetch("/api/storage/view?path=x")'.match(API_OUTSIDE_PORTAL)).toEqual(["/api/storage/view"]);
    expect("href={`/api/portal/invoices/${id}/pdf`}".match(API_OUTSIDE_PORTAL)).toBeNull();
    expect('redirect("/api/portal/logout")'.match(API_OUTSIDE_PORTAL)).toBeNull();
    expect('"/api/portalx/a"'.match(API_OUTSIDE_PORTAL)).not.toBeNull();
  });
});
