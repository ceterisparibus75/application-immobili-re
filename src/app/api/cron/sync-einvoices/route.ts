import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { isEInvoicingConfigured } from "@/lib/pa-client";
import { SYNC_TIME_BUDGET_MS, syncReceivedInvoicesForSociety } from "@/lib/einvoicing-sync";
import { reportCollectedInvoices } from "@/lib/einvoicing-payment-report";

/**
 * Route CRON : synchronise les factures électroniques reçues depuis la PA partenaire
 * pour toutes les sociétés inscrites à l'Annuaire PPF, puis envoie le statut
 * « Encaissée » (fr:212) des factures émises transmises et entièrement payées.
 *
 * Planifié via Vercel Cron (vercel.json) :
 * { "path": "/api/cron/sync-einvoices", "schedule": "0 * * * *" }
 * (Toutes les heures)
 *
 * Protégée par Authorization: Bearer CRON_SECRET
 *
 * Durée (revue adverse du 16/12/2026) : `maxDuration` explicite ; une seule
 * échéance (SYNC_TIME_BUDGET_MS depuis le début) est partagée par toutes les
 * sociétés. Chaque société arrête sa lecture avant l'échéance (curseur
 * mémorisé) ; celles qui n'ont pas pu commencer sont reportées au passage
 * suivant (une heure plus tard), sans compter comme une erreur. Le point de
 * départ tourne d'une société à chaque heure (pas de privation durable).
 */
export const maxDuration = 300;

export async function GET(request: Request) {
  // Comparaison en temps constant (verifyCronSecret), comme les autres crons.
  if (!verifyCronSecret(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  if (!isEInvoicingConfigured()) {
    return NextResponse.json(
      { message: "Facturation électronique non configurée — cron ignoré" },
      { status: 200 }
    );
  }

  // Toutes les sociétés inscrites à l'annuaire PPF avec un SIRET
  const societies = await prisma.society.findMany({
    where: {
      ppfRegisteredAt: { not: null },
      siret: { not: null },
      isActive: true,
      isDemo: false,
    },
    select: { id: true, name: true, siret: true },
    orderBy: { id: "asc" },
  });

  const summary: Array<{
    societyId: string;
    name: string;
    created: number;
    updated: number;
    error?: string;
    deferred?: true;
  }> = [];

  const startedAt = Date.now();
  const deadline = startedAt + SYNC_TIME_BUDGET_MS;
  // Point de départ décalé d'une société à chaque heure : une société au très
  // grand volume ne prive pas toujours les mêmes sociétés de leur passage.
  const offset = societies.length > 0 ? Math.floor(startedAt / 3_600_000) % societies.length : 0;
  const ordered = [...societies.slice(offset), ...societies.slice(0, offset)];
  let deferred = 0;
  for (const society of ordered) {
    if (Date.now() >= deadline) {
      deferred++;
      summary.push({ societyId: society.id, name: society.name, created: 0, updated: 0, deferred: true });
      continue;
    }
    try {
      const result = await syncReceivedInvoicesForSociety(society.id, society.siret!, "system", { deadline });
      summary.push({
        societyId: society.id,
        name: society.name,
        created: result.data?.created ?? 0,
        updated: result.data?.updated ?? 0,
        ...(result.success ? {} : { error: result.error }),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[sync-einvoices] Société ${society.name}:`, err);
      summary.push({ societyId: society.id, name: society.name, created: 0, updated: 0, error: message });
    }
  }

  // E-reporting des paiements : statut « Encaissée » des factures émises soldées.
  let payments = { reported: 0, refused: 0, failed: 0 };
  let paymentsCrashed = false;
  try {
    payments = await reportCollectedInvoices();
  } catch (err) {
    paymentsCrashed = true;
    console.error("[sync-einvoices] Statuts « Encaissée » :", err);
  }

  const totalCreated = summary.reduce((s, r) => s + r.created, 0);
  const totalUpdated = summary.reduce((s, r) => s + r.updated, 0);
  const errors = summary.filter((r) => r.error);

  if (errors.length > 0) {
    console.error("[sync-einvoices]", {
      societies: societies.length,
      created: totalCreated,
      updated: totalUpdated,
      errors: errors.length,
    });
  }

  // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
  // Une société en erreur ou un statut « Encaissée » en échec = une opération en échec.
  return cronJsonResponse(
    { societies: societies.length, created: totalCreated, updated: totalUpdated, errors: errors.length, deferred, payments, summary },
    {
      succeeded: summary.length - deferred - errors.length + payments.reported,
      failed: errors.length + payments.failed + (paymentsCrashed ? 1 : 0),
    }
  );
}
