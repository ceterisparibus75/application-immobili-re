// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Jetons sémantiques de l'application connectée (globals.css) : contraste WCAG 2.1 AA
 * (≥ 4,5:1) du texte de chaque ton sur la carte, le fond de page, le fond atténué et son
 * propre fond doux, et du texte posé sur l'aplat, en mode clair ET en mode sombre.
 * Jetons de texte généraux (foreground, muted-foreground, primary, couleurs de marque
 * employées en texte) : ≥ 4,5:1 sur chaque fond de l'application (carte, fond, atténué,
 * secondaire, accent, popover et chaque fond doux T-soft), et texte des aplats
 * (primary-foreground sur primary, secondary-foreground sur secondary…).
 */

const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");

function bloc(selecteur: string): string {
  const debut = css.indexOf(selecteur);
  if (debut < 0) throw new Error(`bloc ${selecteur} absent de globals.css`);
  return css.slice(debut, css.indexOf("\n}", debut));
}

const CLAIR = bloc("@theme {");
const SOMBRE = bloc("\n.dark {");

function variable(source: string, nom: string): string {
  const m = source.match(new RegExp(`${nom}:\\s*(#[0-9A-Fa-f]{6})\\s*;`));
  if (!m) throw new Error(`variable ${nom} absente`);
  return m[1];
}

/** Variable du mode sombre, ou celle du mode clair quand le sombre ne la redéfinit pas. */
function variableOuClair(source: string, nom: string): string {
  return new RegExp(`${nom}:\\s*#`).test(source) ? variable(source, nom) : variable(CLAIR, nom);
}

function contraste(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, v] = hex.replace("#", "").match(/../g)!.map((x) => parseInt(x, 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * v;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TONS = ["success", "warning", "danger", "info", "neutral", "highlight"] as const;

describe.each([
  ["clair", CLAIR],
  ["sombre", SOMBRE],
])("jetons sémantiques — mode %s", (_mode, source) => {
  const surfaces = {
    carte: variable(source, "--color-card"),
    fond: variable(source, "--color-background"),
    attenue: variable(source, "--color-muted"),
  };

  it.each(TONS)("%s : texte ≥ 4,5:1 sur carte, fond, fond atténué et fond doux ; texte sur aplat ≥ 4,5:1", (ton) => {
    const texte = variable(source, `--color-${ton}`);
    for (const [nom, surface] of Object.entries(surfaces)) {
      expect(contraste(texte, surface), `${ton} sur ${nom}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contraste(texte, variable(source, `--color-${ton}-soft`)), `${ton} sur ${ton}-soft`).toBeGreaterThanOrEqual(4.5);
    expect(contraste(variable(source, `--color-${ton}-foreground`), texte), `${ton}-foreground sur ${ton}`).toBeGreaterThanOrEqual(4.5);
  });

  it("palette des graphiques ≥ 3:1 sur la carte (marques graphiques)", () => {
    for (let n = 1; n <= 7; n++) {
      expect(contraste(variable(source, `--color-chart-${n}`), surfaces.carte), `chart-${n}`).toBeGreaterThanOrEqual(3);
    }
  });
});

/** Jetons employés comme couleur de texte courant (classes text-foreground, text-primary, text-brand-deep…). */
const TEXTES = [
  "foreground",
  "card-foreground",
  "popover-foreground",
  "muted-foreground",
  "secondary-foreground",
  "accent-foreground",
  "primary",
  "brand-deep",
  "brand-blue",
  "brand-cyan",
] as const;

/** Fonds sur lesquels ce texte est posé dans l'application connectée. */
const FONDS = [
  "card",
  "background",
  "popover",
  "muted",
  "secondary",
  "accent",
  ...TONS.map((ton) => `${ton}-soft` as const),
] as const;

/** Aplats et leur texte (boutons, pastilles). */
const APLATS = [
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["card-foreground", "card"],
] as const;

describe.each([
  ["clair", CLAIR],
  ["sombre", SOMBRE],
])("jetons de texte généraux — mode %s", (_mode, source) => {
  it.each(TEXTES)("%s : ≥ 4,5:1 sur chaque fond (carte, fond, atténué, secondaire, accent, fonds doux)", (texte) => {
    const couleur = variableOuClair(source, `--color-${texte}`);
    const echecs = FONDS.map((fond) => [fond, contraste(couleur, variableOuClair(source, `--color-${fond}`))] as const)
      .filter(([, ratio]) => ratio < 4.5)
      .map(([fond, ratio]) => `${texte} sur ${fond} : ${ratio.toFixed(2)}:1`);
    expect(echecs).toEqual([]);
  });

  it.each(APLATS)("%s sur l'aplat %s ≥ 4,5:1", (texte, aplat) => {
    expect(contraste(variableOuClair(source, `--color-${texte}`), variableOuClair(source, `--color-${aplat}`))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("calcul du contraste", () => {
  it("donne les valeurs WCAG de référence", () => {
    expect(contraste("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contraste("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contraste("#FFFFFF", "#FFFFFF")).toBe(1);
  });
});
