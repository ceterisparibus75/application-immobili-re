import { toParisDayKey as day, getParisDateParts } from "./paris-date";
import { toCents } from "./money-cents";
import type { IntegrityRevision, LeaseIntegrityIssue } from "./rent-revision-integrity";

// Alerte uniquement. Ne pas extrapoler à un prorata, un palier ou un autre avenant.
export function checkMonthlyRent(
  start: Date, end: Date, billed: number, revisions: IntegrityRevision[], changes: Date[], hasCredit = false,
): LeaseIntegrityIssue | null {
  const parts = getParisDateParts(start);
  const last = new Date(Date.UTC(parts.year, parts.month, 0));
  if (parts.day !== 1 || day(last) !== day(end) || !Number.isFinite(billed)) return null;
  // Révisions prétriées de la plus récente à la plus ancienne.
  const r = revisions.find(x => x.status === "VALIDEE" && day(x.effectiveDate) <= day(end));
  if (!r || changes.some(d => day(d) >= day(r.effectiveDate) && day(d) <= day(end))) return null;
  const expected = toCents(r.newRentHT);
  if (expected === toCents(billed) || r.previousRentHT <= 0 || expected <= 0) return null;
  const repeated = toCents(r.newRentHT * r.newRentHT / r.previousRentHT);
  if (toCents(billed) !== toCents(r.previousRentHT) && toCents(billed) !== repeated) return null;
  const detail = (day(r.effectiveDate) > day(start) ? " · prorata à vérifier" : "")
    + (hasCredit ? " · vérifier l’avoir existant avant toute correction" : "");
  return { code: "RENT_CALL_MISMATCH", message: `Loyer de ${day(start).slice(0,7)} à vérifier (${billed.toFixed(2)} € HT facturés, ${r.newRentHT.toFixed(2)} € HT après révision)${detail}` };
}
