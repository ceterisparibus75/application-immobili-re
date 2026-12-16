import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { escapeLikeWildcards } from "./prisma-like";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("escapeLikeWildcards (revue adverse du 16/12/2026)", () => {
  it("échappe % et _ (jokers d'ILIKE) et la barre oblique inverse", () => {
    expect(escapeLikeWildcards("LOT_1")).toBe("LOT\\_1");
    expect(escapeLikeWildcards("100%")).toBe("100\\%");
    expect(escapeLikeWildcards("a\\b")).toBe("a\\\\b");
    expect(escapeLikeWildcards("%_%")).toBe("\\%\\_\\%");
  });

  it("laisse intact un texte sans joker", () => {
    expect(escapeLikeWildcards("BAIL-12 Dupont")).toBe("BAIL-12 Dupont");
  });
});

describe("filtres `equals` sans casse : valeur échappée (revue adverse du 16/12/2026)", () => {
  it("chaque `equals` en `mode: \"insensitive\"` du code passe sa valeur par escapeLikeWildcards", () => {
    // Prisma 7.6 traduit `equals` sans casse en `ILIKE $1` sans échapper la valeur :
    // une adresse « jean_dupont@… » désignait « jean.dupont@… » (portail, RGPD…).
    const offenders: string[] = [];
    const root = join(process.cwd(), "src");
    for (const file of sourceFiles(root)) {
      readFileSync(file, "utf8").split("\n").forEach((line, index) => {
        if (!/equals:/.test(line) || !/insensitive/.test(line)) return;
        // Valeur littérale contrôlée par le code (pas de saisie) : tolérée si elle ne contient aucun joker.
        if (/equals:\s*escapeLikeWildcards\(/.test(line) || /equals:\s*pattern\b/.test(line)) return;
        offenders.push(`${relative(process.cwd(), file)}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
