import type { InvoicePdfData } from "./invoice-pdf";

type Source = {
  societyId: string; tenantId: string; leaseId: string | null; buildingId: string | null;
  invoiceType: string; issueDate: Date;
  lease: {
    id: string; societyId: string; tenantId: string; deletedAt: Date | null; lotId: string;
    leaseLots: { lot: { buildingId: string } }[];
    lot: { id: string; buildingId: string; building: {
      id: string; societyId: string; country: string; postalCode: string; city: string;
      addressLine1: string; addressLine2: string | null; updatedAt: Date;
    } };
  } | null;
  creditNoteFor: {
    societyId: string; tenantId: string; leaseId: string | null; buildingId: string | null;
    invoiceType: string; issueDate: Date;
  } | null;
};

// Une seule adresse pour le loyer et son avoir. En cas de doute, conserver
// le diagnostic de lieu manquant, jamais l'adresse de facturation du client.
export function rentalLocation(i: Source): InvoicePdfData["verifiedServiceLocation"] {
  const l = i.lease;
  if (!l || !i.leaseId || l.id !== i.leaseId || l.deletedAt !== null ||
      l.societyId !== i.societyId || l.tenantId !== i.tenantId || !l.lot ||
      l.lot.id !== l.lotId || !Array.isArray(l.leaseLots)) return;
  const b = l.lot.building;
  if (!b || !b.id || b.societyId !== i.societyId || b.id !== l.lot.buildingId ||
      (i.buildingId != null && b.id !== i.buildingId) ||
      l.leaseLots.some(link => link.lot.buildingId !== b.id)) return;
  const origin = i.invoiceType === "AVOIR" ? i.creditNoteFor : i;
  if (!origin || origin.invoiceType !== "APPEL_LOYER" ||
      origin.societyId !== i.societyId || origin.tenantId !== i.tenantId ||
      origin.leaseId !== l.id || (origin.buildingId != null && origin.buildingId !== b.id) ||
      !(origin.issueDate <= i.issueDate) || !(b.updatedAt <= origin.issueDate)) return;
  if (!["France","FR"].includes(b.country) || b.addressLine2?.trim() ||
      !/^\d{5}$/.test(b.postalCode) || b.postalCode === "00000" ||
      ![b.addressLine1,b.city].every(s => typeof s === "string" && s === s.trim() &&
        s.length <= 70 && /\p{L}/u.test(s) && !/[\r\n\t]/.test(s))) return;
  return {line1:b.addressLine1, postCode:b.postalCode, city:b.city, countryCode:"FR"};
}
