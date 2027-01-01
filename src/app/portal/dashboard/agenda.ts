import { portalInvoiceRemainingDue } from "@/lib/portal-amount-due";
import { toCents } from "@/lib/money-cents";

const paris = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" });
export const dayOf = (date: Date) => Number.isFinite(date.getTime()) ? paris.format(date) : "";
const kinds: Record<string,string> = {
  APPEL_LOYER: "Loyer", REGULARISATION_CHARGES: "Régularisation de charges",
  DEPOT_DE_GARANTIE: "Dépôt de garantie", REFACTURATION: "Refacturation",
};
type Invoice = Parameters<typeof portalInvoiceRemainingDue>[0] & {
  invoiceNumber: string | null; dueDate: Date; invoiceType: string;
};
export function openItems(invoices: Invoice[]) {
  return invoices.flatMap(invoice => {
    const cents = toCents(portalInvoiceRemainingDue(invoice));
    return cents > 0 ? [{
      day: dayOf(invoice.dueDate), cents,
      ref: invoice.invoiceNumber?.trim() || "Sans numéro",
      kind: kinds[invoice.invoiceType] ?? "Facture",
    }] : [];
  }).sort((a,b) => (a.day || "9999-99-99").localeCompare(b.day || "9999-99-99") || a.ref.localeCompare(b.ref,"fr"));
}
export type Item = ReturnType<typeof openItems>[number];
export const sum = (items: Item[]) => items.reduce((n,x) => n+x.cents,0);
export const dateLabel = (day: string) => day ? day.split("-").reverse().join("/") : "Date à vérifier";
export function shift(day: string, delta: number) {
  const d = new Date(day+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+delta);
  return d.toISOString().slice(0,10);
}
export function budget(raw: string) {
  const value = raw.trim();
  return /^\d{1,9}([,.]\d{1,2})?$/.test(value) ? toCents(Number(value.replace(",","."))) : null;
}
export function plan(items: Item[], until: string, available: number | null) {
  let total = 0, first = "", missing = 0;
  for (const x of items) {
    if (!x.day) missing += x.cents;
    else if (x.day <= until) {
      total += x.cents;
      if (!first && available !== null && total > available) first = x.day;
    }
  }
  return { total, first, missing };
}
