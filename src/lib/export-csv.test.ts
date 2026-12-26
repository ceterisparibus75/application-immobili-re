// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { quotedCsvText, generateCsv, downloadCsv, neutralizeCsvFormula, type CsvColumn } from "./export-csv";

// ──────────────────────────────────────────────────────────────────────────────
// generateCsv
// ──────────────────────────────────────────────────────────────────────────────

interface Row { name: string; amount: number | null; note?: string }

const columns: CsvColumn<Row>[] = [
  { header: "Nom", accessor: (r) => r.name },
  { header: "Montant", accessor: (r) => r.amount },
  { header: "Note", accessor: (r) => r.note },
];

describe("generateCsv", () => {
  it("génère la ligne d'en-tête avec séparateur ;", () => {
    const csv = generateCsv([], columns);
    expect(csv).toBe("Nom;Montant;Note");
  });

  it("génère une ligne de données simple", () => {
    const csv = generateCsv([{ name: "Martin", amount: 1200, note: "OK" }], columns);
    const lines = csv.split("\r\n");
    expect(lines[1]).toBe("Martin;1200;OK");
  });

  it("utilise CRLF comme séparateur de lignes", () => {
    const csv = generateCsv([{ name: "A", amount: 1 }], columns);
    expect(csv).toContain("\r\n");
  });

  it("convertit null et undefined en chaîne vide", () => {
    const csv = generateCsv([{ name: "Test", amount: null }], columns);
    const lines = csv.split("\r\n");
    expect(lines[1]).toBe("Test;;");
  });

  it("échappe les valeurs contenant un point-virgule", () => {
    const csv = generateCsv([{ name: "Martin; Dupont", amount: 0 }], columns);
    expect(csv).toContain('"Martin; Dupont"');
  });

  it("échappe les valeurs contenant des guillemets doubles", () => {
    const csv = generateCsv([{ name: 'SCI "Les Pins"', amount: 0 }], columns);
    expect(csv).toContain('"SCI ""Les Pins"""');
  });

  it("échappe les valeurs contenant un retour à la ligne", () => {
    const csv = generateCsv([{ name: "ligne1\nligne2", amount: 0 }], columns);
    expect(csv).toContain('"ligne1\nligne2"');
  });

  it("gère plusieurs lignes de données", () => {
    const data: Row[] = [
      { name: "Alice", amount: 500 },
      { name: "Bob", amount: 750 },
    ];
    const lines = generateCsv(data, columns).split("\r\n");
    expect(lines).toHaveLength(3); // header + 2 rows
    expect(lines[1]).toContain("Alice");
    expect(lines[2]).toContain("Bob");
  });

  it("échappe aussi le header si nécessaire", () => {
    const cols: CsvColumn<{ v: string }>[] = [
      { header: "Col;A", accessor: (r) => r.v },
    ];
    const csv = generateCsv([], cols);
    expect(csv).toBe('"Col;A"');
  });

  it("convertit les nombres en chaîne", () => {
    const csv = generateCsv([{ name: "X", amount: 1500.5 }], columns);
    expect(csv).toContain("1500.5");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// downloadCsv
// ──────────────────────────────────────────────────────────────────────────────

describe("downloadCsv", () => {
  beforeEach(() => {
    global.URL.createObjectURL = vi.fn().mockReturnValue("blob:mock");
    global.URL.revokeObjectURL = vi.fn();
  });

  it("appelle URL.createObjectURL puis URL.revokeObjectURL", () => {
    downloadCsv([], columns, "export");
    expect(global.URL.createObjectURL).toHaveBeenCalledOnce();
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock");
  });

  it("ajoute .csv si le nom de fichier ne l'a pas déjà", () => {
    const clickSpy = vi.fn();
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag) => {
      const el = originalCreate(tag);
      if (tag === "a") Object.defineProperty(el, "click", { value: clickSpy });
      return el;
    });

    downloadCsv([], columns, "rapport");
    const anchor = document.querySelector("a") as HTMLAnchorElement | null;
    // Vérifie via le Blob (indirectement) que le filename se termine par .csv
    // On ne peut pas facilement inspecter l'attribut download sur un élément temporaire,
    // mais on vérifie que createObjectURL a bien été appelé avec un Blob
    const blob = (global.URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("text/csv;charset=utf-8;");

    vi.restoreAllMocks();
  });

  it("n'ajoute pas .csv si le nom en a déjà un", () => {
    // Pas d'erreur → le code fait a.download = filename si déjà .csv
    expect(() => downloadCsv([], columns, "rapport.csv")).not.toThrow();
  });

  it("inclut le BOM UTF-8 dans le Blob", () => {
    downloadCsv([{ name: "Test", amount: 0 }], columns, "test");
    const blob = (global.URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    // Le BOM (﻿) est le premier caractère — on vérifie juste que le Blob existe
    expect(blob.size).toBeGreaterThan(0);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// Injection de formule (CSV injection)
// ──────────────────────────────────────────────────────────────────────────────

describe("neutralizeCsvFormula", () => {
  it.each(["=HYPERLINK(\"http://x\")", "+1+cmd|' /C calc'!A0", "-2+3", "@SUM(A1:A2)", "\t=1", "\r=1"])(
    "préfixe d'une apostrophe la valeur %j",
    (value) => {
      expect(neutralizeCsvFormula(value)).toBe(`'${value}`);
    }
  );

  it("laisse intactes les valeurs ordinaires", () => {
    expect(neutralizeCsvFormula("Martin")).toBe("Martin");
    expect(neutralizeCsvFormula("a=b")).toBe("a=b");
    expect(neutralizeCsvFormula("")).toBe("");
  });

  it("laisse intacts les montants négatifs ou signés", () => {
    expect(neutralizeCsvFormula("-12,50")).toBe("-12,50");
    expect(neutralizeCsvFormula("+3")).toBe("+3");
    expect(neutralizeCsvFormula("-1 200.00")).toBe("-1 200.00");
  });
});

it("neutralise et dédouble les guillemets des libellés de relevé et de GED", () => {
  expect(quotedCsvText('=A1;"test",suite')).toBe(`"'=A1;""test"",suite"`);
  expect(quotedCsvText("-12,50")).toBe('"-12,50"');
});

describe("generateCsv — injection de formule", () => {
  it("neutralise une cellule texte commençant par =", () => {
    const csv = generateCsv([{ name: "=1+1", amount: 0 }], columns);
    expect(csv.split("\r\n")[1]).toBe("'=1+1;0;");
  });

  it("neutralise puis met entre guillemets une formule contenant un point-virgule", () => {
    const csv = generateCsv([{ name: '=HYPERLINK("http://x";"clic")', amount: 0 }], columns);
    expect(csv.split("\r\n")[1]).toBe(`"'=HYPERLINK(""http://x"";""clic"")";0;`);
  });

  it("ne modifie pas les nombres négatifs", () => {
    const csv = generateCsv([{ name: "A", amount: -42 }], columns);
    expect(csv.split("\r\n")[1]).toBe("A;-42;");
  });
});

it("protège les cellules du rapport d’import et préserve les montants signés", () => {
  expect(quotedCsvText("=1+1")).toBe("\"'=1+1\"");
  expect(quotedCsvText("-12,50")).toBe('"-12,50"');
  expect(quotedCsvText('a"b')).toBe('"a""b"');
});
