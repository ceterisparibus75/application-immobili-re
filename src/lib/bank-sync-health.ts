import { prisma } from "@/lib/prisma";

/**
 * Diagnostic de santé de la synchronisation bancaire.
 * Distingue trois signaux :
 *  - consentement PSD2 arrivant à expiration ou déjà expiré (Powens : 90 j)
 *  - dernière réussite absente, ancienne ou import incomplet
 *  - erreur remontée par l'API bancaire au dernier passage
 */
export type BankSyncHealthAlert = {
  bankAccountId: string;
  connectionId: string | null;
  accountName: string;
  bankName: string;
  provider: "POWENS" | "QONTO" | "OTHER";
  severity: "warning" | "danger";
  kind: "expiring" | "expired" | "stale" | "error";
  message: string;
  detail: string | null;
  lastSyncAt: Date | null;
  lastSyncAttemptAt: Date | null;
  expiresAt: Date | null;
  freshness?: string | null;
};

const EXPIRY_WARNING_DAYS = 15;
const STALE_HOURS = 48;

function providerFrom(value: string | null | undefined): BankSyncHealthAlert["provider"] {
  if (value === "POWENS") return "POWENS";
  if (value === "QONTO") return "QONTO";
  return "OTHER";
}

function humanDelay(from: Date, to: Date): string {
  const ms = to.getTime() - from.getTime();
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} jour${days > 1 ? "s" : ""}`;
}

export async function getBankSyncHealthAlerts(societyId: string): Promise<BankSyncHealthAlert[]> {
  const accounts = await prisma.bankAccount.findMany({
    where: { societyId, isActive: true },
    select: {
      id: true,
      accountName: true,
      bankName: true,
      lastSyncAt: true,
      lastSyncAttemptAt: true,
      lastSyncError: true,
      syncResumeOffset: true,
      connectionId: true,
      connection: {
        select: { provider: true, status: true, expiresAt: true },
      },
    },
  });

  const now = new Date();
  const alerts: BankSyncHealthAlert[] = [];

  for (const account of accounts) {
    const connection = account.connection;
    // On ignore les comptes purement manuels (pas de provider)
    if (!connection) continue;
    const provider = providerFrom(connection.provider);
    if (provider === "OTHER") continue;

    // Une tentative récente ne rajeunit pas le dernier import. Conserver
    // le diagnostic même si un avis de consentement est aussi présent.
    const last = account.lastSyncAt;
    let freshness: string | null = null;
    if (account.syncResumeOffset != null) freshness = "Import incomplet";
    else if (!last) freshness = "Aucune synchronisation réussie renseignée";
    else if (last > now) freshness = "Date de synchronisation à vérifier";
    else if (now.getTime() - last.getTime() >= STALE_HOURS * 3_600_000)
      freshness = `Dernière synchronisation réussie il y a ${humanDelay(last, now)}`;

    const base = {
      freshness,
      bankAccountId: account.id,
      connectionId: account.connectionId,
      accountName: account.accountName,
      bankName: account.bankName,
      provider,
      lastSyncAt: account.lastSyncAt,
      lastSyncAttemptAt: account.lastSyncAttemptAt,
      expiresAt: connection.expiresAt,
    };

    // 1. Erreur remontée au dernier passage — le plus grave, affiché prioritairement
    if (account.lastSyncError) {
      alerts.push({
        ...base,
        severity: "danger",
        kind: "error",
        message: "Synchronisation en erreur",
        detail: account.lastSyncError,
      });
      continue;
    }

    // 2. Consentement PSD2 expiré ou proche de l'être (Powens surtout)
    if (connection.expiresAt) {
      const expiresAt = connection.expiresAt;
      if (expiresAt.getTime() <= now.getTime()) {
        alerts.push({
          ...base,
          severity: "danger",
          kind: "expired",
          message: "Consentement bancaire expiré",
          detail: `Renouvellement requis pour reprendre la synchronisation (mandat PSD2 expiré le ${expiresAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}).`,
        });
        continue;
      }
      const daysUntil = Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000);
      if (daysUntil <= EXPIRY_WARNING_DAYS) {
        alerts.push({
          ...base,
          severity: "warning",
          kind: "expiring",
          message: `Consentement à renouveler dans ${daysUntil} jour${daysUntil > 1 ? "s" : ""}`,
          detail: `Après le ${expiresAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}, la synchronisation risque de s’interrompre. Vérifiez l’avis avec le titulaire.`,
        });
        continue;
      }
    }

    if (freshness) {
      alerts.push({
        ...base,
        severity: "warning",
        kind: "stale",
        message: freshness,
        detail: "Comparez le solde et les dernières opérations avec le relevé avant de vous fier au disponible.",
      });
    }
  }

  // Danger d'abord, puis warning
  return alerts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "danger" ? -1 : 1;
    return 0;
  });
}
