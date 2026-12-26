import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { eur, date, totals, type Summary } from "./dataroom-invest";

export type Brochure = {
  name: string;
  heading?: string;
  color?: string;
  logo?: string | null;
  organization?: string;
  contact?: string;
};
export async function investorPdf(summary: Summary, brochure?: Brochure) {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const hex =
    typeof brochure?.color === "string" && /^#[0-9a-f]{6}$/i.test(brochure.color)
      ? brochure.color
      : "#095e61";
  const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
  const accent = rgb(channel(1), channel(3), channel(5));
  const teal = rgb(channel(1) * 0.62, channel(3) * 0.62, channel(5) * 0.62),
    ink = rgb(0.08, 0.15, 0.25),
    paper = rgb(0.93, 0.97, 0.97);
  const label = summary.debt ? "Dossier de financement" : "Dossier investisseur";
  doc.setTitle(label);
  let page = doc.addPage([595, 842]);
  let y = 0;
  function text(value: string, x: number, top: number, w: number, size = 10, strong = false, green = false) {
    const face = strong ? bold : font;
    const s = value.replace(/[\u00a0\u202f]/g, " ").replace(/[^ -~À-ÿ€—·]/g, "?");
    let trimmed = s;
    while (trimmed && face.widthOfTextAtSize(trimmed, size) > w - 9) trimmed = trimmed.slice(0, -1);
    page.drawText(trimmed + (trimmed === s ? "" : "..."), {
      x,
      y: top,
      font: face,
      size,
      color: green ? teal : ink,
    });
  }
  function header() {
    text("MYGESTIA     /     DATAROOM", 40, 793, 435, 10, true, true);
    text(String(doc.getPageCount()), 530, 793, 40, 9);
    text(label, 40, 748, 520, 26, true);
    text("Chiffres au " + date(summary.at) + " (Paris)   ·   Document de travail confidentiel", 40, 723, 525);
    y = 684;
  }
  function space(n: number) {
    if (y - n < 40) {
      page = doc.addPage([595, 842]);
      header();
    }
  }
  function title(s: string) {
    space(68);
    text(s, 40, y, 516, 14, true, true);
    y -= 27;
  }
  function line(a: string, b: string) {
    space(21);
    text(a, 40, y, 335);
    text(b, 380, y, 180, 10, true);
    y -= 21;
  }
  const t = totals(summary);
  if (brochure) {
    const heading =
      typeof brochure.heading === "string" && brochure.heading.trim()
        ? brochure.heading.trim()
        : brochure.name;
    page.drawRectangle({ x: 0, y: 808, width: 595, height: 34, color: accent });
    text(brochure.organization || "MYGESTIA", 40, 765, 345, 14, true, true);
    text("PRÉSENTATION CONFIDENTIELLE", 40, 743, 345, 10, true);
    if (
      brochure.logo &&
      brochure.logo.length <= 4_000_000 &&
      /^data:image\/(png|jpeg);base64,/.test(brochure.logo)
    ) {
      try {
        const image = brochure.logo.startsWith("data:image/png;")
          ? await doc.embedPng(brochure.logo)
          : await doc.embedJpg(brochure.logo);
        const dimensions = image.scaleToFit(144, 64);
        page.drawImage(image, { x: 555 - dimensions.width, y: 731, ...dimensions });
      } catch {
        // La marque textuelle demeure si le fichier n'est pas exploitable.
      }
    }
    if (brochure.contact) {
      text("Contact", 40, 143, 515, 12, true, true);
      text(brochure.contact, 40, 121, 515, 11);
    }
    text(heading, 40, 663, 515, 26, true);
    text(heading === brochure.name ? label : brochure.name, 40, 630, 515, 14);
    text("Synthèse publiée   ·   Chiffres au " + date(summary.at), 40, 594, 515, 12);
    const metrics = [
      ["Actifs", summary.buildings.length + " immeuble(s)   /   " + t.lots + " lot(s)"],
      ["Surface privative", t.area + " m²"],
      ["Occupation", t.occupancy == null ? "Sans objet" : t.occupancy + " %"],
      ["Loyers annuels HT", eur(t.rent)],
    ];
    metrics.forEach(([key, value], i) => {
      const x = 40 + (i % 2) * 265,
        top = 502 - Math.floor(i / 2) * 126;
      page.drawRectangle({ x, y: top - 75, width: 250, height: 110, color: paper });
      text(key, x + 14, top, 221, 11, true, true);
      text(value, x + 14, top - 39, 227, 15, true);
    });
    text("Localisation", 40, 224, 515, 12, true, true);
    text([...new Set(summary.buildings.map((b) => b.city))].join("   /   "), 40, 195, 515, 13);
    text("Document indicatif. Toute transmission nécessite l’accord du gestionnaire.", 40, 59, 515, 10);
    page = doc.addPage([595, 842]);
  }
  header();
  title("Portefeuille");
  line(
    "Immeubles  /  lots  /  surface privative",
    summary.buildings.length + "  /  " + t.lots + "  /  " + t.area + " m²",
  );
  line("Occupation par lots avec bail", t.occupancy == null ? "Sans objet" : t.occupancy + " %");
  line("Loyers contractuels annuels HT", eur(t.rent));
  line("Appels de loyer TTC émis sur 365 jours", eur(summary.invoiced));
  line("Règlements sur appels TTC sur 365 jours", eur(summary.collected));
  line("Charges propriétaire sur 365 jours", eur(t.ownerCosts));
  line("Loyers annuels HT moins charges propriétaire", eur(t.net));
  line("Travaux réalisés sur 365 jours, coûts renseignés", eur(t.completedWorks));
  line("Travaux planifiés sur les 365 prochains jours", eur(t.futureWorks));
  line("Diagnostics expirés enregistrés", String(t.expired));
  if (summary.debt) {
    y -= 8;
    title("Financement des actifs");
    line("Emprunts actifs rattachés aux immeubles", String(summary.debt.loans));
    line("Capital restant dû selon les échéanciers", eur(summary.debt.outstanding));
    line("Échéances prévues sur les 365 prochains jours", eur(summary.debt.payments));
    line("Couverture indicative des échéances", t.coverage == null ? "Sans objet" : t.coverage + " x");
  }
  y -= 8;
  title("Échéances théoriques des baux en vigueur");
  if (!summary.expiry.length) line("Aucun bail en vigueur", "—");
  for (const item of summary.expiry)
    line(item.year + "    /    " + item.leases + " bail(s), loyer annuel HT", eur(item.rent));
  y -= 8;
  title("Détail des actifs");
  for (const b of summary.buildings) {
    space(86);
    page.drawRectangle({ x: 40, y: y - 58, width: 515, height: 74, color: paper });
    text(b.name + "   /   " + b.city, 50, y - 4, 495, 11, true);
    text(
      b.area +
        " m²   ·   " +
        b.occupied +
        " / " +
        b.lots +
        " lots occupés   ·   " +
        b.activeLeases +
        " bail(s)   ·   " +
        b.expiring +
        " échéance(s) à 365 jours",
      50,
      y - 23,
      495,
    );
    text(
      "Loyers HT " +
        eur(b.rent) +
        "    /    Charges propriétaire " +
        eur(b.ownerCosts) +
        "    /    Travaux prévus " +
        eur(b.futureWorks),
      50,
      y - 42,
      495,
      9,
    );
    y -= 86;
  }
  space(122);
  title("Périmètre et méthode");
  for (const note of [
    "Période rétrospective de 365 jours à compter du " +
      date(summary.from) +
      " (Paris), jour de référence inclus.",
    "Occupation des lots selon les baux en vigueur, loyer annuel du bail rattaché à un seul lot principal.",
    "Appels TTC hors brouillons et annulations, hors avoirs. Règlements à la date du paiement, y compris agence.",
    "Les charges sont la part propriétaire enregistrée. Le solde indicatif ne constitue pas un résultat comptable.",
    "Échéances théoriques ou sorties connues, y compris les dates passées en cas de reconduction tacite.",
    ...(summary.debt
      ? [
          "Encours hors comptes courants et prêts globaux. Couverture = solde indicatif / échéances à 365 jours.",
        ]
      : []),
  ]) {
    text(note, 40, y, 520, 9);
    y -= 15;
  }
  return doc.save();
}
