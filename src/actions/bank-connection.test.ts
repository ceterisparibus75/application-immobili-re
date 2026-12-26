import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const {
  revalidatePath,
  createAuditLog,
  encrypt,
  initPowensUser,
  getPowensWebviewCode,
  buildPowensWebviewUrl,
  getPowensConnectors,
  getQontoOrganization,
  getQontoTransactions,
} = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  createAuditLog: vi.fn().mockResolvedValue(undefined),
  encrypt: vi.fn((value: string) => `enc:${value}`),
  initPowensUser: vi.fn(),
  getPowensWebviewCode: vi.fn(),
  buildPowensWebviewUrl: vi.fn(),
  getPowensConnectors: vi.fn(),
  getQontoOrganization: vi.fn(),
  getQontoTransactions: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));
vi.mock("@/lib/encryption", () => ({
  encrypt,
  decrypt: vi.fn((value: string) => value.replace(/^enc:/, "")),
}));
vi.mock("@/lib/powens", () => ({
  initPowensUser,
  getPowensWebviewCode,
  buildPowensWebviewUrl,
  getPowensUserAccounts: vi.fn(),
  getPowensTransactions: vi.fn(),
  getPowensConnectors,
}));
vi.mock("@/lib/qonto", () => ({
  getQontoOrganization,
  getQontoTransactions,
}));
vi.mock("@/lib/transaction-auto-tag", () => ({
  applyAutoTag: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

import {
  connectQonto,
  deleteBankConnection,
  getGocardlessInstitutions,
  initiateOpenBanking,
  renewOpenBankingConsent,
} from "./bank-connection";
import { syncQontoTransactionsInternal } from "@/lib/bank-sync";

describe("bank connection actions", () => {
  const previousAuthUrl = process.env.AUTH_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AUTH_URL = "https://app.test";
  });

  afterAll(() => {
    process.env.AUTH_URL = previousAuthUrl;
  });

  it("retourne une erreur si non authentifié pour la liste des institutions", async () => {
    mockUnauthenticated();

    const result = await getGocardlessInstitutions("society-1");

    expect(result.success).toBe(false);
    expect(result.error).toContain("authentifié");
  });

  it("retourne la liste des connecteurs Powens", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    getPowensConnectors.mockResolvedValue([{ id: 1, name: "Qonto" }]);

    const result = await getGocardlessInstitutions("society-1");

    expect(result).toEqual({ success: true, data: [{ id: 1, name: "Qonto" }] });
  });

  it("retourne le lien de renouvellement Powens sans le journaliser", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankConnection.findFirst.mockResolvedValue({
      id: "connection-1", powensAccessToken: "enc:test", powensUserId: "42", powensConnectionId: null,
    } as never);
    const code = "code-test-renouvellement";
    const authLink = `https://powens.test/webview?code=${code}`;
    getPowensWebviewCode.mockResolvedValueOnce(code);
    buildPowensWebviewUrl.mockReturnValueOnce(authLink);
    const logs = (["info", "log", "warn", "error", "debug"] as const)
      .map(level => vi.spyOn(console, level).mockImplementation(() => {}));
    try {
      const result = await renewOpenBankingConsent("society-1", "connection-1");
      expect(result).toMatchObject({ success: true, data: { authLink } });
      expect(createAuditLog).toHaveBeenCalled();
      const traces = JSON.stringify([...logs.map(log => log.mock.calls), createAuditLog.mock.calls]);
      expect(traces).not.toContain(code);
      expect(traces).not.toContain("powens.test");
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });

  it("initie une connexion open banking et retourne le lien webview", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    initPowensUser.mockResolvedValue({ auth_token: "powens-token", id_user: 42 });
    getPowensWebviewCode.mockResolvedValue("webview-code");
    buildPowensWebviewUrl.mockReturnValue("https://powens.test/webview");
    prismaMock.bankConnection.create.mockResolvedValue({ id: "connection-1" } as never);

    const result = await initiateOpenBanking("society-1", "12", "BNP");

    expect(result).toEqual({
      success: true,
      data: {
        authLink: "https://powens.test/webview",
        connectionId: "connection-1",
      },
    });
    expect(prismaMock.bankConnection.create).toHaveBeenCalledWith({
      data: {
        societyId: "society-1",
        powensUserId: "42",
        connectorId: "12",
        institutionName: "BNP",
        status: "pending",
        powensAccessToken: "enc:powens-token",
      },
    });
    expect(buildPowensWebviewUrl).toHaveBeenCalledWith({
      code: "webview-code",
      state: expect.stringMatching(/^connection-1\.[a-f0-9]{64}$/),
      redirectUri: "https://app.test/api/banque/callback",
      connectorId: 12,
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "BankConnection",
        entityId: "connection-1",
      })
    );
  });

  it("mappe les erreurs 401 Qonto sur un message métier", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    getQontoOrganization.mockRejectedValue(new Error("401 Unauthorized"));

    const result = await connectQonto("society-1", "my-slug", "secret-key");

    expect(result).toEqual({
      success: false,
      error: "Identifiants Qonto invalides. Vérifiez le slug et la clé secrète.",
    });
  });

  it("expire une connexion bancaire et détache ses comptes", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { banque: ["delete"] });
    prismaMock.bankConnection.findFirst.mockResolvedValue({
      id: "connection-1",
      institutionName: "BNP",
    } as never);

    const result = await deleteBankConnection("society-1", "connection-1");

    expect(result).toEqual({ success: true });
    expect(prismaMock.bankConnection.update).toHaveBeenCalledWith({
      where: { id: "connection-1" },
      data: { status: "expired" },
    });
    expect(prismaMock.bankAccount.updateMany).toHaveBeenCalledWith({
      where: { connectionId: "connection-1" },
      data: { connectionId: null, powensAccountId: null },
    });
  });

  it("resynchronise Qonto avec 14 jours de recouvrement", async () => {
    const lastSyncAt = new Date("2026-05-15T14:17:43.710Z");
    prismaMock.bankAccount.findUnique.mockResolvedValue({ lastSyncAt } as never);
    getQontoTransactions.mockResolvedValue([]);

    const imported = await syncQontoTransactionsInternal(
      "society-1",
      "bank-account-1",
      "qonto-account-1",
      "slug",
      "secret"
    );

    expect(imported).toBe(0);
    expect(getQontoTransactions).toHaveBeenCalledWith(
      "slug",
      "secret",
      "qonto-account-1",
      "2026-05-01T14:17:43.710Z"
    );
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith({
      where: { id: "bank-account-1" },
      data: {
        lastSyncAt: expect.any(Date),
        lastSyncAttemptAt: expect.any(Date),
        lastSyncError: null,
      },
    });
  });
});
