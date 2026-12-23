"use server";

import { prisma } from "@/lib/prisma";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
} from "@/lib/action-society";
import { getOptionalAuthenticatedActionContext } from "@/lib/action-auth";
import { getOptionalAccessibleActiveSocietyId } from "@/lib/active-society";
import { getCreditNoteAmount } from "@/actions/tenant-shared";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { signedBalance } from "@/lib/money-cents";
import { echoReferences, isEchoPayment, isVirementMethod } from "@/lib/payment-echo";
import { loadBankTransactionShares, tenantShareOfTransaction, unallocatedAmount } from "@/lib/tenant-bank-share";
import { isNeutralizedCreditNote } from "@/lib/credit-note-neutralized";
import { balanceExclusionReason, isInvoiceInBalance } from "@/lib/balance-invoice-scope";
import { fetchListPage } from "@/lib/list-query";
import {
  buildTenantListOrderBy,
  buildTenantListWhere,
  parseTenantListQuery,
  type TenantListSort,
} from "@/lib/lists/tenant-list";

/**
 * Calcule le solde d'un locataire (montant dû).
 * Solde = ajustements manuels + factures TTC (hors annulées) - paiements - avoirs.
 * Un solde positif = le locataire doit de l'argent.
 */
export async function computeTenantBalance(societyId: string, tenantId: string): Promise<number> {
  await requireSocietyActionContext(societyId, { module: "locataires", permission: "read" });
  // Délègue au batch (traite bankFlows + manualPayments dédupliqués comme le
  // compte locataire) pour rester aligné avec l'affichage.
  const balances = await computeTenantBalances(societyId, [tenantId]);
  return balances.get(tenantId) ?? 0;
}

export async function getTenantsPaginated(
  societyId: string,
  params: {
    page?: number;
    pageSize?: number;
    search?: string;
    sort?: TenantListSort;
    order?: "asc" | "desc";
    /** statut, dossier, type, portail (anciens noms status / entityType / portal acceptés). */
    filters?: Record<string, string>;
  } = {}
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "locataires", permission: "read" });
  if (!context) return { data: [], total: 0 };

  // Revalidation systématique (liste blanche) même pour un appel serveur.
  const f = params.filters ?? {};
  const query = parseTenantListQuery({
    q: params.search,
    page: params.page ? String(params.page) : undefined,
    taille: params.pageSize ? String(params.pageSize) : undefined,
    tri: params.sort,
    ordre: params.order,
    statut: f.statut ?? f.status,
    dossier: f.dossier,
    type: f.type ?? f.entityType,
    portail: f.portail ?? f.portal,
  });
  const where = buildTenantListWhere(societyId, query);
  const orderBy = buildTenantListOrderBy(query);

  const { data, total, page, pageSize } = await fetchListPage({
    page: query.page,
    pageSize: query.pageSize,
    count: () => prisma.tenant.count({ where }),
    find: ({ skip, take }) => prisma.tenant.findMany({
      where,
      select: {
        id: true,
        entityType: true,
        companyName: true,
        companyLegalForm: true,
        siret: true,
        companyAddress: true,
        legalRepName: true,
        firstName: true,
        lastName: true,
        personalAddress: true,
        autoEntrepreneurSiret: true,
        email: true,
        phone: true,
        mobile: true,
        insuranceExpiresAt: true,
        insuranceUploadedAt: true,
        riskIndicator: true,
        isActive: true,
        portalAccess: {
          select: {
            isActive: true,
            invitedAt: true,
            lastLoginAt: true,
            activationCode: true,
          },
        },
        _count: { select: { leases: true } },
        leases: {
          where: { status: "EN_COURS", deletedAt: null },
          select: {
            id: true,
            currentRentHT: true,
            paymentFrequency: true,
            startDate: true,
            lot: {
              select: {
                number: true,
                building: { select: { id: true, name: true, addressLine1: true, postalCode: true, city: true } },
              },
            },
          },
          orderBy: { startDate: "desc" },
          take: 3,
        },
      },
      orderBy,
      skip,
      take,
    }),
  });

  // Calculer les soldes en batch pour éviter N+1
  const tenantIds = data.map((t) => t.id);
  const balances = await computeTenantBalances(societyId, tenantIds);
  const dataWithBalance = data.map((t) => ({
    ...t,
    balance: balances.get(t.id) ?? 0,
  }));

  return { data: dataWithBalance, total, page, pageSize };
}

export async function getTenants(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "locataires", permission: "read" });
  if (!context) return [];

  return prisma.tenant.findMany({
    where: { societyId, deletedAt: null },
    include: {
      _count: { select: { leases: true, documents: true } },
      leases: {
        where: { status: "EN_COURS", deletedAt: null },
        select: {
          id: true,
          currentRentHT: true,
          startDate: true,
          lot: {
            select: {
              number: true,
              building: { select: { name: true } },
            },
          },
        },
        orderBy: { startDate: "desc" },
        take: 3,
      },
    },
    orderBy: [{ companyName: "asc" }, { lastName: "asc" }],
  });
}

export async function getActiveTenants(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "locataires", permission: "read" });
  if (!context) return [];

  return prisma.tenant.findMany({
    where: { societyId, isActive: true, deletedAt: null },
    select: {
      id: true,
      entityType: true,
      companyName: true,
      firstName: true,
      lastName: true,
      email: true,
    },
    orderBy: [{ companyName: "asc" }, { lastName: "asc" }],
  });
}

export async function getTenantById(societyId: string, tenantId: string) {
  const context = await getOptionalSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE", module: "locataires", permission: "read",
  });
  if (!context) return null;

  return prisma.tenant.findFirst({
    where: { id: tenantId, societyId, deletedAt: null },
    select: {
      id: true,
      leases: {
        where: { societyId, deletedAt: null },
        orderBy: { startDate: "desc" },
        select: {
          id: true, status: true, startDate: true,
          lot: { select: { number: true, building: { select: { name: true } } } },
        },
      },
    },
  });
}

/**
 * Récupère le relevé de compte complet d'un locataire :
 * toutes les factures (appels de loyer, DG, régularisations, avoirs) et paiements.
 */
export async function getTenantAccountStatement(
  societyId: string,
  tenantId: string,
  opts: { excludeInvoiceId?: string } = {},
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "locataires", permission: "read" });
  if (!context) return null;

  const [allInvoices, adjustments] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        societyId,
        tenantId,
        ...(opts.excludeInvoiceId ? { id: { not: opts.excludeInvoiceId } } : {}),
      },
      select: {
        id: true,
        invoiceNumber: true,
        invoiceType: true,
        status: true,
        issueDate: true,
        dueDate: true,
        periodStart: true,
        periodEnd: true,
        totalHT: true,
        totalVAT: true,
        totalTTC: true,
        creditNoteFor: { select: { status: true } },
        payments: {
          select: {
            id: true,
            amount: true,
            paidAt: true,
            method: true,
            reference: true,
          },
          orderBy: { paidAt: "asc" },
        },
      },
      orderBy: { issueDate: "desc" },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: { societyId, tenantId },
      select: {
        id: true,
        label: true,
        amount: true,
        dueDate: true,
        notes: true,
        reference: true,
        periodLabel: true,
        periodStart: true,
        periodEnd: true,
        balanceAfter: true,
        source: true,
        importBatchId: true,
        createdAt: true,
        isReconciled: true,
        reconciledAt: true,
        reconciledBankTransactionId: true,
      },
      orderBy: { dueDate: "desc" },
    }),
  ]);

  // Avoir d'une facture annulée : la paire est neutre, l'avoir n'est ni
  // affiché ni compté (sinon crédit fantôme — anomalie B16).
  const invoices = allInvoices.filter((inv) => !isNeutralizedCreditNote(inv));
  // Le relevé suit la liste (décision du 18/12/2026, `balance-invoice-scope.ts`) :
  // une facture annulée ou en brouillon, une quittance, n'entrent pas dans le solde,
  // ni leur montant ni leurs règlements (paiements manuels et virements rapprochés).
  // Elles restent affichées dans l'onglet Facturation ; leurs règlements sont
  // signalés à part (`excludedPayments`).
  const countedInvoices = invoices.filter(isInvoiceInBalance);
  const excludedInvoices = invoices.filter((inv) => !isInvoiceInBalance(inv));

  // Charger les transactions bancaires liées aux reprises rapprochées pour
  // afficher la ligne "Paiement reprise" dans le compte locataire et calculer
  // un Total paiements / solde corrects.
  const reconciledTxIds = adjustments
    .map((adj) => adj.reconciledBankTransactionId)
    .filter((id): id is string => Boolean(id));
  const bankTransactions = reconciledTxIds.length
    ? await prisma.bankTransaction.findMany({
        where: { id: { in: reconciledTxIds } },
        select: { id: true, transactionDate: true, amount: true, label: true, reference: true },
      })
    : [];
  const txById = new Map(bankTransactions.map((tx) => [tx.id, tx]));

  // Enrichit chaque adjustment avec sa transaction bancaire éventuelle.
  const enrichedAdjustments = adjustments.map((adj) => ({
    ...adj,
    bankTransaction: adj.reconciledBankTransactionId
      ? txById.get(adj.reconciledBankTransactionId) ?? null
      : null,
  }));

  // Encaissements bancaires : on remonte les BankTransaction rapprochées avec
  // les Payment attachés aux factures de ce locataire pour rendre visible le
  // vrai flux (et surtout les surplus non affectés = crédits du client).
  const tenantInvoiceIds = countedInvoices.map((inv) => inv.id);
  const tenantReconciliations = tenantInvoiceIds.length
    ? (await prisma.bankReconciliation.findMany({
        where: { payment: { invoiceId: { in: tenantInvoiceIds } } },
        select: {
          amount: true,
          transactionId: true,
          transaction: {
            select: {
              id: true,
              transactionDate: true,
              amount: true,
              label: true,
              reference: true,
            },
          },
          payment: { select: { invoiceId: true } },
        },
      })) ?? []
    : [];

  // Part de chaque virement revenant à ce locataire (anomalie A02, règle du
  // 17/12/2026 — src/lib/tenant-bank-share.ts) : rapprochements de ses
  // factures + reprises débitrices soldées + surplus non affecté s'il est le
  // seul bénéficiaire. Un virement réparti entre deux locataires n'est jamais
  // compté en entier chez chacun. Les reprises rapprochées sont comptées dans
  // le total affecté (incident KSR juin 2026 : pas de surplus fantôme) et un
  // virement rapproché uniquement via une reprise reste visible (APRIS 62).
  type TouchedTx = { id: string; transactionDate: Date; label: string; reference: string | null; amount: number };
  const touchedTx = new Map<string, TouchedTx>();
  for (const r of tenantReconciliations) {
    touchedTx.set(r.transaction.id, { ...r.transaction, amount: Number(r.transaction.amount) });
  }
  for (const adj of enrichedAdjustments) {
    if (!adj.isReconciled || !adj.reconciledBankTransactionId || !adj.bankTransaction) continue;
    if (!touchedTx.has(adj.bankTransaction.id)) {
      touchedTx.set(adj.bankTransaction.id, { ...adj.bankTransaction, amount: Number(adj.bankTransaction.amount) });
    }
  }
  const shares = await loadBankTransactionShares([...touchedTx.values()], societyId);

  type TxAgg = {
    id: string;
    transactionDate: Date;
    label: string;
    reference: string | null;
    transactionAmount: number;
    allocatedToTenant: number;
    tenantAmount: number;
    unallocated: number;
    invoiceNumbers: string[];
  };
  const invoiceNumberById = new Map(
    invoices.map((i) => [i.id, i.invoiceNumber ?? "brouillon"]),
  );
  const txAggMap = new Map<string, TxAgg>();
  for (const tx of touchedTx.values()) {
    const share = shares.get(tx.id);
    txAggMap.set(tx.id, {
      id: tx.id,
      transactionDate: tx.transactionDate,
      label: tx.label,
      reference: tx.reference,
      transactionAmount: tx.amount,
      allocatedToTenant: share?.byTenant.get(tenantId) ?? 0,
      tenantAmount: share ? tenantShareOfTransaction(share, tenantId) : 0,
      // Part de la transaction affectée à personne (ni ce locataire, ni un autre).
      unallocated: share ? unallocatedAmount(share) : 0,
      invoiceNumbers: [],
    });
  }
  for (const r of tenantReconciliations) {
    const agg = txAggMap.get(r.transactionId);
    const invNum = r.payment.invoiceId ? invoiceNumberById.get(r.payment.invoiceId) ?? null : null;
    if (agg && invNum && !agg.invoiceNumbers.includes(invNum)) agg.invoiceNumbers.push(invNum);
  }
  const bankOverpayments = [...txAggMap.values()]
    // Ne remonter que les vrais surplus (crédits en faveur du locataire) sur
    // des transactions entrantes (amount > 0 = encaissement).
    .filter((t) => t.transactionAmount > 0 && t.unallocated > 0.005)
    .map((t) => ({
      id: t.id,
      transactionDate: t.transactionDate,
      label: t.label,
      reference: t.reference,
      transactionAmount: t.transactionAmount,
      allocatedToTenant: Math.round(t.allocatedToTenant * 100) / 100,
      unallocated: t.unallocated,
      invoiceNumbers: t.invoiceNumbers,
    }));

  // Flux bancaires : une ligne par BankTransaction créditrice rapprochée à ce
  // locataire (via Payment OU via TenantBalanceAdjustment). Le montant affiché
  // (`transactionAmount`) est la part du virement revenant à ce locataire ;
  // `fullTransactionAmount` garde le montant total du virement.
  const bankFlows = [...txAggMap.values()]
    .filter((t) => t.transactionAmount > 0 && t.tenantAmount > 0.005)
    .map((t) => ({
      id: t.id,
      transactionDate: t.transactionDate,
      label: t.label,
      reference: t.reference,
      transactionAmount: t.tenantAmount,
      fullTransactionAmount: t.transactionAmount,
      invoiceNumbers: t.invoiceNumbers,
      // Reprises de solde soldées par ce virement (labels).
      adjustmentLabels: enrichedAdjustments
        .filter((a) => a.reconciledBankTransactionId === t.id)
        .map((a) => a.label),
    }));

  // Paiements manuels : Payment attachés aux factures de ce locataire qui n'ont
  // AUCUNE BankReconciliation (chèque, espèces, virement non rapproché).
  const reconciledPaymentIdSet = new Set<string>();
  if (tenantInvoiceIds.length > 0) {
    const paymentReconciliations = (await prisma.bankReconciliation.findMany({
      where: { payment: { invoiceId: { in: tenantInvoiceIds } } },
      select: { paymentId: true },
    })) ?? [];
    for (const r of paymentReconciliations) reconciledPaymentIdSet.add(r.paymentId);
  }
  const manualPayments: Array<{
    id: string;
    paidAt: Date;
    amount: number;
    method: string | null;
    reference: string | null;
    invoiceNumber: string | null;
  }> = [];
  // Règle unique de l'écho (`payment-echo.ts`, décision du 18/12/2026 « Règle de la
  // liste ») : un paiement « virement » de même référence qu'un virement compté pour
  // ce locataire (rapproché d'une de ses factures ou d'une de ses reprises
  // rapprochées, quels que soient son sens et sa part) est un écho, non compté. Il
  // reste visible à part (`echoPayments`) avec la référence du virement, pour que
  // la ligne ne disparaisse pas sans explication.
  const bankFlowReferences = echoReferences([...touchedTx.values()].map((t) => t.reference));
  const echoPayments: Array<{
    id: string;
    paidAt: Date;
    amount: number;
    method: string | null;
    reference: string | null;
    invoiceNumber: string | null;
    /** Virement compté qui écarte ce paiement (même référence). */
    echoOf: {
      transactionDate: Date;
      reference: string;
      label: string;
      /** Faux si le virement n'apparaît pas dans les virements du compte (sortant ou part nulle). */
      shownInFlows: boolean;
    } | null;
  }> = [];
  // Virement compté par référence nettoyée (le plus ancien d'abord), pour
  // nommer dans l'encadré de la fiche le virement qui écarte un écho.
  const echoSourceByRef = new Map<string, TouchedTx>();
  for (const tx of [...touchedTx.values()].sort((a, b) => a.transactionDate.getTime() - b.transactionDate.getTime())) {
    const ref = tx.reference?.trim();
    if (ref && !echoSourceByRef.has(ref)) echoSourceByRef.set(ref, tx);
  }
  const shownFlowIds = new Set(bankFlows.map((f) => f.id));

  // Pièces comptées seulement : les quittances (paiements auto-créés qui
  // dupliquent celui de la facture d'origine), factures annulées et brouillons
  // sont écartés par `isInvoiceInBalance`.
  for (const inv of countedInvoices) {
    for (const p of inv.payments ?? []) {
      if (reconciledPaymentIdSet.has(p.id)) continue;
      const row = {
        id: p.id,
        paidAt: p.paidAt,
        amount: p.amount,
        method: p.method,
        reference: p.reference,
        invoiceNumber: inv.invoiceNumber ?? null,
      };
      if (isEchoPayment({ reference: p.reference, virement: isVirementMethod(p.method) }, bankFlowReferences)) {
        const source = echoSourceByRef.get(p.reference?.trim() ?? "");
        echoPayments.push({
          ...row,
          echoOf: source
            ? {
                transactionDate: source.transactionDate,
                reference: source.reference?.trim() ?? "",
                label: source.label,
                shownInFlows: shownFlowIds.has(source.id),
              }
            : null,
        });
        continue;
      }
      manualPayments.push(row);
    }
  }

  // Règlements des pièces hors solde (décision « Le relevé suit la liste ») :
  // signalés dans un encadré de la fiche, hors mouvements et totaux. Ils sont
  // réellement hors solde : un paiement manuel d'une pièce hors solde n'est
  // jamais déduit, et un rapprochement vers une telle pièce n'entre dans la part
  // d'aucun locataire et ne libère aucun reste du virement (décision D2 « Les
  // ignorer », `tenant-bank-share.ts`), même quand le virement est aussi
  // rapproché d'une facture comptée. Tous ceux
  // d'une facture annulée ou en brouillon ; pour une quittance, seulement ceux
  // rapprochés d'un virement (les paiements auto-créés d'une quittance doublent
  // celui de la facture d'origine et restent ignorés sans mention).
  const excludedInvoiceIds = excludedInvoices.map((inv) => inv.id);
  const excludedReconciliations = excludedInvoiceIds.length
    ? (await prisma.bankReconciliation.findMany({
        where: { payment: { invoiceId: { in: excludedInvoiceIds } } },
        select: {
          paymentId: true,
          transaction: { select: { transactionDate: true, reference: true, amount: true } },
        },
      })) ?? []
    : [];
  const excludedTxByPayment = new Map(
    excludedReconciliations.map((r) => [r.paymentId, { ...r.transaction, amount: Number(r.transaction.amount) }]),
  );
  const excludedPayments: Array<{
    id: string;
    paidAt: Date;
    amount: number;
    method: string | null;
    reference: string | null;
    invoiceNumber: string | null;
    invoiceStatus: string;
    reason: NonNullable<ReturnType<typeof balanceExclusionReason>>;
    bankTransaction: { transactionDate: Date; reference: string | null; amount: number } | null;
  }> = [];
  for (const inv of excludedInvoices) {
    const reason = balanceExclusionReason(inv);
    if (!reason) continue;
    for (const p of inv.payments ?? []) {
      const tx = excludedTxByPayment.get(p.id) ?? null;
      if (reason === "QUITTANCE" && !tx) continue;
      excludedPayments.push({
        id: p.id,
        paidAt: p.paidAt,
        amount: p.amount,
        method: p.method,
        reference: p.reference,
        invoiceNumber: inv.invoiceNumber ?? null,
        invoiceStatus: inv.status,
        reason,
        bankTransaction: tx,
      });
    }
  }

  // Calculer le solde courant à partir des MÊMES agrégats que ceux affichés :
  //   dettes  = factures non-AVOIR + toutes les reprises (débit)
  //   crédits = avoirs + virements bancaires réels (bankFlows) + paiements
  //             manuels non-écho
  //
  // On compte TOUTES les reprises (réconciliées ou non). Une reprise
  // réconciliée est consommée par un virement inclus dans bankFlows : le net
  // s'annule automatiquement. Une reprise non réconciliée reste une dette.
  //
  // Cet alignement évite qu'un Payment legacy filtré à l'affichage (echo d'un
  // virement) reste comptabilisé dans le solde (incident Chevalier — solde dû
  // affiché à -1 400 € alors que la colonne Solde tombait bien à 0 €).
  // Règle unique des soldes (`signedBalance`, décision « Centimes partout ») :
  // chaque montant arrondi au centime avant l'addition, comme computeTenantBalances.
  const amounts: number[] = enrichedAdjustments.map((adj) => adj.amount);
  for (const inv of countedInvoices) {
    if (inv.invoiceType === "AVOIR") {
      amounts.push(-getCreditNoteAmount(inv.totalTTC));
    } else {
      amounts.push(inv.totalTTC);
    }
  }
  for (const flow of bankFlows) amounts.push(-flow.transactionAmount);
  for (const p of manualPayments) amounts.push(-p.amount);

  return {
    invoices,
    adjustments: enrichedAdjustments,
    bankOverpayments,
    bankFlows,
    manualPayments,
    echoPayments,
    excludedPayments,
    balance: signedBalance(amounts),
  };
}

export async function getTenantsForSelect(): Promise<{ id: string; name: string }[]> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return [];

  const societyId = await getOptionalAccessibleActiveSocietyId(context.userId, { module: "locataires", permission: "read" });
  if (!societyId) return [];

  const tenants = await prisma.tenant.findMany({
    where: { societyId, isActive: true, deletedAt: null },
    select: { id: true, entityType: true, companyName: true, firstName: true, lastName: true },
    orderBy: [{ companyName: "asc" }, { lastName: "asc" }],
  });

  return tenants.map((t) => ({
    id: t.id,
    name: t.entityType === "PERSONNE_MORALE"
      ? (t.companyName ?? "—")
      : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "—",
  }));
}
