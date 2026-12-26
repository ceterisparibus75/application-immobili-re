import { evaluateAcquisitions } from "./dataroom-commercial";
import { exportIndex } from "./dataroom-preparation";
import { roundCents } from "./invoice-rounding";

export type OfferList = Parameters<typeof evaluateAcquisitions>[0];
export type OfferCriteria = { price: string; days: string; financing: string };
export type OfferOrder = "price" | "speed" | "targets" | "review";

export function compareOffers(bids: OfferList, revision: number, criteria: OfferCriteria, order: OfferOrder) {
  const price = criteria.price.trim();
  const floor = Number(price.replace(/[ \u00a0\u202f]/g, "").replace(",", "."));
  const days = Number(criteria.days);
  const invalidPrice =
    !!price &&
    (!/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d{1,2})?$/.test(price) ||
      floor > 999_999_999_999.99 ||
      floor <= 0);
  const invalidDays = !!criteria.days && (!/^\d+$/.test(criteria.days) || days < 1 || days > 730);
  const invalid = invalidPrice || invalidDays;
  const target = invalid ? {} : { floor, days, financing: criteria.financing };
  const rows = evaluateAcquisitions(bids, revision, target).map((bid, i) => {
    const missing: string[] = [];
    if (!bid.financing) missing.push("Financement");
    if (!bid.conditions.trim()) missing.push("Conditions");
    if (!bid.closingDays) missing.push("Délai");
    const delta = target.floor ? roundCents(bid.amount - target.floor) : null;
    return {
      ...bid,
      number: i + 1,
      missing,
      delta,
      percent: delta === null ? null : roundCents((100 * delta) / floor),
    };
  });
  const speed = (row: (typeof rows)[number]) => row.closingDays ?? 731;
  rows.sort((a, b) => {
    if (order === "speed") return speed(a) - speed(b) || b.amount - a.amount;
    if (order === "review") return b.missing.length - a.missing.length || b.amount - a.amount;
    if (order === "targets")
      return (
        a.gaps.length - b.gaps.length ||
        a.missing.length - b.missing.length ||
        speed(a) - speed(b) ||
        b.amount - a.amount
      );
    return b.amount - a.amount || speed(a) - speed(b);
  });
  return { rows, target, invalidPrice, invalidDays, invalid };
}

type Comparison = ReturnType<typeof compareOffers>;
const decimal = (n: number) => n.toFixed(2).replace(".", ",");

// Ne jamais exporter les adresses, les UUID ni les conditions libres des invités.
export function selectedOffersCsv(comparison: Comparison, ids: ReadonlySet<string>) {
  const { rows, target, invalid } = comparison;
  const selected = rows.filter((row) => ids.has(row.id));
  if (invalid || !selected.length) return null;
  return exportIndex([
    [
      "Version",
      "N° offre",
      "Prix EUR",
      "Cible EUR",
      "Position",
      "Écart absolu EUR",
      "Écart absolu %",
      "Financement",
      "Délai en jours",
      "Délai max.",
      "Financement souhaité",
      "Écarts aux critères",
      "À préciser",
      "Mentions à relire",
    ],
    ...selected.map((row) => [
      String(row.revision),
      String(row.number),
      decimal(row.amount),
      target.floor ? decimal(target.floor) : "",
      row.delta === null ? "" : row.delta < 0 ? "Sous la cible" : row.delta > 0 ? "Au-dessus" : "À la cible",
      row.delta === null ? "" : decimal(Math.abs(row.delta)),
      row.percent === null ? "" : decimal(Math.abs(row.percent)),
      row.financing,
      String(row.closingDays ?? ""),
      target.days ? String(target.days) : "",
      target.financing || "",
      row.gaps.join(" · "),
      row.missing.join(" · "),
      row.topics.join(" · "),
    ]),
  ]);
}
