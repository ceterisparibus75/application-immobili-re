/**
 * Sérialisation des ressources exposées par l'API publique v1 et les webhooks.
 *
 * Liste BLANCHE : chaque route sélectionne uniquement les colonnes ci-dessous
 * (`select` Prisma) et les recopie champ par champ. Aucune donnée chiffrée
 * (IBAN, jetons), aucun chemin de stockage, aucune note interne ni secret ne
 * peut sortir, même si une colonne est ajoutée plus tard au modèle.
 */

export const buildingSelect = {
  id: true,
  name: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  postalCode: true,
  country: true,
  buildingType: true,
  createdAt: true,
  _count: { select: { lots: true } },
} as const;

export type BuildingRow = {
  id: string;
  name: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  postalCode: string;
  country: string;
  buildingType: string;
  createdAt: Date;
  _count?: { lots: number };
};

export function serializeBuilding(b: BuildingRow) {
  return {
    id: b.id,
    name: b.name,
    addressLine1: b.addressLine1,
    addressLine2: b.addressLine2,
    city: b.city,
    postalCode: b.postalCode,
    country: b.country,
    buildingType: b.buildingType,
    lotsCount: b._count?.lots ?? 0,
    createdAt: b.createdAt.toISOString(),
  };
}

export const lotSelect = {
  id: true,
  number: true,
  lotType: true,
  status: true,
  area: true,
  floor: true,
  currentRent: true,
  buildingId: true,
  createdAt: true,
} as const;

export type LotRow = {
  id: string;
  number: string;
  lotType: string;
  status: string;
  area: number;
  floor: string | null;
  currentRent: number | null;
  buildingId: string;
  createdAt: Date;
};

export function serializeLot(l: LotRow) {
  return {
    id: l.id,
    number: l.number,
    type: l.lotType,
    status: l.status,
    area: l.area,
    floor: l.floor,
    currentRent: l.currentRent,
    buildingId: l.buildingId,
    createdAt: l.createdAt.toISOString(),
  };
}

export const tenantSelect = {
  id: true,
  entityType: true,
  displayName: true,
  companyName: true,
  firstName: true,
  lastName: true,
  email: true,
  isActive: true,
  createdAt: true,
} as const;

export type TenantRow = {
  id: string;
  entityType: string;
  displayName: string | null;
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string;
  isActive: boolean;
  createdAt: Date;
};

export function serializeTenant(t: TenantRow) {
  return {
    id: t.id,
    entityType: t.entityType,
    displayName: t.displayName,
    companyName: t.companyName,
    firstName: t.firstName,
    lastName: t.lastName,
    email: t.email,
    isActive: t.isActive,
    createdAt: t.createdAt.toISOString(),
  };
}

export const leaseSelect = {
  id: true,
  leaseNumber: true,
  leaseType: true,
  status: true,
  startDate: true,
  endDate: true,
  currentRentHT: true,
  paymentFrequency: true,
  tenantId: true,
  lotId: true,
  createdAt: true,
} as const;

export type LeaseRow = {
  id: string;
  leaseNumber: string | null;
  leaseType: string;
  status: string;
  startDate: Date;
  endDate: Date;
  currentRentHT: number;
  paymentFrequency: string;
  tenantId: string;
  lotId: string;
  createdAt: Date;
};

export function serializeLease(l: LeaseRow) {
  return {
    id: l.id,
    number: l.leaseNumber,
    type: l.leaseType,
    status: l.status,
    startDate: l.startDate.toISOString(),
    endDate: l.endDate.toISOString(),
    currentRentHT: l.currentRentHT,
    paymentFrequency: l.paymentFrequency,
    tenantId: l.tenantId,
    lotId: l.lotId,
    createdAt: l.createdAt.toISOString(),
  };
}

export const invoiceSelect = {
  id: true,
  invoiceNumber: true,
  invoiceType: true,
  status: true,
  totalHT: true,
  totalVAT: true,
  totalTTC: true,
  issueDate: true,
  dueDate: true,
  tenantId: true,
  leaseId: true,
  createdAt: true,
} as const;

export type InvoiceRow = {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  status: string;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
  issueDate: Date;
  dueDate: Date;
  tenantId: string;
  leaseId: string | null;
  createdAt: Date;
};

export function serializeInvoice(i: InvoiceRow) {
  return {
    id: i.id,
    number: i.invoiceNumber,
    type: i.invoiceType,
    status: i.status,
    totalHT: i.totalHT,
    totalVAT: i.totalVAT,
    totalTTC: i.totalTTC,
    issueDate: i.issueDate.toISOString(),
    dueDate: i.dueDate.toISOString(),
    tenantId: i.tenantId,
    leaseId: i.leaseId,
    createdAt: i.createdAt.toISOString(),
  };
}

export const webhookSelect = {
  id: true,
  url: true,
  events: true,
  isActive: true,
  createdAt: true,
} as const;

export type WebhookRow = { id: string; url: string; events: string[]; isActive: boolean; createdAt: Date };

/** Le secret de signature n'est JAMAIS relu : il n'apparaît que dans la réponse de création. */
export function serializeWebhook(w: WebhookRow) {
  return {
    id: w.id,
    url: w.url,
    events: w.events,
    isActive: w.isActive,
    createdAt: w.createdAt.toISOString(),
  };
}
