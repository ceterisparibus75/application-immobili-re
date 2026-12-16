import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Un fichier `route.ts` n'exporte que ses gestionnaires HTTP et les options de segment
// reconnues par Next.js. Next.js 16.5 refuse sinon de construire (vérification des types de
// `next build`, essai du portail du 16/12/2026 : `getDueCronTasks` dans
// api/cron/daily-maintenance et les fonctions de lecture du grand livre dans
// api/comptabilite/import-grand-livre). `tsc --noEmit` sans `.next/types` ne le voit pas.
// Une fonction utile ailleurs (tests compris) vit dans `src/lib/`. Les types restent permis.
const ALLOWED = new Set([
  "GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH",
  "dynamic", "dynamicParams", "revalidate", "fetchCache", "runtime", "preferredRegion", "maxDuration",
  "generateStaticParams",
]);

function listRoutes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listRoutes(path);
    return /^route\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("fichiers route.ts", () => {
  it("n'exportent que des gestionnaires HTTP et des options de segment", () => {
    const offenders: string[] = [];
    for (const file of listRoutes(join(process.cwd(), "src", "app"))) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        const declared = line.match(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+(\w+)/);
        const names = declared
          ? [declared[1]]
          : (line.match(/^export\s*\{([^}]*)\}/)?.[1] ?? "")
              .split(",")
              .map((part) => part.trim())
              .filter((part) => part && !part.startsWith("type "))
              .map((part) => part.split(/\s+as\s+/).pop()!.trim());
        for (const name of names) {
          if (!ALLOWED.has(name)) offenders.push(`${file.replace(process.cwd() + "/", "")}:${index + 1} ${name}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
