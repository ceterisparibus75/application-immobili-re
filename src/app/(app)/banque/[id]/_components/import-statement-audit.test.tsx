// @vitest-environment jsdom
/**
 * Import d'un relevé CSV, de bout en bout côté écran (audit Codex du 16/12/2026,
 * A235, A236, A237, A241) : chaque ligne du fichier part au serveur avec son
 * numéro d'origine, montants et dates lus par les règles communes.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const importBankStatement = vi.fn();
const preview = vi.fn(async()=>({skipped:[],pairs:[]}));
vi.mock("@/actions/bank", () => ({
  previewBankStatement: () => preview(),
  importBankStatement: (...args: unknown[]) => importBankStatement(...args),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

// Charger le vrai parseur et ExcelJS avant le début des attentes liées au rendu.
import "@/lib/import-parser";
import ImportStatement from "./import-statement";

const NBSP = " ";
const CSV = [
  "Date;Libellé;Montant;Référence",
  "05/02/2026;VIR LOYER;125,00-;R1", // 2 : moins final
  "06/02/2026;PRLV EDF;(125,00);R2", // 3 : parenthèses comptables
  "07/02/2026;CB BOULANGERIE;−42,10;R3", // 4 : signe moins U+2212
  "08/02/2026;FRAIS;12x34;R4", // 5 : illisible
  "", // 6 : ligne vide
  "09/02/2026;ANNULATION;0,00;R5", // 7 : montant nul
  ";Total des opérations;-292,10;", // 8 : ligne de total sans date
  "2026-02-11;VIR SALAIRE;1" + NBSP + "250,00" + NBSP + "€;R7", // 9 : ISO, espace insécable, €
  "05-02-2026;CB;–10,00;R8", // 10 : JJ-MM-AAAA, tiret U+2013
].join("\n");

async function envoyerFichier(contenu: string, erreurs = true) {
  render(<ImportStatement bankAccountId="ba1" societyId="s1" />);
  const input = document.getElementById("csv-upload") as HTMLInputElement;
  const file = new File([contenu], "releve.csv", { type: "text/csv" });
  fireEvent.change(input, { target: { files: [file] } });
  // La lecture du fichier (FileReader) dépasse parfois la seconde par défaut sous charge.
  fireEvent.click(await screen.findByText("Vérifier et continuer", undefined, { timeout: 10000 }));
  await screen.findByText("Actualiser l’aperçu");
  const submit = await screen.findByRole("button", { name: /^Importer/ }, { timeout: 10000 });
  if (erreurs) {
    const confirmation = await screen.findByRole("checkbox", { name: /Importer sans les/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirmation);
  } else {
    expect(screen.queryByRole("checkbox", { name: /Importer sans les/ })).toBeNull();
  }
  expect((submit as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(submit);
  await waitFor(() => expect(importBankStatement).toHaveBeenCalledTimes(1), { timeout: 10000 });
  return importBankStatement.mock.calls[0][2] as Array<{
    transactionDate: string;
    amount: number | null;
    label: string;
    line: number;
    amountError?: string;
  }>;
}

// Rendu, lecture du fichier et deux étapes d'écran : 5 s par défaut ne suffisent pas toujours sous charge.
describe("ImportStatement — lecture du fichier (A235, A236, A237, A241)", { timeout: 20000 }, () => {
  beforeEach(() => {
    importBankStatement.mockReset();
    importBankStatement.mockResolvedValue({ success: false, error: "test" });
  });

  it.each([
    { date: "29/02/2028", iso: "2028-02-29", value: "1 000,15", expected: 1000.15 },
    { date: "2026-12-31", iso: "2026-12-31", value: "-72,05", expected: -72.05 },
    { date: "01-01-2027", iso: "2027-01-01", value: "0,01", expected: 0.01 },
  ])("transmet le relevé valide du $date sans confirmation d'erreur", async ({ date, iso, value, expected }) => {
    const rows = await envoyerFichier(`Date;Libellé;Montant;Référence\r\n${date};Loyer;${value};R1`, false);
    expect(importBankStatement.mock.calls[0].slice(0, 2)).toEqual(["s1", "ba1"]);
    expect(rows).toMatchObject([{ transactionDate: iso, amount: expected, label: "Loyer", line: 2 }]);
  });

  it("envoie chaque ligne du fichier, avec son numéro d'origine, montants signés et dates ISO", async () => {
    const rows = await envoyerFichier(CSV);
    const parLigne = new Map(rows.map((r) => [r.line, r]));

    // A237 / A241 : aucune ligne retirée, numéros d'origine (ligne vide comprise).
    expect(rows.map((r) => r.line)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // A235 : signes et formats.
    expect(parLigne.get(2)).toMatchObject({ amount: -125, transactionDate: "2026-02-05" });
    expect(parLigne.get(3)).toMatchObject({ amount: -125 });
    expect(parLigne.get(4)).toMatchObject({ amount: -42.1 });
    expect(parLigne.get(5)?.amount).toBeNull();
    expect(parLigne.get(5)?.amountError).toContain("12x34");
    expect(parLigne.get(7)).toMatchObject({ amount: 0 });
    expect(parLigne.get(8)).toMatchObject({ transactionDate: "", label: "Total des opérations" });
    expect(parLigne.get(9)).toMatchObject({ amount: 1250, transactionDate: "2026-02-11" });

    // A236 : « 05-02-2026 » est le 5 février (jamais le 2 mai), tiret U+2013 = négatif.
    expect(parLigne.get(10)).toMatchObject({ amount: -10, transactionDate: "2026-02-05" });
  });
});
