import {expect, it} from "vitest";
import {parseImportFile} from "./import-parser";
it.each([
  '\uFEFFDate;Libellé;Montant;Référence\r\n29/12/2026;"EAU; TEST";-91,00;001\r\n\r\n29/12/2026;EAU;-91,00;002\r\n',
  'Date,Libellé,Montant\n29/12/2026,"EAU ""A""",-91.00\n',
  'Date\tLibellé\tMontant\n29/12/2026\tEAU\t-91,00\n',
  'Date;Libellé;Montant\n29/12/2026;EAU;-91,00\n29/12/2026;EAU;-91,00\n',
])("mêmes lignes et valeurs texte dans le navigateur et côté serveur · %#",async csv=>{
 const file=Buffer.from(csv);
 expect(await parseImportFile(file,"banque.csv","browser")).toEqual(await parseImportFile(file,"banque.csv"));
});
it("refuse un champ entre guillemets non fermé avant l’aperçu",async()=>{
 await expect(parseImportFile(Buffer.from('Date;Libellé;Montant\n29/12/2026;"EAU;-91,00'),"test.csv","browser")).rejects.toThrow("CSV illisible");
});
