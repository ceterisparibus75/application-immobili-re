// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../..");

function fichiersTsx(dir: string): string[] {
  return readdirSync(dir).flatMap((nom) => {
    const chemin = join(dir, nom);
    if (statSync(chemin).isDirectory()) return nom === "(app)" || nom === "api" ? [] : fichiersTsx(chemin);
    return chemin.endsWith(".tsx") ? [chemin] : [];
  });
}

/** Ratio de contraste WCAG 2.1 entre deux couleurs #RRGGBB. */
function contraste(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, v] = hex.replace("#", "").match(/../g)!.map((x) => parseInt(x, 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * v;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const css = readFileSync(join(SRC, "app/globals.css"), "utf8");
const blocVitrine = css.slice(css.indexOf(".site-vitrine {"), css.indexOf("}", css.indexOf(".site-vitrine {")));
function variable(nom: string): string {
  const m = blocVitrine.match(new RegExp(`${nom}:\\s*(#[0-9A-Fa-f]{6})`));
  if (!m) throw new Error(`variable ${nom} absente du bloc .site-vitrine`);
  return m[1];
}

describe("gabarit du site vitrine", () => {
  it("toute page qui affiche la barre de navigation publique passe par <SiteVitrine>", () => {
    const pages = fichiersTsx(join(SRC, "app"))
      .concat(fichiersTsx(join(SRC, "components/landing")))
      .filter((f) => readFileSync(f, "utf8").includes("<Navbar"));
    expect(pages.length).toBeGreaterThan(10);
    for (const f of pages) {
      expect(readFileSync(f, "utf8"), f).toContain("<SiteVitrine");
    }
  });

  it("le thème vitrine est scoppé à .site-vitrine (l'application connectée garde ses couleurs)", () => {
    expect(css).toMatch(/--color-primary: #1B4F8A;/);
    expect(blocVitrine).toContain("--color-primary: var(--vitrine-nuit-2)");
  });
});

describe("contrastes WCAG AA de la palette vitrine", () => {
  const nuit = variable("--vitrine-nuit");
  const blanc = "#FFFFFF";
  const fond = variable("--color-background");
  const ivoire = variable("--vitrine-ivoire");
  const muted = variable("--color-muted");

  it.each([
    ["blanc sur bleu nuit", blanc, nuit],
    ["texte secondaire sur bleu nuit", variable("--vitrine-sur-nuit"), nuit],
    ["cuivre pâle sur bleu nuit", variable("--vitrine-cuivre-pale"), nuit],
    ["cuivre clair sur bleu nuit (et bouton cuivre)", variable("--vitrine-cuivre-clair"), nuit],
    ["cuivre texte sur blanc", variable("--vitrine-cuivre-texte"), blanc],
    ["cuivre texte sur ivoire", variable("--vitrine-cuivre-texte"), ivoire],
    ["texte secondaire sur fond de page", variable("--color-muted-foreground"), fond],
    ["texte secondaire sur fond atténué", variable("--color-muted-foreground"), muted],
    ["texte principal sur fond de page", nuit, fond],
    ["blanc sur bleu nuit 3 (bouton dégradé)", blanc, variable("--vitrine-nuit-3")],
  ])("%s ≥ 4,5:1", (_nom, texte, arrierePlan) => {
    expect(contraste(texte, arrierePlan)).toBeGreaterThanOrEqual(4.5);
  });

  it("le cuivre vif échoue en petit texte sur blanc : réservé aux grands titres, filets et bordures (≥ 3:1)", () => {
    const cuivre = variable("--vitrine-cuivre");
    expect(contraste(cuivre, blanc)).toBeLessThan(4.5);
    expect(contraste(cuivre, blanc)).toBeGreaterThanOrEqual(3);
  });

  it("bordure des champs de saisie ≥ 3:1 sur blanc", () => {
    expect(contraste(variable("--color-input"), blanc)).toBeGreaterThanOrEqual(3);
  });
});
