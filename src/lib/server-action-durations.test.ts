import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_ACTION_DURATION_SEGMENTS } from "./server-action-durations";

const ROOT = process.cwd();

function declaredMaxDuration(file: string): number | null {
  const source = readFileSync(path.join(ROOT, file), "utf8");
  const match = source.match(/^export const maxDuration = (\d+);/m);
  return match ? Number(match[1]) : null;
}

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("durée maximale des actions serveur IA", () => {
  for (const { action, maxDuration, segments } of SERVER_ACTION_DURATION_SEGMENTS) {
    for (const segment of segments) {
      it(`${action} : ${segment} déclare ${maxDuration} s`, () => {
        expect(declaredMaxDuration(segment)).toBe(maxDuration);
      });
    }
  }
});

describe("routes IA : maxDuration déclaré et transmis aux nouveaux essais", () => {
  const routes = listFiles(path.join(ROOT, "src/app/api")).filter((file) =>
    readFileSync(file, "utf8").includes("routeRetryOptions("),
  );

  it("trouve les routes qui bornent leurs nouveaux essais", () => {
    expect(routes.length).toBeGreaterThan(0);
  });

  for (const file of routes) {
    const relative = path.relative(ROOT, file);
    it(`${relative} déclare maxDuration et le passe à routeRetryOptions`, () => {
      const source = readFileSync(file, "utf8");
      expect(source).toMatch(/^export const maxDuration = \d+;/m);
      expect(source).not.toContain("UNDECLARED_ROUTE_DURATION_S");
      for (const call of source.match(/routeRetryOptions\([^)]*\)/g) ?? []) {
        expect(call).toBe("routeRetryOptions(maxDuration)");
      }
    });
  }

  it("aucune action serveur ne se replie sur la durée non déclarée", () => {
    const actions = listFiles(path.join(ROOT, "src/actions"));
    const fallbacks = actions.filter((file) => readFileSync(file, "utf8").includes("routeRetryOptions(UNDECLARED_ROUTE_DURATION_S)"));
    expect(fallbacks.map((file) => path.relative(ROOT, file))).toEqual([]);
  });
});
