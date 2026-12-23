/// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { MODULES } from "@/lib/permissions";
import { getAccountAnomalies } from "@/actions/account-review";
import { getAccountingDocumentOptions } from "@/actions/accounting-accounts";
import { backfillMissingAvoirJournalEntries } from "@/actions/accounting-backfill";
import { resumeFiscalYearClose } from "@/actions/accounting-fiscal-years";
import { bankRequests, approveBankRequest } from "@/actions/bank-approval";
import { diagnosePowensRenewal, syncOpenBankingAccounts, syncAllAccounts, syncAccountTransactions, syncQontoAccountTransactions } from "@/actions/bank-connection";
import { reconcileWithBalanceAdjustment } from "@/actions/bank-reconciliation-mutations";
import { getUnreconciledBalanceAdjustments, getAllocationContextForTransaction } from "@/actions/bank-reconciliation-queries";
import { detectOverAllocatedTransactions, repairOverAllocation } from "@/actions/bank-repair";
import { archiveBankAccount, deleteBankAccount, setBankAccountActive } from "@/actions/bank";
import { getRecentTransactions } from "@/actions/cashflow-queries";
import { searchChargeEvidence, explainChargeBank } from "@/actions/charge-bank-ai";
import { updateDataroomDocumentSettings } from "@/actions/dataroom";
import { excludeInvoiceGenerationPeriod, cancelInvoiceGenerationExclusion, refreshDraftInvoice } from "@/actions/invoice-generation";
import { settleAvoir, linkInvoiceToBuilding, updateInvoiceNote } from "@/actions/invoice-lifecycle";
import { getAvailableLotsForLease } from "@/actions/lease-amendment";
import { getLegalEventsBySociety } from "@/actions/legal-event";
import { listOpenFiscalYears } from "@/actions/orphan-journal-entries";
import { sendPortalMagicLink } from "@/actions/portal-magic-link";
import { cancelPendingProprietaireBankChange } from "@/actions/proprietaire";
import { getLeasesIndexationStatus } from "@/actions/rent-revision-list";
import { verifySenderDomain, refreshSenderStatus } from "@/actions/society-sender";
import { cancelPendingSocietyBankChange } from "@/actions/society";
import { syncCheckoutSession } from "@/actions/subscription";
import { revokeSender } from "@/actions/supplier-inbox";
import { confirmSupplierInvoiceIban } from "@/actions/supplier-invoice-iban";
import { cancelSupplierRequest } from "@/actions/supplier-invoice";
import { updateTenantMandataire, removeTenantMandataire } from "@/actions/tenant-mandataire";
import { getStripeConnectOverview } from "@/actions/tenant-payment";
import { markStatementLitige } from "@/actions/third-party-statement-mutations";
import { getStatements } from "@/actions/third-party-statement-queries";
import { getTwoFactorStatus } from "@/actions/two-factor";
import { verifyUnifiedSender, refreshUnifiedSenderStatus } from "@/actions/user-sender";

const holder = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return holder.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "demo" }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));
vi.mock("@/lib/email", () => ({ sendPortalActivationEmail: vi.fn() }));
vi.mock("@/lib/bank-change", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/bank-change")>(),
  verifyUserPassword: async () => null,
}));

let pg: PgliteDatabase;
const s = "demo";
const id = "clh3x2z4k0001qh8g7z1y2v3t";
beforeAll(async () => {
  vi.stubEnv("MYGESTIA_BANK_DUAL_APPROVAL", "disabled");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Service externe hors test")));
  pg = await createPgliteDatabase();
  holder.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  await db.user.create({ data: { id: "agent", email: "agent@example.test", passwordHash: "fixture" } });
  await db.proprietaire.create({ data: { id: "owner", userId: "agent", label: "Propriétaire" } });
  await db.society.create({ data: {
    id: s, name: "Dossier neuf", addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001",
    legalForm: "SAS", taxRegime: "IS", vatRegime: "TVA",
  } });
  await db.userSociety.create({ data: {
    userId: "agent", societyId: s, role: "ADMIN_SOCIETE",
    modulePermissions: Object.fromEntries(MODULES.map(m => [m, ["read", "write", "delete"]])),
  } });
}, 240_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await pg?.close();
});

const ok = (data: unknown) => ({ success: true, data });
const error = (text: string) => ({ success: false, error: expect.stringContaining(text) });
const noChange = error("Aucun changement");
const cases: [string, () => Promise<unknown>, unknown][] = [
  ["getAccountAnomalies", () => getAccountAnomalies(s, id, id), ok({ anomalies: [] })],
  ["getAccountingDocumentOptions", () => getAccountingDocumentOptions(s), ok([])],
  ["backfillMissingAvoirJournalEntries", () => backfillMissingAvoirJournalEntries(s), ok({ processed: 0, succeeded: 0, failed: 0 })],
  ["resumeFiscalYearClose", () => resumeFiscalYearClose(s, id), error("Exercice introuvable")],
  ["bankRequests", () => bankRequests(s), []],
  ["approveBankRequest", () => approveBankRequest(s, id, false, "fictif"), "Double approbation non activée."],
  ["diagnosePowensRenewal", () => diagnosePowensRenewal(s, id), error("Connexion introuvable")],
  ["syncOpenBankingAccounts", () => syncOpenBankingAccounts(s, id), error("Connexion introuvable")],
  ["syncAllAccounts", () => syncAllAccounts(s), ok({ totalImported: 0, accountsSynced: 0, accountsFailed: 0 })],
  ["syncAccountTransactions", () => syncAccountTransactions(s, id), error("Compte introuvable")],
  ["syncQontoAccountTransactions", () => syncQontoAccountTransactions(s, id), error("Compte introuvable")],
  ["reconcileWithBalanceAdjustment", () => reconcileWithBalanceAdjustment(s, id, id), error("Transaction introuvable")],
  ["getUnreconciledBalanceAdjustments", () => getUnreconciledBalanceAdjustments(s), []],
  ["getAllocationContextForTransaction", () => getAllocationContextForTransaction(s, id), null],
  ["detectOverAllocatedTransactions", () => detectOverAllocatedTransactions(s), ok([])],
  ["repairOverAllocation", () => repairOverAllocation(s, id), error("Transaction introuvable")],
  ["archiveBankAccount", () => archiveBankAccount(s, id), error("Compte introuvable")],
  ["deleteBankAccount", () => deleteBankAccount(s, id), error("Compte introuvable")],
  ["setBankAccountActive", () => setBankAccountActive(s, id, true), error("Compte introuvable")],
  ["getRecentTransactions", () => getRecentTransactions(s), ok([])],
  ["searchChargeEvidence", () => searchChargeEvidence(s, "électricité"), []],
  ["explainChargeBank", () => explainChargeBank(s, id), { error: expect.stringContaining("IA indisponible") }],
  ["updateDataroomDocumentSettings", () => updateDataroomDocumentSettings(s, id, id, { allowDownload: true }), error("Dataroom introuvable")],
  ["excludeInvoiceGenerationPeriod", () => excludeInvoiceGenerationPeriod(s, { leaseId: id, periodMonth: "2025-02" }), error("Bail actif introuvable")],
  ["cancelInvoiceGenerationExclusion", () => cancelInvoiceGenerationExclusion(s, { exclusionId: id }), error("Exclusion introuvable")],
  ["refreshDraftInvoice", () => refreshDraftInvoice(s, id), error("Facture introuvable")],
  ["settleAvoir", () => settleAvoir(s, id), error("Avoir introuvable")],
  ["linkInvoiceToBuilding", () => linkInvoiceToBuilding(s, id, null), error("Facture introuvable")],
  ["updateInvoiceNote", () => updateInvoiceNote(s, id, "Note"), error("brouillon")],
  ["getAvailableLotsForLease", () => getAvailableLotsForLease(s, id), []],
  ["getLegalEventsBySociety", () => getLegalEventsBySociety(s), []],
  ["listOpenFiscalYears", () => listOpenFiscalYears(s), ok([])],
  ["sendPortalMagicLink", () => sendPortalMagicLink(s, { tenantId: id, target: "primary" }), error("Locataire introuvable")],
  ["cancelPendingProprietaireBankChange", () => cancelPendingProprietaireBankChange("owner"), noChange],
  ["getLeasesIndexationStatus", () => getLeasesIndexationStatus(s), ok({})],
  ["verifySenderDomain", () => verifySenderDomain(s), error("Aucun domaine")],
  ["refreshSenderStatus", () => refreshSenderStatus(s), ok({ domainId: null })],
  ["cancelPendingSocietyBankChange", () => cancelPendingSocietyBankChange(s), noChange],
  ["syncCheckoutSession", () => syncCheckoutSession(s, ""), error("Session de paiement invalide")],
  ["confirmSupplierInvoiceIban", () => confirmSupplierInvoiceIban(s, id), error("IBAN absent")],
  ["cancelSupplierRequest", () => cancelSupplierRequest(s, id, ""), error("Demande invalide")],
  ["updateTenantMandataire", () => updateTenantMandataire(s, id, { email: "tiers@example.test" }), error("Mandataire introuvable")],
  ["removeTenantMandataire", () => removeTenantMandataire(s, id), error("Mandataire introuvable")],
  ["getStripeConnectOverview", () => getStripeConnectOverview(s), ok({ status: "not_configured" })],
  ["markStatementLitige", () => markStatementLitige(s, id), error("Relevé introuvable")],
  ["getStatements", () => getStatements(s), ok({ statements: [] })],
  ["getTwoFactorStatus", () => getTwoFactorStatus(), ok({ enabled: false })],
  ["verifyUnifiedSender", () => verifyUnifiedSender(), error("Aucun domaine")],
  ["refreshUnifiedSenderStatus", () => refreshUnifiedSenderStatus(), ok({ domainId: null })],
];
it.each(cases)("%s avec un dossier neuf", async (_, invoke, expected) => {
  const result = await invoke();
  if (expected === null || typeof expected === "string" || Array.isArray(expected)) expect(result).toEqual(expected);
  else expect(result).toMatchObject(expected as object);
  expect(fetch).not.toHaveBeenCalled();
});
it("revokeSender est idempotent sans configuration de boîte", async () => {
  await revokeSender(s, "test@example.test");
  await revokeSender(s, "test@example.test");
  expect(await pg.prisma.supplierInboxConfig.count()).toBe(0);
});
