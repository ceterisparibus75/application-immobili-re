import { toParisDay } from "@/lib/paris-date";

/** Date valide, ou null (borne absente ou illisible = pas de borne). */
export function validDay(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : toParisDay(date);
}

/** La provision est-elle en vigueur le jour `date` (bornes incluses) ? */
export function provisionInForceOn(provision: { startDate?: Date | null; endDate?: Date | null }, date: Date): boolean {
  const day = toParisDay(new Date(date)).getTime();
  const start = validDay(provision.startDate);
  const end = validDay(provision.endDate);
  if (start && start.getTime() > day) return false;
  if (end && end.getTime() < day) return false;
  return true;
}
