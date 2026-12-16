// Synchronisation des transactions bancaires (Powens, Qonto) — module serveur
// interne, volontairement hors "use server" : ces fonctions n'ont pas de
// contrôle d'accès propre et ne doivent pas être exposées comme Server
// Actions. Appelants : actions de bank-connection (après
// requireSocietyActionContext) et le cron /api/cron/sync-bank (CRON_SECRET).
//
// Règle du solde (audit Codex du 16/12/2026, A243 et A244 ; même règle que
// l'import de relevés, A30) :
// - solde fourni par la banque (Powens `balance`, Qonto `balance_cents`) :
//   repris tel quel, valeur absolue — rejouer une synchronisation interrompue
//   donne le même solde ;
// - solde indisponible : les opérations sont insérées par lots, et chaque lot
//   met à jour le solde dans la MÊME `prisma.$transaction`, du montant des
//   seules opérations réellement insérées (`createManyAndReturn` +
//   `skipDuplicates`), calculé en centimes entiers. Une interruption annule le
//   lot entier : la relance le réinsère avec son solde, rien n'est perdu ni
//   compté deux fois ;
// - première synchronisation : `initialBalance` = solde − somme de TOUTES les
//   opérations du compte (idempotent, même après une première synchronisation
//   interrompue).

import { prisma } from "@/lib/prisma";
import {
  getPowensTransactions,
  getPowensUserAccounts,
  POWENS_TRANSACTIONS_MAX_PAGES,
  POWENS_TRANSACTIONS_PAGE_SIZE,
} from "@/lib/powens";
import { getQontoOrganization, getQontoTransactions } from "@/lib/qonto";
import { normalizeLabel } from "@/lib/normalize-label";
import { applyAutoTag } from "@/lib/transaction-auto-tag";
import { fromCents, sumCents, toCents } from "@/lib/money-cents";

/** Taille d'un lot d'insertion : chaque lot et son solde sont écrits ensemble. */
export const BANK_SYNC_BATCH_SIZE = 500;

/** Durée maximale d'une transaction de lot (insertion + solde). */
const BATCH_TRANSACTION_TIMEOUT_MS = 30_000;

/**
 * Synchronisation incomplète : la source a renvoyé plus de mouvements que le
 * plafond de sécurité (A245). Les mouvements reçus sont enregistrés avec leur
 * solde, mais la date de dernière synchronisation n'avance pas : le passage
 * suivant reprend la même fenêtre.
 */
export class BankSyncTruncatedError extends Error {
  constructor(public readonly imported: number) {
    super(
      `Synchronisation incomplète : ${imported} opération(s) importée(s), la banque en a renvoyé davantage que le plafond d'un passage. La suite sera reprise à la prochaine synchronisation.`
    );
    this.name = "BankSyncTruncatedError";
  }
}

export type SyncTransactionRow = {
  bankAccountId: string;
  transactionDate: Date;
  valueDate: Date | null;
  amount: number;
  label: string;
  reference: string;
  externalId: string;
  category: string | null;
  importBatch: string;
};

/**
 * Insère les opérations par lots. Chaque lot est écrit dans une
 * `prisma.$transaction` ; si `incrementBalance`, le solde du compte est mis à
 * jour dans la même transaction du montant des seules opérations insérées
 * (centimes entiers, ligne du compte verrouillée). Renvoie le nombre
 * d'opérations insérées et leur somme en centimes.
 */
export async function insertSyncedTransactions(
  bankAccountId: string,
  rows: SyncTransactionRow[],
  incrementBalance: boolean
): Promise<{ imported: number; insertedCents: number }> {
  let imported = 0;
  let insertedCents = 0;
  for (let i = 0; i < rows.length; i += BANK_SYNC_BATCH_SIZE) {
    const lot = rows.slice(i, i + BANK_SYNC_BATCH_SIZE);
    const result = await prisma.$transaction(
      async (tx) => {
        const created = await tx.bankTransaction.createManyAndReturn({
          data: lot,
          skipDuplicates: true,
          select: { amount: true },
        });
        const cents = sumCents(created.map((row) => row.amount));
        if (incrementBalance && cents !== 0) {
          await tx.$queryRaw`SELECT "id" FROM "BankAccount" WHERE "id" = ${bankAccountId} FOR UPDATE`;
          const account = await tx.bankAccount.findUniqueOrThrow({
            where: { id: bankAccountId },
            select: { currentBalance: true },
          });
          await tx.bankAccount.update({
            where: { id: bankAccountId },
            data: { currentBalance: fromCents(toCents(account.currentBalance ?? 0) + cents) },
          });
        }
        return { count: created.length, cents };
      },
      { timeout: BATCH_TRANSACTION_TIMEOUT_MS }
    );
    imported += result.count;
    insertedCents += result.cents;
  }
  return { imported, insertedCents };
}

/**
 * Écrit l'état final du compte après insertion, dans une transaction qui
 * verrouille la ligne : solde de la banque s'il est connu, `initialBalance`
 * recalculé à la première synchronisation (solde − somme de toutes les
 * opérations du compte).
 */
async function finalizeSyncedAccount(
  bankAccountId: string,
  params: {
    bankBalance: number | null;
    isFirstSync: boolean;
    extra: Record<string, unknown>;
  }
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const data: Record<string, unknown> = { ...params.extra };
    if (params.bankBalance !== null) {
      data.currentBalance = fromCents(toCents(params.bankBalance));
    }
    if (params.isFirstSync) {
      await tx.$queryRaw`SELECT "id" FROM "BankAccount" WHERE "id" = ${bankAccountId} FOR UPDATE`;
      const [account, sum] = await Promise.all([
        tx.bankAccount.findUniqueOrThrow({
          where: { id: bankAccountId },
          select: { currentBalance: true },
        }),
        tx.bankTransaction.aggregate({ where: { bankAccountId }, _sum: { amount: true } }),
      ]);
      const balance = params.bankBalance ?? account.currentBalance ?? 0;
      data.initialBalance = fromCents(toCents(balance) - toCents(sum._sum.amount ?? 0));
    }
    await tx.bankAccount.update({ where: { id: bankAccountId }, data });
  });
}

// syncAccountTransactionsInternal (partage avec le cron)
export async function syncAccountTransactionsInternal(
  societyId: string,
  bankAccountId: string,
  powensAccountId: number,
  userId: number,
  userToken: string
): Promise<number> {
  const attemptAt = new Date();
  const row = await prisma.bankAccount.findUnique({
    where: { id: bankAccountId },
    select: { lastSyncAt: true, connectionId: true, syncResumeOffset: true, syncResumeDateFrom: true },
  });
  const isFirstSync = !row?.lastSyncAt;

  // Toujours remonter 7 jours avant lastSyncAt pour rattraper les transactions manquées
  // Les doublons sont filtrés via externalId (contrainte unique [bankAccountId, externalId])
  let dateFrom: string;
  if (row?.lastSyncAt) {
    const bufferDate = new Date(row.lastSyncAt);
    bufferDate.setDate(bufferDate.getDate() - 7);
    dateFrom = bufferDate.toISOString().split("T")[0];
  } else {
    dateFrom = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  }
  // A284 (16/12/2026) : un passage tronqué au plafond de pages mémorise sa fenêtre et
  // le décalage atteint ; le suivant reprend LA MÊME fenêtre à ce décalage, moins une
  // page de recouvrement (une opération supprimée entre-temps décalerait la liste ;
  // les doublons sont écartés par l'index unique). Chaque passage progresse donc.
  let startOffset = 0;
  if (row?.syncResumeDateFrom && typeof row.syncResumeOffset === "number" && row.syncResumeOffset > 0) {
    dateFrom = row.syncResumeDateFrom;
    startOffset = Math.max(0, row.syncResumeOffset - POWENS_TRANSACTIONS_PAGE_SIZE);
  }

  let transactions;
  let truncated = false;
  let nextOffset: number | null = null;
  try {
    const fetched = await getPowensTransactions(
      userId, powensAccountId, userToken, dateFrom, POWENS_TRANSACTIONS_MAX_PAGES, startOffset
    );
    transactions = fetched.transactions;
    truncated = fetched.truncated;
    nextOffset = fetched.nextOffset ?? null;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    // 401 / 403 : le token est mort ou le consentement a été révoqué côté banque.
    // On passe la connexion en « expired » pour que l'UI propose le renouvellement.
    const isAuthError = /\((401|403)\)/.test(errorMessage);
    await prisma.bankAccount.update({
      where: { id: bankAccountId },
      data: { lastSyncAttemptAt: attemptAt, lastSyncError: errorMessage.slice(0, 500) },
    });
    if (isAuthError && row?.connectionId) {
      await prisma.bankConnection.update({
        where: { id: row.connectionId },
        data: { status: "expired" },
      }).catch(() => undefined);
    }
    throw error;
  }

  // Récupère le solde autoritaire côté Powens (point 3) + détecte un compte
  // clôturé côté banque (point 9). Si l'appel échoue, le solde est mis à jour
  // du montant des opérations réellement insérées (A243).
  let powensBalance: number | null = null;
  let powensDeleted = false;
  try {
    const accounts = await getPowensUserAccounts(userId, userToken);
    const match = accounts.find((a) => a.id === powensAccountId);
    if (match) {
      powensBalance = typeof match.balance === "number" ? match.balance : null;
      powensDeleted = Boolean(match.deleted) || match.disabled === true;
    }
  } catch {
    // ignore : solde mis à jour par les opérations insérées
  }

  // Pré-charge toutes les règles d'auto-tag de la société une seule fois (point 6)
  // au lieu d'un findFirst par transaction (évite ~500 requêtes par sync).
  const autoTagRules = await prisma.transactionAutoTag.findMany({
    where: { societyId },
    select: { normalizedLabel: true, category: true },
  }).catch(() => [] as Array<{ normalizedLabel: string; category: string }>);
  const autoTagMap = new Map(autoTagRules.map((r) => [r.normalizedLabel, r.category]));
  const autoTagHits = new Map<string, number>();

  const importBatch = "sync-" + String(Date.now());
  const toCreate: SyncTransactionRow[] = [];

  for (const tx of transactions) {
    const externalId = String(tx.id);
    const label = tx.simplified_wording ?? tx.label ?? tx.original_wording ?? "Transaction";

    // Date réelle de l'opération (point 4) : rdate si fourni, sinon date de
    // comptabilisation. Date de valeur : vdate (ou l'ancien value_date pour
    // compatibilité) avec fallback sur date.
    const txDate = tx.rdate ?? tx.date;
    const valueDateRaw = tx.vdate ?? tx.value_date ?? null;

    const norm = normalizeLabel(label);
    let category: string | null = null;
    if (norm && norm.length >= 3) {
      const cat = autoTagMap.get(norm);
      if (cat) {
        category = cat;
        autoTagHits.set(norm, (autoTagHits.get(norm) ?? 0) + 1);
      }
    }

    toCreate.push({
      bankAccountId,
      transactionDate: new Date(txDate),
      valueDate: valueDateRaw ? new Date(valueDateRaw) : null,
      amount: tx.value,
      label,
      reference: externalId,
      externalId,
      category,
      importBatch,
    });
  }

  // Insertion par lots (index unique [bankAccountId, externalId] +
  // skipDuplicates). Sans solde Powens, chaque lot incrémente le solde des
  // seules opérations insérées, dans la même transaction (A243, A244).
  const incrementBalance = powensBalance === null && !isFirstSync;
  const { imported } = await insertSyncedTransactions(bankAccountId, toCreate, incrementBalance);

  // Incrémente les compteurs auto-tag (hitCount) sans bloquer la sync si la
  // table n'existe pas sur une DB ancienne.
  if (autoTagHits.size > 0) {
    await Promise.all(
      Array.from(autoTagHits.entries()).map(([normalizedLabel, hits]) =>
        prisma.transactionAutoTag.update({
          where: { societyId_normalizedLabel: { societyId, normalizedLabel } },
          data: { hitCount: { increment: hits } },
        }).catch(() => undefined)
      )
    );
  }

  // MAJ du compte (point 3) : solde Powens tel quel si on l'a. La date de
  // dernière synchronisation n'avance pas si la liste reçue est tronquée
  // (A245) : le passage suivant reprend la même fenêtre.
  const extra: Record<string, unknown> = {
    lastSyncAttemptAt: attemptAt,
    lastSyncError: null,
  };
  if (powensDeleted) extra.isActive = false;
  if (truncated) {
    extra.lastSyncError = new BankSyncTruncatedError(imported).message.slice(0, 500);
    // Point de reprise (A284) : jamais en arrière par rapport au départ du passage.
    extra.syncResumeOffset = Math.max(nextOffset ?? 0, startOffset + POWENS_TRANSACTIONS_PAGE_SIZE);
    extra.syncResumeDateFrom = dateFrom;
  } else {
    extra.syncResumeOffset = null;
    extra.syncResumeDateFrom = null;
    if (powensBalance !== null || imported > 0 || startOffset > 0) extra.lastSyncAt = attemptAt;
  }
  await finalizeSyncedAccount(bankAccountId, {
    bankBalance: powensBalance,
    // Sans solde Powens ni opération insérée, l'ancien comportement ne
    // touchait pas au solde initial : on garde cette règle.
    isFirstSync: isFirstSync && (powensBalance !== null || imported > 0),
    extra,
  });

  await prisma.auditLog.create({ data: {
    societyId, action: "CREATE", entity: "BankTransaction", entityId: bankAccountId,
    details: {
      imported,
      source: "powens_sync",
      isFirstSync,
      powensBalanceApplied: powensBalance !== null,
      accountDeactivated: powensDeleted,
      truncated,
      ...(startOffset > 0 ? { resumedAtOffset: startOffset } : {}),
      ...(truncated ? { nextOffset } : {}),
    },
  } });
  if (truncated) throw new BankSyncTruncatedError(imported);
  return imported;
}

/** Solde Qonto du compte `bankAccountSlug` (centimes → euros), ou null. */
async function getQontoAccountBalance(
  slug: string,
  secretKey: string,
  bankAccountSlug: string
): Promise<number | null> {
  try {
    const organization = await getQontoOrganization(slug, secretKey);
    const account = organization.bank_accounts?.find((a) => a.slug === bankAccountSlug);
    if (!account) return null;
    if (typeof account.balance_cents === "number") return fromCents(account.balance_cents);
    return typeof account.balance === "number" ? account.balance : null;
  } catch {
    return null; // solde mis à jour par les opérations insérées
  }
}

// syncQontoTransactionsInternal (partagé avec le cron)
export async function syncQontoTransactionsInternal(
  societyId: string,
  bankAccountId: string,
  qontoAccountSlug: string,
  slug: string,
  secretKey: string
): Promise<number> {
  const attemptAt = new Date();
  const row = await prisma.bankAccount.findUnique({
    where: { id: bankAccountId },
    select: { lastSyncAt: true },
  });
  const isFirstSync = !row?.lastSyncAt;
  const dateFromDate = row?.lastSyncAt
    ? new Date(row.lastSyncAt.getTime() - 14 * 24 * 60 * 60 * 1000)
    : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const dateFrom = dateFromDate.toISOString();

  let transactions;
  try {
    transactions = await getQontoTransactions(slug, secretKey, qontoAccountSlug, dateFrom);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await prisma.bankAccount.update({
      where: { id: bankAccountId },
      data: { lastSyncAttemptAt: attemptAt, lastSyncError: errorMessage.slice(0, 500) },
    });
    throw error;
  }

  // Solde fourni par Qonto (A244) : valeur absolue, idempotente.
  const qontoBalance = await getQontoAccountBalance(slug, secretKey, qontoAccountSlug);

  // Ignorer les transactions non réglées ; écarter d'avance les références
  // connues (une seule requête) pour ne consulter l'auto-tag que des nouvelles.
  const settled = transactions.filter((tx) => Boolean(tx.settled_at));
  const known = settled.length > 0
    ? await prisma.bankTransaction.findMany({
        where: { bankAccountId, externalId: { in: settled.map((tx) => tx.transaction_id) } },
        select: { externalId: true },
      })
    : [];
  const knownIds = new Set(known.map((t) => t.externalId));

  const importBatch = "qonto-sync-" + String(Date.now());
  const toCreate: SyncTransactionRow[] = [];
  const seen = new Set<string>();
  for (const tx of settled) {
    const externalId = tx.transaction_id;
    if (knownIds.has(externalId) || seen.has(externalId)) continue;
    seen.add(externalId);
    const amount = tx.side === "debit" ? -Math.abs(tx.amount) : Math.abs(tx.amount);
    const label = tx.label || "Transaction Qonto";
    // Auto-tag : catégoriser automatiquement si le libellé est connu
    const autoCategory = await applyAutoTag(societyId, label);
    toCreate.push({
      bankAccountId,
      transactionDate: new Date(tx.settled_at as string),
      valueDate: tx.emitted_at ? new Date(tx.emitted_at) : null,
      amount,
      label,
      reference: tx.reference || externalId,
      category: tx.category || autoCategory,
      externalId,
      importBatch,
    });
  }

  // Insertion + solde dans la même transaction, par lot (A244).
  const incrementBalance = qontoBalance === null && !isFirstSync;
  const { imported } = await insertSyncedTransactions(bankAccountId, toCreate, incrementBalance);

  // Qonto : on met à jour lastSyncAt même à 0 tx (comportement historique,
  // la fenêtre de 14 j suffit pour rattraper les tx en retard).
  await finalizeSyncedAccount(bankAccountId, {
    bankBalance: qontoBalance,
    isFirstSync: isFirstSync && (qontoBalance !== null || imported > 0),
    extra: { lastSyncAt: attemptAt, lastSyncAttemptAt: attemptAt, lastSyncError: null },
  });

  await prisma.auditLog.create({
    data: {
      societyId,
      action: "CREATE",
      entity: "BankTransaction",
      entityId: bankAccountId,
      details: { imported, source: "qonto_sync", isFirstSync, qontoBalanceApplied: qontoBalance !== null },
    },
  });

  return imported;
}
