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
 * Boîtes natives du navigateur interdites (`window.confirm`, `prompt`, `alert`) :
 * `useConfirm` (src/components/ui/confirm-dialog.tsx, saisie de confirmation
 * comprise via `requireText`) ou un toast.
 * Saisie numérique : jamais `parseInt(e.target.value)` / `parseFloat(e.target.value)` dans
 * un gestionnaire (champ impossible à vider, virgule refusée) — src/lib/number-input.ts.
 * Lien présenté en bouton : `<Button asChild><Link …>…</Link></Button>`, jamais
 * `<Link><Button>` ni `<a><Button>` (bouton dans un lien : HTML invalide, double tabulation).
 * Couleur de jeton : une classe (`text-danger`, `bg-success-soft`, `border-warning/30`), jamais
 * `style={{ color: "var(--color-…)" }}` ni une table `{ color: "var(--color-…)" }` passée en style.
 * Restent permis : les props de graphiques (`fill="var(--color-chart-1)"`, `stroke`, `tick={{ fill }}`)
 * et les couleurs réellement dynamiques (choisies par l'utilisateur, palette de catégories,
 * couleur de série renvoyée par recharts), qui ne s'écrivent pas en `var(--color-…)` littéral.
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
  {
    fichier: "components/ui/confirm-dialog.tsx",
    motif: "window.confirm(",
    raison: "repli de useConfirm hors de son fournisseur (tests isolés), pour ne jamais agir sans accord",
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
    // Couleur de jeton déclarée pour un style (objet de style ou table de couleurs) : passer par une classe.
    nom: "couleur de jeton en style inline (utiliser une classe : text-danger, bg-success-soft…)",
    motif: /(?:color|background|backgroundColor|borderColor|border(?:Top|Right|Bottom|Left)Color|outlineColor)\s*:\s*["'`][^"'`]*var\(--color-/g,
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
  { nom: "boîte native du navigateur (useConfirm ou toast)", motif: /(?<![\w$])window\.(?:confirm|prompt|alert)\(/g },
  { nom: "boîte native du navigateur (useConfirm ou toast)", motif: /(?<![\w$.])(?:prompt|alert)\(/g },
  {
    nom: "saisie numérique corrigée pendant la frappe (garder la chaîne, convertir à l'envoi avec src/lib/number-input.ts)",
    motif: /(?:parseInt|parseFloat)\(\s*(?:e|ev|evt|event)\.target\.value/g,
  },
];

/**
 * `confirm(` nu n'est admis que s'il désigne la fonction de `useConfirm` (ou une
 * fonction locale nommée confirm) : sinon c'est le `window.confirm` global.
 */
function confirmNatifNu(contenu: string): boolean {
  if (/useConfirm\b|(?:function|const|let)\s+confirm\b/.test(contenu)) return false;
  return /(?<![\w$.])confirm\(/.test(contenu);
}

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

/** `<Link …>` ou `<a …>` dont le premier enfant est un `<Button` (sur plusieurs lignes). */
const LIEN_BOUTON = /<(?:Link|a)\b(?:=>|[^>])*>\s*<Button\b/g;

/** `style={{ … var(--color-… }}` statique, sur une ou plusieurs lignes (objet de style sans accolade imbriquée). */
const STYLE_JETON = /style=\{\{[^}]*var\(--color-/g;

function stylesJetons(): string[] {
  return RACINES.flatMap(fichiers).flatMap((f) => {
    const rel = relative(SRC, f);
    const contenu = readFileSync(f, "utf8");
    return [...contenu.matchAll(STYLE_JETON)]
      .filter((m) => !EXCEPTIONS.some((e) => e.fichier === rel && m[0].endsWith(e.motif)))
      .map((m) => {
        const ligne = contenu.slice(0, m.index).split("\n").length;
        return `${rel}:${ligne} — couleur de jeton en style inline (utiliser une classe : text-danger, bg-success-soft…)`;
      });
  });
}

function liensBoutons(): string[] {
  return RACINES.flatMap(fichiers).flatMap((f) => {
    const contenu = readFileSync(f, "utf8");
    return [...contenu.matchAll(LIEN_BOUTON)].map((m) => {
      const ligne = contenu.slice(0, m.index).split("\n").length;
      return `${relative(SRC, f)}:${ligne} — bouton dans un lien (utiliser <Button asChild><Link …/></Button>)`;
    });
  });
}

/**
 * Fonctions partagées par les écrans (src/lib, relecture R17) : mêmes interdits de boîtes
 * natives — elles reçoivent la fonction de `useConfirm` de l'écran appelant.
 */
const BOITES_NATIVES = REGLES.filter((r) => r.nom.startsWith("boîte native"));

function boitesNativesLib(): string[] {
  return fichiers(join(SRC, "lib")).flatMap((f) => {
    const rel = relative(SRC, f);
    const contenu = readFileSync(f, "utf8");
    const trouvées = contenu.split("\n").flatMap((ligne, i) =>
      BOITES_NATIVES.flatMap((r) => [...ligne.matchAll(r.motif)].map((m) => `${rel}:${i + 1} — boîte native du navigateur : ${m[0]}`)),
    );
    return confirmNatifNu(contenu) ? [...trouvées, `${rel} — confirm() natif (utiliser useConfirm)`] : trouvées;
  });
}

function confirmsNatifs(): string[] {
  return RACINES.flatMap(fichiers)
    .filter((f) => confirmNatifNu(readFileSync(f, "utf8")))
    .map((f) => `${relative(SRC, f)} — confirm() natif (utiliser useConfirm)`);
}

describe("garde-fou des couleurs et tailles de texte de l'application connectée", () => {
  it("le périmètre analysé est bien trouvé", () => {
    expect(RACINES.flatMap(fichiers).length).toBeGreaterThan(300);
  });

  it("aucune couleur brute ni texte < 12 px hors exceptions documentées", () => {
    expect(violations()).toEqual([]);
  });

  it("aucun confirm() natif (useConfirm à la place)", () => {
    expect(confirmsNatifs()).toEqual([]);
  });

  it("aucune boîte native dans les fonctions partagées de src/lib (useConfirm de l'écran)", () => {
    expect(boitesNativesLib()).toEqual([]);
  });

  it("aucune couleur de jeton en style inline (classe de jeton à la place)", () => {
    expect(stylesJetons()).toEqual([]);
  });

  it("aucun bouton imbriqué dans un lien (<Button asChild> à la place)", () => {
    expect(liensBoutons()).toEqual([]);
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
    const natifs = 'window.confirm("Sûr ?"); const n = prompt("Nom"); alert("Fait"); window.alert(1)';
    expect(REGLES.flatMap((r) => [...natifs.matchAll(r.motif)].map((m) => m[0]))).toEqual(
      expect.arrayContaining(["window.confirm(", "prompt(", "alert(", "window.alert("]),
    );
    expect(confirmNatifNu('if (!confirm("Supprimer ?")) return;')).toBe(true);
    const frappe = 'onChange={(e) => update("capacity", parseInt(e.target.value) || 1)} onInput={(event) => set(parseFloat(event.target.value))}';
    expect(REGLES.flatMap((r) => [...frappe.matchAll(r.motif)])).toHaveLength(2);
    expect(confirmNatifNu('const confirm = useConfirm(); if (!(await confirm({ title: "x" }))) return;')).toBe(false);
    expect(confirmNatifNu("await deferredPrompt.prompt(); toast.success('ok')")).toBe(false);
    const imbriques = '<Link href={`/x/${id}`} onClick={() => go()}>\n  <Button variant="ghost">Voir</Button>\n</Link>\n<a href="/f.pdf" download><Button>PDF</Button></a>';
    expect([...imbriques.matchAll(LIEN_BOUTON)]).toHaveLength(2);
    const asChild = '<Button asChild variant="ghost">\n  <Link href="/x">Voir</Link>\n</Button>';
    expect([...asChild.matchAll(LIEN_BOUTON)]).toHaveLength(0);
    expect(trouvés.some((t) => t.startsWith("bg-[linear-gradient("))).toBe(true);
    expect(trouvés.some((t) => t.startsWith('background: "linear-gradient(#0C2340'))).toBe(true);
    expect(trouvés.some((t) => t.endsWith("bg-primary text-white"))).toBe(true);
    const stylesInline = '<p style={{ color: "var(--color-danger)" }} />\n<span\n  style={{\n    color:\n      ok ? "var(--color-success)" : "var(--color-danger)",\n  }}\n/>';
    expect([...stylesInline.matchAll(STYLE_JETON)]).toHaveLength(2);
    const tableStyle = '{ color: "var(--color-warning)", bg: "x", background: `var(--color-info-soft)` }';
    expect(REGLES.flatMap((r) => [...tableStyle.matchAll(r.motif)])).toHaveLength(2);
    const permis = '<Bar fill="var(--color-chart-1)" /> tick={{ fontSize: 12, fill: "var(--color-muted-foreground)" }} <i style={{ backgroundColor: cat.color, width: `${p}%` }} />';
    expect([...permis.matchAll(STYLE_JETON)]).toHaveLength(0);
    expect(REGLES.flatMap((r) => [...permis.matchAll(r.motif)])).toEqual([]);
    const autorises = 'className="text-success bg-warning-soft border-danger-border text-xs text-[13px] bg-primary text-primary-foreground hover:bg-primary/90" fontSize={12}';
    expect(REGLES.flatMap((r) => [...autorises.matchAll(r.motif)])).toEqual([]);
  });
});
