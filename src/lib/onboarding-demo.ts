// Données de démonstration du guide de démarrage (audit Codex A214, A215).
//
// Tout est créé dans UNE transaction : une interruption ne laisse aucune
// donnée partielle et une nouvelle tentative repart de zéro (auparavant, un
// échec après l'immeuble faisait répondre « Des données existent déjà » à
// chaque nouvel essai). Verrou consultatif par société : deux clics
// simultanés ne créent qu'un jeu de données.
//
// Le bail passe par le service commun (`lease-creation.ts`) et ses contrôles :
// habitation vide, sans TVA, durée cohérente avec les dates, LeaseLot et
// historique du titulaire. L'appel de loyer est calculé par le moteur de
// facturation (`buildRentCallLines`) : 850 € TTC pour 850 € HT sans TVA. Le
// paiement n'est marqué rapproché qu'avec son rapprochement, créé dans la
// même transaction.

import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encryption";
import {
  createLeaseInTransaction,
  prepareLeaseCreation,
  recordLeaseCreationAudit,
  type LeaseCreationRequest,
} from "@/lib/lease-creation";
import { computeProratedPeriodRent } from "@/lib/rent-period";
import { buildRentCallLines } from "@/actions/invoice-shared";
import { RECONCILIATION_PAYMENT_NOTE } from "@/actions/bank-reconciliation-shared";

export const DEMO_BUILDING_NAME = "Résidence Les Orchidées (démo)";
const DEMO_RENT_HT = 850;
const DEMO_TENANT_EMAIL = "demo-locataire@mygestia.example";

/** La société a déjà des immeubles : aucune donnée de démonstration n'est créée. */
export class DemoAlreadyExistsError extends Error {
  constructor() {
    super("Des données existent déjà");
    this.name = "DemoAlreadyExistsError";
  }
}

/**
 * Bail de démonstration : habitation vide sans TVA, commencé il y a six mois,
 * pour 6 ans (durée valable quelle que soit la forme juridique du bailleur ;
 * la date de fin découle de la durée), dépôt d'un mois de loyer.
 */
export function demoLeaseRequest(societyId: string, userId: string, now: Date = new Date()): LeaseCreationRequest {
  const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 6, 1));
  return {
    societyId,
    actorUserId: userId,
    source: "DEMONSTRATION",
    building: {
      create: {
        name: DEMO_BUILDING_NAME,
        addressLine1: "12 rue des Flamboyants",
        city: "Saint-Denis",
        postalCode: "97400",
        country: "France",
        buildingType: "MIXTE",
      },
    },
    primaryLot: {
      create: { number: "201", lotType: "APPARTEMENT", area: 65, description: "Apt T3 — 2e étage gauche (démo)" },
    },
    tenant: {
      create: {
        entityType: "PERSONNE_PHYSIQUE",
        firstName: "Marie",
        lastName: "Dupont (démo)",
        email: DEMO_TENANT_EMAIL,
        phone: "0692 00 00 00",
      },
    },
    terms: {
      leaseType: "HABITATION",
      destination: "HABITATION",
      startDate,
      durationMonths: 72,
      baseRentHT: DEMO_RENT_HT,
      depositAmount: DEMO_RENT_HT,
      paymentFrequency: "MENSUEL",
      billingTerm: "A_ECHOIR",
      vatApplicable: false,
      vatRate: 0,
    },
  };
}

export type DemoDataResult = {
  buildingId: string;
  lotIds: string[];
  tenantId: string;
  leaseId: string;
  invoiceId: string;
  bankAccountId: string;
};

export async function createDemoData(societyId: string, userId: string, now: Date = new Date()): Promise<DemoDataResult> {
  if ((await prisma.building.count({ where: { societyId } })) > 0) throw new DemoAlreadyExistsError();

  const prepared = await prepareLeaseCreation(demoLeaseRequest(societyId, userId, now));
  const { terms } = prepared.request;

  const created = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`onboarding-demo:${societyId}`}))`;
      if ((await tx.building.count({ where: { societyId } })) > 0) throw new DemoAlreadyExistsError();

      const lease = await createLeaseInTransaction(tx, prepared);

      // Second lot, vacant, dans le plafond du plan (recompté sous le verrou du service).
      const lotCount = prepared.maxLots === null ? 0 : await tx.lot.count({ where: { building: { societyId } } });
      const lot2 = prepared.maxLots === null || lotCount < prepared.maxLots
        ? await tx.lot.create({
            data: {
              buildingId: lease.buildingId,
              number: "101",
              lotType: "APPARTEMENT",
              area: 45,
              description: "Apt T2 — 1er étage droit (démo)",
              status: "VACANT",
              currentRent: 650,
            },
          })
        : null;

      // Appel de loyer du mois en cours : lignes du moteur de facturation.
      const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
      const dueDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 5));
      const billingLease = {
        id: lease.leaseId,
        startDate: prepared.startDate,
        endDate: prepared.endDate,
        entryDate: null,
        exitDate: null,
        status: "EN_COURS",
        currentRentHT: terms.baseRentHT,
        progressiveRent: null,
        rentFreeMonths: 0,
        rentSteps: [],
        rentRevisions: [],
        amendments: [],
        paymentFrequency: terms.paymentFrequency,
        vatApplicable: terms.vatApplicable,
        vatRate: terms.vatRate,
        chargeProvisions: [],
      };
      const prorated = computeProratedPeriodRent({ periodStart, periodEnd, lease: billingLease });
      const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
      const { lines } = await buildRentCallLines({
        lease: billingLease,
        prorated,
        periodStart,
        periodEnd,
        lotLabel: `${DEMO_BUILDING_NAME} – Lot 201`,
        periodLabel,
        revisionsFromLease: true,
      });
      const totalHT = lines.reduce((s, l) => s + l.totalHT, 0);
      const totalVAT = lines.reduce((s, l) => s + l.totalVAT, 0);
      const totalTTC = totalHT + totalVAT;
      const suffix = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

      const invoice = await tx.invoice.create({
        data: {
          societyId,
          leaseId: lease.leaseId,
          tenantId: lease.tenantId,
          invoiceNumber: `DEMO-${suffix}`,
          invoiceType: "APPEL_LOYER",
          status: "PAYE",
          issueDate: periodStart,
          dueDate,
          periodStart,
          periodEnd,
          totalHT,
          totalVAT,
          totalTTC,
          validatedAt: periodStart,
          sentAt: periodStart,
          sentBy: DEMO_TENANT_EMAIL,
          lines: { create: lines.map((l) => ({ ...l, accountingAccountCode: "706000" })) },
        },
      });

      // Quittance de la même période : un reçu, SANS paiement propre (15/12/2026).
      await tx.invoice.create({
        data: {
          societyId,
          leaseId: lease.leaseId,
          tenantId: lease.tenantId,
          invoiceNumber: `DEMO-Q-${suffix}`,
          invoiceType: "QUITTANCE",
          status: "PAYE",
          issueDate: dueDate,
          dueDate,
          periodStart,
          periodEnd,
          totalHT,
          totalVAT,
          totalTTC,
          validatedAt: dueDate,
          lines: { create: lines },
        },
      });

      const bankAccount = await tx.bankAccount.create({
        data: {
          societyId,
          bankName: "Banque Démo",
          accountName: "Compte loyers - démo",
          ibanEncrypted: encrypt("FR7612345123451234567890138"),
          initialBalance: 12500,
          currentBalance: 12500 + totalTTC,
        },
      });

      const reference = `VIR-DEMO-LOYER-${suffix}`;
      const transaction = await tx.bankTransaction.create({
        data: {
          bankAccountId: bankAccount.id,
          transactionDate: dueDate,
          valueDate: dueDate,
          amount: totalTTC,
          label: "VIR SEPA MARIE DUPONT LOYER DEMO",
          reference,
          category: "LOYERS",
          isReconciled: true,
          importBatch: "demo-onboarding",
          externalId: `demo-${societyId}-${suffix}`,
        },
      });

      // Paiement rapproché AVEC son rapprochement (même transaction), porteur du
      // marqueur du rapprochement bancaire : annuler le rapprochement le
      // supprime, comme un paiement créé par « Rapprocher avec une facture ».
      const payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: totalTTC,
          paidAt: dueDate,
          method: "virement",
          reference,
          notes: RECONCILIATION_PAYMENT_NOTE,
          isReconciled: true,
        },
      });
      await tx.bankReconciliation.create({
        data: {
          transactionId: transaction.id,
          paymentId: payment.id,
          amount: totalTTC,
          isValidated: true,
          validatedAt: dueDate,
          validatedBy: userId,
          notes: "Rapprochement de démonstration",
        },
      });

      return { lease, lot2Id: lot2?.id ?? null, invoiceId: invoice.id, bankAccountId: bankAccount.id };
    },
    { timeout: 20_000 },
  );

  await recordLeaseCreationAudit(prepared, created.lease);

  return {
    buildingId: created.lease.buildingId,
    lotIds: [created.lease.lotId, ...(created.lot2Id ? [created.lot2Id] : [])],
    tenantId: created.lease.tenantId,
    leaseId: created.lease.leaseId,
    invoiceId: created.invoiceId,
    bankAccountId: created.bankAccountId,
  };
}
