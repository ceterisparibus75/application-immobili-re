// Garde-fou (audit A264) : chaque tâche planifiée à effet réel (loyers,
// relances, courriels, banque, rapports, facturation électronique) écarte la
// société de démonstration dans sa lecture principale.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..", "..", "..");

const FILES_WITH_REAL_EFFECTS = [
  "src/lib/treasury/monitor.ts",
  "src/app/api/cron/generate-drafts/route.ts",
  "src/app/api/cron/invoice-reminder/route.ts",
  "src/app/api/cron/insurance-reminder/route.ts",
  "src/app/api/cron/lease-alerts/route.ts",
  "src/app/api/cron/run-workflows/route.ts",
  "src/app/api/cron/send-reports/route.ts",
  "src/app/api/cron/sync-bank/route.ts",
  "src/app/api/cron/sync-einvoices/route.ts",
  "src/app/api/cron/document-alerts/route.ts",
  "src/app/api/cron/bank-consent-expiration/route.ts",
  "src/app/api/cron/supplier-inbound-retry/route.ts",
  "src/app/api/cron/sync-subscriptions/route.ts", // rattrapage des abonnements Stripe (aucune démo n'a d'abonnement)
  "src/lib/supplier-inbound-import.ts", // tâche supplier-inbound-retry (lecture des pièces dues)
  "src/lib/webhooks/delivery.ts", // tâche webhook-deliveries (livraisons dues)
  "src/lib/daily-digest.ts", // tâche daily-digest
  "src/lib/weekly-digest.ts", // tâche weekly-digest
  "src/lib/rent-revision-detection.ts", // tâche rent-revisions
];

describe("tâches planifiées — société de démonstration exclue", () => {
  it.each(FILES_WITH_REAL_EFFECTS)("%s filtre la société de démonstration", (file) => {
    const source = readFileSync(join(ROOT, file), "utf8");
    expect(/NOT_DEMO_SOCIETY|isDemo: false/.test(source)).toBe(true);
  });

  it("la génération des appels de loyer écarte la démo dans sa lecture des baux", () => {
    const source = readFileSync(join(ROOT, "src/app/api/cron/generate-drafts/route.ts"), "utf8");
    expect(source).toContain('where: { status: "EN_COURS", isThirdPartyManaged: false, society: NOT_DEMO_SOCIETY }');
  });
});
