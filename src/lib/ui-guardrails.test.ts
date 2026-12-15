// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Garde-fou visuel de l'application connectée (décision « passe globale » du 15/12/2026) :
 * aucune couleur Tailwind brute, aucune ancienne variable --color-status-*, aucune
 * couleur hexadécimale arbitraire (en classe ou en style inline) et aucun texte de moins de
 * 12 px dans src/app/(app), src/app/(auth) (connexion, inscription, mot de passe),
 * src/app/portal et src/components (hors site vitrine src/components/landing).
 * Couleurs : jetons sémantiques de globals.css (success, warning, danger, info, neutral,
 * highlight, muted, primary…). Taille minimale : text-xs (12 px).
 */

const SRC = resolve(__dirname, "..");
const RACINES = ["app/(app)", "app/(auth)", "app/portal", "components"].map((r) => join(SRC, r));
const HORS_PERIMETRE = [join(SRC, "components/landing")];

/**
 * Exceptions documentées : chemin relatif à src/ + motif exact autorisé + raison.
 * Toute nouvelle exception s'ajoute ici avec sa justification (et dans CLAUDE.md › UI).
 */
const EXCEPTIONS: { fichier: string; motif: string; raison: string }[] = [
  {
    fichier: "app/(app)/api-docs/page.tsx",
    motif: "bg-[#0B1120]",
    raison: "bloc d'exemple de code toujours sombre (coloration de terminal), quel que soit le thème",
  },
  {
    fichier: "components/valuation/comparables-map.tsx",
    motif: "bg-[#E07B39]",
    raison: "légende identique au marqueur Leaflet dessiné en HTML brut (hors classes Tailwind)",
  },
  {
    fichier: "app/(auth)/layout.tsx",
    motif: "65%, #1a6fa8",
    raison:
      "dégradé du panneau de marque des pages de connexion, toujours sombre : les jetons --color-brand-* s'éclaircissent en mode sombre",
  },
  {
    fichier: "app/(auth)/layout.tsx",
    motif: "text-cyan-400",
    raison: "coches de la liste d'arguments sur le panneau de marque toujours sombre (le jeton success foncerait en clair)",
  },
];

function fichiers(dir: string): string[] {
  if (HORS_PERIMETRE.includes(dir)) return [];
  return readdirSync(dir).flatMap((nom) => {
    const chemin = join(dir, nom);
    if (statSync(chemin).isDirectory()) return fichiers(chemin);
    return /\.(tsx|ts)$/.test(nom) && !/\.test\.tsx?$/.test(nom) ? [chemin] : [];
  });
}

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const UTILITAIRES =
  "text|bg|border(?:-[trblxyse])?|ring-offset|ring|outline|divide|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow";

const REGLES: { nom: string; motif: RegExp }[] = [
  {
    nom: "couleur Tailwind brute (utiliser un jeton sémantique)",
    motif: new RegExp(`(?<![\\w-])(?:[a-z0-9-]+:)*(?:${UTILITAIRES})-(?:${PALETTE})-\\d{2,3}(?:\\/\\d+)?(?![\\w-])`, "g"),
  },
  { nom: "ancienne variable --color-status-* (réservée au site vitrine)", motif: /--color-status-[a-z-]+/g },
  {
    nom: "couleur hexadécimale arbitraire en classe",
    motif: /(?<![\w-])(?:[a-z0-9-]+:)*(?:text|bg|border|ring|fill|stroke|from|via|to)-\[[^\]\s"'`]*#[0-9a-fA-F]{3,8}[^\]\s"'`]*\]/g,
  },
  {
    nom: "couleur hexadécimale en style inline",
    motif: /(?:background|backgroundColor|color|borderColor|fill|stroke)\s*:\s*["'`][^"'`]*#[0-9a-fA-F]{3,8}/g,
  },
  {
    // Le bleu primaire s'éclaircit en mode sombre (#60A5FA) : son texte est text-primary-foreground.
    nom: "texte blanc sur aplat primary (utiliser text-primary-foreground)",
    motif: /^(?=.*(?<![\w:-])bg-primary(?![\w/-])).*?(?<![\w:-])text-white(?![\w/-])/g,
  },
  { nom: "texte de moins de 12 px (minimum text-xs)", motif: /(?<![\w-])(?:[a-z0-9-]+:)*text-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/g },
  { nom: "texte en rem de moins de 0,75rem", motif: /(?<![\w-])(?:[a-z0-9-]+:)*text-\[0?\.(?:[0-6]\d*|7[0-4]\d*)rem\]/g },
  { nom: "fontSize de graphique de moins de 12", motif: /fontSize[=:]\s*\{?\s*(?:[0-9]|1[01])(?![\d.])/g },
];

function violations(): string[] {
  const resultat: string[] = [];
  for (const fichier of RACINES.flatMap(fichiers)) {
    const rel = relative(SRC, fichier);
    const lignes = readFileSync(fichier, "utf8").split("\n");
    lignes.forEach((ligne, i) => {
      for (const regle of REGLES) {
        for (const m of ligne.matchAll(regle.motif)) {
          if (EXCEPTIONS.some((e) => e.fichier === rel && m[0].endsWith(e.motif))) continue;
          resultat.push(`${rel}:${i + 1} — ${regle.nom} : ${m[0]}`);
        }
      }
    });
  }
  return resultat;
}

describe("garde-fou des couleurs et tailles de texte de l'application connectée", () => {
  it("le périmètre analysé est bien trouvé", () => {
    expect(RACINES.flatMap(fichiers).length).toBeGreaterThan(300);
  });

  it("aucune couleur brute ni texte < 12 px hors exceptions documentées", () => {
    expect(violations()).toEqual([]);
  });

  it("chaque exception documentée sert encore (sinon la retirer)", () => {
    for (const e of EXCEPTIONS) {
      expect(readFileSync(join(SRC, e.fichier), "utf8"), `${e.fichier} — ${e.raison}`).toContain(e.motif);
    }
  });

  it("les règles détectent bien les cas visés", () => {
    const echantillon = 'className="text-green-600 dark:bg-sky-50/40 hover:border-amber-200 text-[10px] text-[11px] bg-[linear-gradient(145deg,#F0F9FF_0%,#FFF_100%)]" fontSize={10} style={{ background: "linear-gradient(#0C2340, #1B4F8A)" }} <b className="bg-primary text-white" />';
    const trouvés = REGLES.flatMap((r) => [...echantillon.matchAll(r.motif)].map((m) => m[0]));
    expect(trouvés).toEqual(
      expect.arrayContaining(["text-green-600", "dark:bg-sky-50/40", "hover:border-amber-200", "text-[10px]", "text-[11px]", "fontSize={10"]),
    );
    expect(trouvés.some((t) => t.startsWith("bg-[linear-gradient("))).toBe(true);
    expect(trouvés.some((t) => t.startsWith('background: "linear-gradient(#0C2340'))).toBe(true);
    expect(trouvés.some((t) => t.endsWith("bg-primary text-white"))).toBe(true);
    const autorises = 'className="text-success bg-warning-soft border-danger-border text-xs text-[13px] bg-primary text-primary-foreground hover:bg-primary/90" fontSize={12}';
    expect(REGLES.flatMap((r) => [...autorises.matchAll(r.motif)])).toEqual([]);
  });
});
