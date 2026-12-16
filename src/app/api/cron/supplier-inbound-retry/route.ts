/**
 * Cron — reprise des pièces jointes reçues par courriel restées en erreur ou
 * interrompues (audit Codex du 16/12/2026, A225). Toutes les 15 minutes ;
 * au plus 20 pièces par passage, 5 essais automatiques par pièce avec un recul
 * de 15 min, 30 min, 1 h puis 2 h (`src/lib/supplier-inbound-import.ts`).
 * Au-delà, la pièce reste « en erreur » avec son motif et se reprend à la main
 * depuis Banque › Factures fournisseurs.
 * Authentification : Bearer {CRON_SECRET}
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import {
  createInboundImportDeps,
  findDueInboundAttachments,
  importInboundAttachment,
  notifyInboundImported,
} from "@/lib/supplier-inbound-import";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!env.CRON_SECRET) {
    return NextResponse.json(
      { error: { code: "CRON_NOT_CONFIGURED", message: "CRON_SECRET non configuré" } },
      { status: 500 },
    );
  }
  if (!verifyCronSecret(req.headers.get("authorization"))) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non autorisé" } }, { status: 401 });
  }

  try {
    const now = new Date();
    const ids = await findDueInboundAttachments(now);
    if (ids.length === 0) {
      return NextResponse.json({ success: true, total: 0, imported: 0, failed: 0 });
    }

    const deps = createInboundImportDeps();
    const importedBySociety = new Map<string, number>();
    let imported = 0;
    let failed = 0;
    for (const id of ids) {
      const result = await importInboundAttachment(id, deps);
      if (result.imported) {
        imported++;
        const row = await prisma.supplierInboundAttachment.findUnique({ where: { id }, select: { societyId: true } });
        if (row) importedBySociety.set(row.societyId, (importedBySociety.get(row.societyId) ?? 0) + 1);
      }
      if (result.status === "ERROR") failed++;
    }

    if (importedBySociety.size > 0) {
      const configs = await prisma.supplierInboxConfig.findMany({
        where: { societyId: { in: [...importedBySociety.keys()] }, society: NOT_DEMO_SOCIETY },
        select: { societyId: true, inboxEmail: true, notifyEmails: true },
      });
      for (const config of configs) {
        await notifyInboundImported({
          notifyEmails: config.notifyEmails ?? [],
          inboxEmail: config.inboxEmail,
          count: importedBySociety.get(config.societyId) ?? 0,
        });
      }
    }

    return NextResponse.json({ success: true, total: ids.length, imported, failed });
  } catch (error) {
    console.error("[cron/supplier-inbound-retry]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
