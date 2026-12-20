import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encryption";
import {
  BankSyncTruncatedError,
  syncAccountTransactionsInternal,
  syncQontoTransactionsInternal,
} from "@/lib/bank-sync";
import { getPowensConnectionsStatus, getPowensUserAccounts } from "@/lib/powens";
import { assessPowensConnections } from "@/lib/powens-connection-state";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";

// Vercel Pro : 300s de budget côté runtime. Permet d'absorber la pagination
// Powens (pagination complète, A245) × plusieurs sociétés.
export const maxDuration = 300;

/**
 * Route CRON : synchronise automatiquement les transactions de tous les comptes
 * bancaires connectés (Powens + Qonto) de toutes les sociétés.
 *
 * Planifié via Vercel Cron (vercel.json) :
 * { "crons": [{ "path": "/api/cron/sync-bank", "schedule": "0 6 * * *" }] }
 *
 * Protégée par le header Authorization: Bearer CRON_SECRET
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  let totalImported = 0;
  const errors: string[] = [];
  let accountsSynced = 0;
  let connectionsExpiredByState = 0;

  // ─── Powens ────────────────────────────────────────────────────────────────

  const powensAccounts = await prisma.bankAccount.findMany({
    where: {
      powensAccountId: { not: null },
      isActive: true,
      society: { ...NOT_DEMO_SOCIETY, isActive: true },
    },
    select: {
      id: true,
      societyId: true,
      powensAccountId: true,
      connectionId: true,
      connection: {
        select: {
          id: true,
          powensUserId: true,
          powensAccessToken: true,
          powensConnectionId: true,
          status: true,
        },
      },
    },
  });

  // Pré-check de l'état Powens, une fois par connexion (point 7). On lit
  // /users/{id}/connections, et si une connexion est en SCARequired, wrongpass
  // etc., on écarte les comptes qu'elle porte. Évite d'épuiser le crédit API
  // en appelant /transactions sur un token qui ne retournera de toute façon
  // rien. Toutes les connexions de l'utilisateur sont examinées et chaque
  // compte est rattaché à sa connexion (`id_connection`) quand Powens le dit :
  // le résultat ne dépend plus de l'ordre de la réponse (A246).
  const powensDegraded = new Set<string>(); // connection.id (BDD) à ne pas synchroniser
  const powensDegradedAccounts = new Set<string>(); // bankAccount.id à ne pas synchroniser

  // Groupe les comptes par connexion : une seule lecture /connections par user
  const byConnection = new Map<string, {
    userToken: string;
    userId: number;
    connectionIdBdd: string;
    powensConnectionId: string | null;
    accounts: Array<{ id: string; powensAccountId: string }>;
  }>();
  for (const account of powensAccounts) {
    if (!account.connection) continue;
    if (!account.connection.powensAccessToken || !account.connection.powensUserId) continue;
    const existing = byConnection.get(account.connection.id);
    if (existing) {
      if (account.powensAccountId) existing.accounts.push({ id: account.id, powensAccountId: account.powensAccountId });
      continue;
    }
    try {
      byConnection.set(account.connection.id, {
        userToken: decrypt(account.connection.powensAccessToken),
        userId: parseInt(account.connection.powensUserId, 10),
        connectionIdBdd: account.connection.id,
        powensConnectionId: account.connection.powensConnectionId,
        accounts: account.powensAccountId ? [{ id: account.id, powensAccountId: account.powensAccountId }] : [],
      });
    } catch {
      // token illisible — sera signalé lors de la sync
    }
  }

  for (const entry of byConnection.values()) {
    try {
      const states = await getPowensConnectionsStatus(entry.userId, entry.userToken);

      // Rattachement compte → connexion Powens, utile dès qu'il y a plusieurs
      // connexions ou qu'aucun identifiant n'est enregistré.
      const accountConnections = new Map<string, number | null | undefined>();
      if (states.length > 1 || !entry.powensConnectionId) {
        try {
          const remoteAccounts = await getPowensUserAccounts(entry.userId, entry.userToken);
          for (const remote of remoteAccounts) accountConnections.set(String(remote.id), remote.id_connection);
        } catch {
          // rattachement indisponible : règles prudentes d'assessPowensConnections
        }
      }

      const assessment = assessPowensConnections({
        powensConnectionId: entry.powensConnectionId,
        states,
        accounts: entry.accounts,
        accountConnections,
      });

      if (assessment.linkPowensConnectionId) {
        try {
          await prisma.bankConnection.update({
            where: { id: entry.connectionIdBdd },
            data: { powensConnectionId: assessment.linkPowensConnectionId },
          });
        } catch {
          // rattachement non enregistré : sans incidence sur ce passage
        }
      }

      for (const accountId of assessment.degradedAccountIds) powensDegradedAccounts.add(accountId);
      if (assessment.expireConnection) {
        await prisma.bankConnection.update({
          where: { id: entry.connectionIdBdd },
          data: { status: "expired" },
        });
        powensDegraded.add(entry.connectionIdBdd);
        connectionsExpiredByState++;
        console.warn(
          `[cron/sync-bank] connexion ${entry.connectionIdBdd} marquée expired (state Powens: ${assessment.detectedStates.join(", ")})`
        );
      } else if (assessment.degradedAccountIds.size > 0) {
        errors.push(
          `Powens ${entry.connectionIdBdd} : renouvellement requis pour ${assessment.degradedAccountIds.size} compte(s) (${assessment.detectedStates.join(", ")})`
        );
      }
    } catch (error) {
      // Si le /connections lui-même échoue en 401/403, le token est mort.
      const msg = error instanceof Error ? error.message : String(error);
      if (/\((401|403)\)/.test(msg)) {
        await prisma.bankConnection.update({
          where: { id: entry.connectionIdBdd },
          data: { status: "expired" },
        }).catch(() => undefined);
        powensDegraded.add(entry.connectionIdBdd);
        connectionsExpiredByState++;
      } else {
        errors.push("Powens state check " + entry.connectionIdBdd + ": " + msg);
      }
    }
  }

  for (const account of powensAccounts) {
    if (!account.powensAccountId) continue;
    if (!account.connection || account.connection.status !== "active") continue;
    if (!account.connection.powensAccessToken || !account.connection.powensUserId) continue;
    if (powensDegraded.has(account.connection.id)) continue;
    if (powensDegradedAccounts.has(account.id)) continue;

    try {
      const userToken = decrypt(account.connection.powensAccessToken);
      const userId = parseInt(account.connection.powensUserId, 10);
      const powensAccountId = parseInt(account.powensAccountId, 10);

      const imported = await syncAccountTransactionsInternal(
        account.societyId,
        account.id,
        powensAccountId,
        userId,
        userToken
      );
      totalImported += imported;
      accountsSynced++;
    } catch (error) {
      // Liste tronquée (A245) : les opérations reçues sont enregistrées, la
      // suite sera reprise au passage suivant — compté comme un échec partiel.
      if (error instanceof BankSyncTruncatedError) totalImported += error.imported;
      const msg = "Powens " + account.id + ": " + (error instanceof Error ? error.message : "Erreur inconnue");
      errors.push(msg);
      console.error("[cron/sync-bank]", msg);
    }
  }

  // ─── Qonto ─────────────────────────────────────────────────────────────────

  const qontoAccounts = await prisma.bankAccount.findMany({
    where: {
      qontoAccountId: { not: null },
      isActive: true,
      society: { ...NOT_DEMO_SOCIETY, isActive: true },
    },
    select: {
      id: true,
      societyId: true,
      qontoAccountId: true,
      connection: {
        select: {
          provider: true,
          qontoSlugEncrypted: true,
          qontoSecretKeyEncrypted: true,
          status: true,
        },
      },
    },
  });

  for (const account of qontoAccounts) {
    if (!account.qontoAccountId) continue;
    if (!account.connection || account.connection.status !== "active") continue;
    if (!account.connection.qontoSlugEncrypted || !account.connection.qontoSecretKeyEncrypted) continue;

    try {
      const slug = decrypt(account.connection.qontoSlugEncrypted);
      const secretKey = decrypt(account.connection.qontoSecretKeyEncrypted);

      const imported = await syncQontoTransactionsInternal(
        account.societyId,
        account.id,
        account.qontoAccountId,
        slug,
        secretKey
      );
      totalImported += imported;
      accountsSynced++;
    } catch (error) {
      const msg = "Qonto " + account.id + ": " + (error instanceof Error ? error.message : "Erreur inconnue");
      errors.push(msg);
      console.error("[cron/sync-bank]", msg);
    }
  }

  // A248 : toutes les opérations en échec → HTTP 500 ; une partie → HTTP 207
  // (`outcome: "partial"`), lu par daily-maintenance (`readCronOutcome`).
  return cronJsonResponse(
    {
      accountsSynced,
      transactionsImported: totalImported,
      connectionsExpiredByState,
      errors: errors.length > 0 ? errors : undefined,
    },
    { succeeded: accountsSynced, failed: errors.length }
  );
}
