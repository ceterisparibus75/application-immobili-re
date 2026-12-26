import { roomCategory } from "./dataroom-index";

export function suggestSection(doc: { category: string | null; fileName: string; aiTags?: string[] }) {
  const text = [doc.category, doc.fileName, ...(doc.aiTags ?? [])]
    .join(" ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const folders: [RegExp, string][] = [
    [/diagnostic|amiante|dpe|plomb/, "Diagnostics"],
    [/assurance/, "Assurances"],
    [/titre.propriete|acte.acquisition|cadastre/, "Propriété"],
    [/bail|baux|avenant|etat.des.lieux/, "Baux"],
    [/copro|syndic|appel.fonds/, "Copropriété"],
    [/taxe|fiscal/, "Fiscalité"],
    [/travaux|devis/, "Travaux"],
    [/quittance|etat.locatif|loyer/, "Finances/Locatif"],
    [/facture|budget|compte/, "Finances"],
    [/kbis|statuts/, "Juridique"],
  ];
  return folders.find(([test]) => test.test(text))?.[1] ?? roomCategory(doc.category);
}

export function exportIndex(rows: string[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row.map((cell) => '"' + (/^[\s]*[=@+\-]/.test(cell) ? "'" : "") + cell.replaceAll('"', '""') + '"').join(";"),
      )
      .join("\r\n")
  );
}
