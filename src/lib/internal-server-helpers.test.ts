import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Ces fonctions n'ont aucun contrôle d'accès : exportées depuis un fichier
// "use server", elles deviendraient des Server Actions appelables par
// n'importe quel utilisateur connecté, sur n'importe quelle société.
const INTERNAL_HELPERS: Record<string, string> = {
  generateAndSendQuittance: "src/lib/quittance.ts",
  syncAccountTransactionsInternal: "src/lib/bank-sync.ts",
  syncQontoTransactionsInternal: "src/lib/bank-sync.ts",
  syncReceivedInvoicesForSociety: "src/lib/einvoicing-sync.ts",
  applyAutoTag: "src/lib/transaction-auto-tag.ts",
};

const ROOT = process.cwd();

function isUseServer(source: string): boolean {
  return /^﻿?\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use server["']/.test(source);
}

describe("fonctions serveur internes hors Server Actions", () => {
  it.each(Object.entries(INTERNAL_HELPERS))(
    "%s vit dans un module sans « use server »",
    (name, file) => {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(isUseServer(source)).toBe(false);
      expect(source).toMatch(new RegExp(`export async function ${name}\\(`));
    }
  );

  it("aucun fichier « use server » de src/actions n'exporte ces fonctions", () => {
    const dir = join(ROOT, "src/actions");
    const offenders: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
      const source = readFileSync(join(dir, entry), "utf8");
      if (!isUseServer(source)) continue;
      for (const name of [...Object.keys(INTERNAL_HELPERS), "_syncForSociety"]) {
        const exported =
          new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b`).test(source) ||
          new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(source);
        if (exported) offenders.push(`${entry}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("détecte bien la directive « use server »", () => {
    expect(isUseServer('"use server";\nexport {}')).toBe(true);
    expect(isUseServer('﻿"use server";')).toBe(true);
    expect(isUseServer("// Barrel\nexport {}")).toBe(false);
  });
});
