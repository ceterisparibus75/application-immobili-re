import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Un fichier « use server » ne peut exporter que des fonctions asynchrones : Next.js refuse
// sinon de construire l'application (build Vercel du 15/12/2026 en échec sur une route qui
// exportait `maxDuration`). tsc, eslint et vitest ne le détectaient pas.
function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : listFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("fichiers « use server »", () => {
  it("n'exportent que des fonctions asynchrones", () => {
    const offenders: string[] = [];
    for (const file of listFiles(join(process.cwd(), "src"))) {
      const source = readFileSync(file, "utf8");
      if (!/^\s*["']use server["'];?/.test(source)) continue;
      const lines = source.split("\n");
      lines.forEach((line, index) => {
        if (/^export\s+(const|let|var|class|enum|default\s+(?!async))/.test(line)) {
          offenders.push(`${file.replace(process.cwd() + "/", "")}:${index + 1} ${line.trim()}`);
        }
        if (/^export\s+function\s/.test(line)) {
          offenders.push(`${file.replace(process.cwd() + "/", "")}:${index + 1} ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
