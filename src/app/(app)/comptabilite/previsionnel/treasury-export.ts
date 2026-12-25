import { types, type Entity, type calculate } from "@/lib/treasury/model";
import { generateCsv, neutralizeCsvFormula } from "@/lib/export-csv";

export async function exportTreasury(
  data: ReturnType<typeof calculate>,
  entities: Entity[],
  stress: boolean,
  weekly: boolean,
  xlsx: boolean,
  breakdown: { company: string; account: string; report: ReturnType<typeof calculate> }[] = [],
) {
  const name = "tresorerie-" + (stress ? "degrade" : "base") + "-" + (weekly ? "13s" : "12m");
  const euro = (n?: number | null) => (n == null ? "" : n / 100);
  const sections: Record<string, (string | number)[][]> = {
    Comptes: [
      [
        "Société",
        "Banque",
        "Compte",
        "Solde transmis",
        "Base",
        "Comptabilisé",
        "Bloqué hors réservations",
        "Réservations",
        "Nombre de réservations",
        "Écart inexpliqué",
        "Contrôle",
        "Disponible",
        "Synchronisation",
        "Import",
      ],
      ...data.accounts.map((a) => [
        entities.find((e) => e.id === a.company)!.name,
        a.bank,
        a.name,
        euro(a.reported),
        a.netOfHolds ? "Net des réservations" : "Comptabilisé",
        euro(a.booked),
        euro(a.blocked),
        euro(a.reserved),
        a.holdCount,
        euro(a.gap),
        a.reason || (a.warning ? "À vérifier" : "OK"),
        euro(a.available),
        a.sync ?? "",
        a.imported ?? "",
      ]),
    ],
    Tensions: [["Date", "Manque", "Cause"], ...data.alerts.map((a) => [a.day, euro(a.gap), a.cause])],
    Projection: [
      ["Début", "Fin exclue", "Ouverture", "Entrées", "Sorties", "Clôture", "Réserve"],
      ...data.projection.map((p) => [
        p.start,
        p.end,
        euro(p.startBalance),
        euro(p.income),
        euro(p.expense),
        euro(p.balance),
        euro(p.reserve),
      ]),
    ],
    Comparatif: [
      ["Début", "Fin exclue", "Prévu", "Réel", "Écart"],
      ...data.comparison.map((p) => [
        p.start,
        p.end,
        euro(p.planned),
        euro(p.actual),
        euro(p.gap),
        p.reference ?? "",
        euro(p.plannedReceipts),
        euro(p.receipts),
        euro(p.plannedPaid),
        euro(p.paid),
        p.provisional ? "Provisoire" : p.gap === null ? "Incomplet" : "OK",
      ]),
    ],
    "Écarts par compte": [
      [
        "Société",
        "Compte",
        "Horizon",
        "Début",
        "Fin exclue",
        "Prévision du",
        "Prévu net",
        "Réel net",
        "Écart",
        "Contrôle",
      ],
      ...breakdown.flatMap(({ company, account, report }) =>
        [report.yesterday, ...report.comparison].map((p, i) => [
          company,
          account,
          i === 0 ? "Hier" : weekly ? "Semaine" : "Mois",
          p.start,
          p.end,
          p.reference ?? "",
          euro(p.planned),
          euro(p.actual),
          euro(p.gap),
          p.provisional ? "Provisoire" : p.gap === null ? "Incomplet" : "OK",
        ]),
      ),
    ],
    Sources: [
      [
        "Société",
        "Compte",
        "Immeuble",
        "ID",
        "Échéance / valeur",
        "Opération",
        "Paiement saisi",
        "Nature",
        "Statut",
        "Net",
        "Brut",
        "Frais",
        "Ouvert",
        "Lien",
        "Paire",
        "Référence bancaire",
        "Échéance liée",
        "GED",
        "Éliminé",
      ],
      ...data.details.map((r) => [
        entities.find((e) => e.id === r.company)!.name,
        r.account ?? "",
        r.building ?? "",
        r.id,
        r.day,
        r.booking ?? "",
        r.paid ?? "",
        types[r.kind],
        r.conflict
          ? "À vérifier"
          : r.actual
            ? "Réel"
            : r.settled
              ? "Apuré"
              : r.reserved
                ? "Réservé"
                : r.kind === "withdrawal"
                  ? "En attente"
                  : r.open
                    ? "Prévu"
                    : "Soldé",
        euro(r.amount),
        euro(r.gross),
        euro(r.fees),
        euro(r.open),
        r.linked ?? "",
        r.pair ?? "",
        r.external ?? "",
        r.covers ?? "",
        r.proof ?? "",
        r.eliminated ? "Oui" : "Non",
      ]),
    ],
    Échéances: [
      ["Échéance initiale", "Société", "Compte", "ID", "Nature", "État", "Reste signé", "Réservé"],
      ...data.deadlines.map((r) => [
        r.day,
        entities.find((e) => e.id === r.company)!.name,
        data.accounts.find((a) => a.id === r.account)?.name ?? "Non affecté",
        r.id,
        types[r.kind],
        r.status,
        euro(r.remaining),
        r.reserved ? "Oui" : "Non",
      ]),
    ],
    Flux: [
      ["Date projetée", "Société", "Compte", "ID", "Nature", "Montant"],
      ...data.future
        .filter((r) => r.day < data.projection.at(-1)!.end)
        .map((r) => [
          r.day,
          entities.find((e) => e.id === r.company)!.name,
          r.account ?? "",
          r.id,
          types[r.kind],
          euro(r.amount),
        ]),
    ],
  };
  let blob: Blob;
  if (xlsx) {
    const { Workbook } = await import("exceljs");
    const book = new Workbook();
    for (const [title, rows] of Object.entries(sections)) {
      const ws = book.addWorksheet(title, { views: [{ state: "frozen", ySplit: 1 }] });
      ws.addRows(rows.map((r) => r.map((v) => (typeof v === "string" ? neutralizeCsvFormula(v) : v))));
      ws.getRow(1).font = { bold: true };
      ws.columns.forEach((c) => {
        c.width = 22;
      });
    }
    blob = new Blob([await book.xlsx.writeBuffer()], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  } else {
    const contents = Object.entries(sections).map(
      ([title, [headers, ...rows]]) =>
        title +
        "\r\n" +
        generateCsv(
          rows,
          headers.map((h, i) => ({ header: String(h), accessor: (r) => r[i] })),
        ),
    );
    blob = new Blob(["\uFEFF" + contents.join("\r\n\r\n")], { type: "text/csv;charset=utf-8" });
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name + (xlsx ? ".xlsx" : ".csv");
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
