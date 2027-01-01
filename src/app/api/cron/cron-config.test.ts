import { describe, expect, it } from "vitest";
import config from "../../../../vercel.json";

const expectedBusinessCrons = new Map([
  ["/api/cron/postal-proofs", "*/10 * * * *"],
  ["/api/cron/treasury-watch", "45 7,14,18 * * *"],
  ["/api/cron/syndic-collect", "*/5 * * * *"],
  ["/api/cron/document-monitor", "*/5 * * * *"],
  ["/api/cron/cloud-drive", "*/15 * * * *"],
  ["/api/cron/security-monitor", "*/5 * * * *"],
  ["/api/cron/ai-retry", "0 * * * *"],
  ["/api/cron/bank-watch", "40 * * * *"],
  ["/api/cron/apply-pending-bank-changes", "20 * * * *"],
  ["/api/cron/bank-consent-expiration", "0 8 * * *"],
  ["/api/cron/daily-digest", "30 7 * * *"],
  ["/api/cron/data-retention-cleanup", "0 3 * * 0"],
  ["/api/cron/document-alerts", "0 8 * * 1"],
  ["/api/cron/extract-document-text", "30 2 * * *"],
  ["/api/cron/generate-drafts", "0 7 * * *"],
  ["/api/cron/insurance-reminder", "0 9 * * 1"],
  ["/api/cron/invoice-reminder", "0 8 * * 1"],
  ["/api/cron/lease-alerts", "30 9 * * *"],
  ["/api/cron/rent-revisions", "15 7 * * *"],
  ["/api/cron/run-workflows", "* * * * *"],
  ["/api/cron/send-reports", "0 8 * * *"],
  ["/api/cron/sync-bank", "0 6 * * *"],
  ["/api/cron/sync-einvoices", "0 * * * *"],
  ["/api/cron/sync-indices", "45 6 * * *"],
  ["/api/cron/sync-subscriptions", "30 6 * * *"],
  ["/api/cron/supplier-inbound-retry", "*/15 * * * *"],
  ["/api/cron/webhook-deliveries", "*/5 * * * *"],
  ["/api/cron/transfers-purge", "17 * * * *"],
  ["/api/cron/weekly-digest", "30 7 * * 1"],
]);

describe("vercel cron configuration", () => {
  it("ne planifie plus la relance mail-followup", () => {
    expect(config.crons.some((cron) => cron.path === "/api/cron/mail-followup")).toBe(false);
  });

  it("déclare tous les jobs cron métier avec leur cadence dédiée", () => {
    const configuredCrons = new Map(config.crons.map((cron) => [cron.path, cron.schedule]));

    expect(configuredCrons).toEqual(expectedBusinessCrons);
  });

  it("reste dans la limite Pro de 40 cron jobs", () => {
    expect(config.crons).toHaveLength(expectedBusinessCrons.size);
    expect(config.crons.length).toBeLessThanOrEqual(40);
  });
});
