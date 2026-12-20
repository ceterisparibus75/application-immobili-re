/**
 * Tâche planifiée — applique les changements d'IBAN dont le délai de 48 h est écoulé
 * (revue de sécurité du 20/12/2026, src/lib/bank-change.ts). Toutes les heures.
 * Authentification : Bearer {CRON_SECRET}
 */
import { applyStripe } from "@/lib/stripe-delay";
import { processSupplierRequests } from "@/lib/supplier-bank-change";
import { prisma } from "@/lib/prisma";
import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { applyDueBankChanges } from "@/lib/bank-change";
import { reportError } from "@/lib/non-blocking-log";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!env.CRON_SECRET) {
    return NextResponse.json(
      { error: { code: "CRON_NOT_CONFIGURED", message: "CRON_SECRET non configuré" } },
      { status: 500 }
    );
  }
  if (!verifyCronSecret(req.headers.get("authorization"))) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non autorisé" } }, { status: 401 });
  }
  try {
    const now = new Date();
    const bank = await applyDueBankChanges(now);
    const supplier = await processSupplierRequests(now);
    const applied = bank.applied + supplier.applied;
    const failed = bank.failed + supplier.failed + await applyStripe(now);
    const realerted = bank.realerted + supplier.realerted;
    const status = { checkedAt: new Date(), healthy: failed === 0 };
    await prisma.bankJobStatus.upsert({ where: { id: "hourly" }, update: status, create: { id: "hourly", ...status } });
    return cronJsonResponse({ applied, failed, realerted }, { succeeded: applied + realerted, failed });
  } catch (error) {
    await prisma.bankJobStatus.updateMany({ where: { id: "hourly" }, data: { healthy: false } }).catch(() => undefined);
    reportError("cron/apply-pending-bank-changes", error);
    return NextResponse.json(
      { success: false, outcome: "failure", error: { code: "INTERNAL_ERROR", message: "Erreur lors de l'application des changements d'IBAN" } },
      { status: 500 }
    );
  }
}
