// @vitest-environment jsdom
// Import d'un relevé bancaire CSV (dernier lot, 17/12/2026) : une cellule de montant illisible
// met la ligne en erreur, visible, et bloque l'import sauf confirmation explicite.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const importBankStatement = vi.fn();
const preview = vi.fn<() => Promise<import("@/actions/bank").StatementReview>>(async()=>({skipped:[],pairs:[]}));
vi.mock("@/actions/bank", () => ({
  previewBankStatement: () => preview(),
  importBankStatement: (...args: unknown[]) => importBankStatement(...args),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const parseImportFile = vi.fn();
vi.mock("@/lib/import-parser", () => ({
  parseImportFile: (...args: unknown[]) => parseImportFile(...args),
}));

import ImportStatement from "./import-statement";

async function chargerFichier() {
  render(<ImportStatement bankAccountId="ba1" societyId="s1" />);
  const input = document.getElementById("csv-upload") as HTMLInputElement;
  const file = new File(["contenu"], "releve.csv", { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(8) });
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByText("Mapping des colonnes");
  fireEvent.click(screen.getByRole("button", { name: /Vérifier et continuer/ }));
  await screen.findByText("Vérification avant import");
  await screen.findByText("Actualiser l’aperçu");
}

describe("ImportStatement — montants illisibles", () => {
  beforeEach(() => {
    importBankStatement.mockReset();
    importBankStatement.mockResolvedValue({
      success: true,
      data: {
        imported: 2, duplicates: 0, skipped: 2, ignored: 0, totalRows: 4,
        rejected: [], ignoredRows: [], possibleDuplicates: [], possibleDuplicateCount: 0,
      },
    });
    parseImportFile.mockReset();
    parseImportFile.mockResolvedValue({
      headers: ["Date", "Libellé", "Montant"],
      rows: [
        { Date: "02/01/2026", Libellé: "VIR LOYER", Montant: "1 200,50" },
        { Date: "03/01/2026", Libellé: "PRLV EDF", Montant: "12a" },
        { Date: "31/02/2026", Libellé: "FRAIS", Montant: "-4,00" },
        { Date: "04/01/2026", Libellé: "PRLV EAU", Montant: "-45,10" },
      ],
      lineNumbers: [2, 3, 4, 5],
    });
  });

  // Fusion avec imports-utilisateurs (A237) : toutes les lignes partent au serveur, qui rejette
  // celles en erreur avec leur motif (sort de chaque ligne) ; dates rendues en AAAA-MM-JJ (A236).
  it("ligne illisible signalée, import bloqué tant que l'écart n'est pas confirmé, lignes en erreur rejetées par le serveur", async () => {
    await chargerFichier();

    const alerte = screen.getByText(/2 lignes en erreur ne seront pas importées/).closest("[role='alert']") as HTMLElement;
    expect(alerte).toHaveTextContent("Ligne 3 : montant « 12a » illisible.");
    expect(alerte).toHaveTextContent("Ligne 4 : date « 31/02/2026 » invalide");

    const bouton = screen.getByRole("button", { name: /Importer 2 transactions/ });
    expect(bouton).toBeDisabled();
    fireEvent.click(bouton);
    expect(importBankStatement).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox", { name: /Importer sans les 2 lignes en erreur/ }));
    expect(bouton).toBeEnabled();
    fireEvent.click(bouton);

    await waitFor(() => expect(importBankStatement).toHaveBeenCalledTimes(1));
    expect(importBankStatement).toHaveBeenCalledWith("s1", "ba1", [
      expect.objectContaining({ transactionDate: "2026-01-02", amount: 1200.5, line: 2 }),
      expect.objectContaining({ amount: null, amountError: "montant « 12a » illisible", line: 3 }),
      expect.objectContaining({ transactionDate: "31/02/2026", amount: -4, line: 4 }),
      expect.objectContaining({ transactionDate: "2026-01-04", amount: -45.1, line: 5 }),
    ]);
  });

  it("aucune ligne valide : pas d'aperçu, erreurs affichées à l'écran du choix des colonnes", async () => {
    parseImportFile.mockResolvedValue({
      headers: ["Date", "Libellé", "Montant"],
      rows: [{ Date: "02/01/2026", Libellé: "VIR", Montant: "abc" }],
      lineNumbers: [2],
    });
    render(<ImportStatement bankAccountId="ba1" societyId="s1" />);
    const input = document.getElementById("csv-upload") as HTMLInputElement;
    const file = new File(["contenu"], "releve.csv", { type: "text/csv" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(8) });
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText("Mapping des colonnes");
    fireEvent.click(screen.getByRole("button", { name: /Vérifier et continuer/ }));

    expect(await screen.findByText("Ligne 2 : montant « abc » illisible.")).toBeInTheDocument();
    expect(screen.queryByText("Vérification avant import")).not.toBeInTheDocument();
  });
});

it("affiche les lignes à vérifier, exige une confirmation et la réinitialise à l’actualisation",async()=>{
 const debit={Date:"02/02/2026",Libellé:"EAU",Montant:"-91,00"};
 parseImportFile.mockResolvedValue({headers:Object.keys(debit),rows:[debit,debit],lineNumbers:[2,3]});
 const pair={lines:[2,3],label:"EAU",date:"2026-02-02",cents:-9100,present:0,add:2};
 preview.mockResolvedValueOnce({skipped:[],pairs:[pair],token:"initial"})
   .mockResolvedValueOnce({skipped:[0],pairs:[{...pair,present:1,add:1}],token:"nouveau"})
   .mockResolvedValueOnce({skipped:[],pairs:[],error:"Deux débits sont déjà présents sur le compte."});
 importBankStatement.mockReset().mockRejectedValueOnce(new Error("réponse perdue"));
 await chargerFichier();
 expect(screen.getByText(/Doublon possible · lignes 2 et 3/)).toBeInTheDocument();
 const submit=()=>screen.getByRole("button",{name:/^Importer /});
 const check=()=>screen.getByRole("checkbox",{name:/deux débits distincts/});
 expect(submit()).toBeDisabled();
 fireEvent.click(check());
 expect(submit()).toBeEnabled();
 fireEvent.click(screen.getByText("Actualiser l’aperçu"));
 await screen.findByText(/Un seul sera ajouté/);
 expect(check()).not.toBeChecked();
 expect(submit()).toBeDisabled();
 expect(submit()).toHaveTextContent("Importer 1 transaction");
 fireEvent.click(check());
 fireEvent.click(submit());
 await screen.findByText(/Deux débits sont déjà présents/);
 expect(submit()).toBeDisabled();
 expect(importBankStatement).toHaveBeenCalledTimes(1);
 expect(importBankStatement.mock.calls[0][3]).toEqual({token:"nouveau",confirmed:true});
});
