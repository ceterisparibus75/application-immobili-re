import { addUtcMonthsClamped } from "./date-months";
import { toParisDayKey } from "./paris-date";
import { isResidentialLease } from "./charge-statement-rules";

function plusMonths(day: string, count: number) {
  return addUtcMonthsClamped(new Date(day), count).toISOString().slice(0, 10);
}
export function displayDay(day: string) {
  return day.split("-").reverse().join("/");
}

type Receipt = { sent: string; received: string };
export function chargeDeadlines(type: string, year: number, receipts: Receipt[],
  buildings: { name: string; copro: boolean; rendition?: string }[], now = new Date()) {
  const today = toParisDayKey(now);
  const notices: string[] = [];
  const alerts: string[] = [];
  const first = receipts.map(r => r.received).sort()[0];
  const last = receipts.map(r => r.sent).sort().at(-1);
  let hold = "";
  if (isResidentialLease(type) && type !== "MOBILITE") {
    if (!first) hold = "Facturation bloquée en attente d’une livraison confirmée ou d’une preuve de communication externe.";
    else {
      const earliest = plusMonths(first, 1);
      notices.push("Communication confirmée le " + displayDay(first) + " · Régularisation à partir du " + displayDay(earliest));
      if (today < earliest) hold = "Attendez le " + displayDay(earliest) + " pour régulariser les charges.";
    }
    if (last) notices.push("Justificatifs à tenir à disposition jusqu’au " + displayDay(plusMonths(last, 6)));
    if (today > (year + 1) + "-12-31") alerts.push("Vérifiez l’année d’exigibilité et le droit au paiement par douzièmes sur demande.");
  }
  if (type === "COMMERCIAL_369") {
    for (const b of buildings) {
      if (b.copro && !b.rendition) {
        alerts.push(b.name + " · Date de reddition manquante. Délai de trois mois à vérifier.");
        continue;
      }
      const limit = b.rendition ? plusMonths(b.rendition, 3) : (year + 1) + "-09-30";
      const late = (first ?? today) > limit;
      (late ? alerts : notices).push(b.name + (b.rendition ? " · Copropriété" : " · Hors copropriété à confirmer") +
        " · " + (late ? "Délai dépassé" : "Échéance") + " au " + displayDay(limit) +
        (first ? " · Communication le " + displayDay(first) : " · Communication non confirmée"));
    }
  }
  return { hold, notices, alerts };
}
