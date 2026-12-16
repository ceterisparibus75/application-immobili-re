import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { decrypt } = vi.hoisted(() => ({ decrypt: vi.fn((v: string) => `decrypted:${v}`) }));
const { syncAccountTransactionsInternal, syncQontoTransactionsInternal } = vi.hoisted(() => ({
  syncAccountTransactionsInternal: vi.fn(),
  syncQontoTransactionsInternal: vi.fn(),
}));
const { getPowensConnectionsStatus, getPowensUserAccounts } = vi.hoisted(() => ({
  getPowensConnectionsStatus: vi.fn(),
  getPowensUserAccounts: vi.fn(),
}));

vi.mock("@/lib/encryption", () => ({ decrypt }));
vi.mock("@/lib/bank-sync", () => ({
  BankSyncTruncatedError: class BankSyncTruncatedError extends Error {
    constructor(public readonly imported: number) {
      super("Synchronisation incomplète");
    }
  },
  syncAccountTransactionsInternal,
  syncQontoTransactionsInternal,
}));
vi.mock("@/lib/powens", () => ({ getPowensConnectionsStatus, getPowensUserAccounts }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

const POWENS_ACCOUNT = {
  id: "acc-powens-1",
  societyId: "soc-1",
  powensAccountId: "12345",
  isActive: true,
  connectionId: "conn-1",
  connection: {
    id: "conn-1",
    powensUserId: "999",
    powensAccessToken: "enc-token",
    powensConnectionId: "777",
    status: "active",
  },
};

const QONTO_ACCOUNT = {
  id: "acc-qonto-1",
  societyId: "soc-1",
  qontoAccountId: "qonto-acc-xyz",
  isActive: true,
  connection: {
    provider: "QONTO",
    qontoSlugEncrypted: "enc-slug",
    qontoSecretKeyEncrypted: "enc-key",
    status: "active",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.bankAccount.findMany.mockResolvedValue([]);
  syncAccountTransactionsInternal.mockResolvedValue(0);
  syncQontoTransactionsInternal.mockResolvedValue(0);
  // Par défaut : état Powens OK (pas de renouvellement requis)
  getPowensConnectionsStatus.mockResolvedValue([{ id: 777, state: null }]);
  getPowensUserAccounts.mockResolvedValue([]);
});

describe("GET /api/cron/sync-bank", () => {
  it("retourne 401 si CRON_SECRET non configuré ou header manquant", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/sync-bank") as never);
    expect(response.status).toBe(401);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization incorrect", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/sync-bank", {
        headers: { Authorization: "Bearer wrong" },
      }) as never
    );
    expect(response.status).toBe(401);
  });

  it("retourne 200 sans comptes à synchroniser", async () => {
    // findMany called twice (Powens + Qonto), both return []
    prismaMock.bankAccount.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const response = await GET(
      new Request("http://localhost/api/cron/sync-bank", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      outcome: "success",
      accountsSynced: 0,
      transactionsImported: 0,
      connectionsExpiredByState: 0,
    });
  });

  it("synchronise un compte Powens et compte les transactions importées", async () => {
    prismaMock.bankAccount.findMany
      .mockResolvedValueOnce([POWENS_ACCOUNT] as never)
      .mockResolvedValueOnce([]);
    syncAccountTransactionsInternal.mockResolvedValue(12);

    const response = await GET(
      new Request("http://localhost/api/cron/sync-bank", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body).toEqual({
      success: true,
      outcome: "success",
      accountsSynced: 1,
      transactionsImported: 12,
      connectionsExpiredByState: 0,
    });
    expect(decrypt).toHaveBeenCalledWith("enc-token");
    expect(syncAccountTransactionsInternal).toHaveBeenCalledWith(
      "soc-1", "acc-powens-1", 12345, 999, "decrypted:enc-token"
    );
  });

  it("synchronise un compte Qonto", async () => {
    prismaMock.bankAccount.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([QONTO_ACCOUNT] as never);
    syncQontoTransactionsInternal.mockResolvedValue(7);

    const response = await GET(
      new Request("http://localhost/api/cron/sync-bank", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.accountsSynced).toBe(1);
    expect(body.transactionsImported).toBe(7);
    expect(syncQontoTransactionsInternal).toHaveBeenCalledWith(
      "soc-1", "acc-qonto-1", "qonto-acc-xyz",
      "decrypted:enc-slug", "decrypted:enc-key"
    );
  });

  it("enregistre une erreur Powens sans interrompre la suite", async () => {
    prismaMock.bankAccount.findMany
      .mockResolvedValueOnce([POWENS_ACCOUNT] as never)
      .mockResolvedValueOnce([]);
    syncAccountTransactionsInternal.mockRejectedValue(new Error("Powens timeout"));

    const response = await GET(
      new Request("http://localhost/api/cron/sync-bank", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    // Seule opération du passage, en échec : échec total (A248).
    expect(response.status).toBe(500);
    expect(body.outcome).toBe("failure");
    expect(body.accountsSynced).toBe(0);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toContain("Powens");
  });

  it("saute un compte Powens dont la connexion est inactive", async () => {
    const inactive = { ...POWENS_ACCOUNT, connection: { ...POWENS_ACCOUNT.connection, status: "error" } };
    prismaMock.bankAccount.findMany
      .mockResolvedValueOnce([inactive] as never)
      .mockResolvedValueOnce([]);

    await GET(
      new Request("http://localhost/api/cron/sync-bank", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(syncAccountTransactionsInternal).not.toHaveBeenCalled();
  });

  describe("plusieurs connexions Powens sans identifiant enregistré (A246)", () => {
    // Utilisateur Powens avec deux connexions : 1 saine, 2 en SCA requise.
    // Notre compte 12345 est porté par la connexion 2.
    const account = {
      ...POWENS_ACCOUNT,
      connection: { ...POWENS_ACCOUNT.connection, powensConnectionId: null },
    };

    for (const order of [
      [{ id: 1, state: null }, { id: 2, state: "SCARequired" }],
      [{ id: 2, state: "SCARequired" }, { id: 1, state: null }],
    ]) {
      it(`écarte le compte de la connexion dégradée et marque la connexion expirée (ordre ${order.map((s) => s.id).join(", ")})`, async () => {
        prismaMock.bankAccount.findMany
          .mockResolvedValueOnce([account] as never)
          .mockResolvedValueOnce([]);
        getPowensConnectionsStatus.mockResolvedValue(order);
        getPowensUserAccounts.mockResolvedValue([
          { id: 12345, id_user: 999, id_connection: 2 },
          { id: 54321, id_user: 999, id_connection: 1 },
        ]);

        const response = await GET(
          new Request("http://localhost/api/cron/sync-bank", {
            headers: { Authorization: "Bearer cron-secret" },
          }) as never
        );
        const body = await response.json();

        expect(syncAccountTransactionsInternal).not.toHaveBeenCalled();
        expect(body.connectionsExpiredByState).toBe(1);
        expect(prismaMock.bankConnection.update).toHaveBeenCalledWith({
          where: { id: "conn-1" },
          data: { status: "expired" },
        });
      });
    }

    it("synchronise le compte d'une connexion saine même si une autre est dégradée et listée en premier", async () => {
      prismaMock.bankAccount.findMany
        .mockResolvedValueOnce([account] as never)
        .mockResolvedValueOnce([]);
      getPowensConnectionsStatus.mockResolvedValue([{ id: 2, state: "SCARequired" }, { id: 1, state: null }]);
      getPowensUserAccounts.mockResolvedValue([{ id: 12345, id_user: 999, id_connection: 1 }]);
      syncAccountTransactionsInternal.mockResolvedValue(3);

      const response = await GET(
        new Request("http://localhost/api/cron/sync-bank", {
          headers: { Authorization: "Bearer cron-secret" },
        }) as never
      );
      const body = await response.json();

      expect(syncAccountTransactionsInternal).toHaveBeenCalledTimes(1);
      expect(body.connectionsExpiredByState).toBe(0);
      // Rattachement enregistré : tous les comptes sont sur la connexion 1.
      expect(prismaMock.bankConnection.update).toHaveBeenCalledWith({
        where: { id: "conn-1" },
        data: { powensConnectionId: "1" },
      });
    });
  });

  describe("issue du passage (A248)", () => {
    const req = () =>
      new Request("http://localhost/api/cron/sync-bank", { headers: { Authorization: "Bearer cron-secret" } }) as never;

    it("toutes les synchronisations en échec → HTTP 500, success false, outcome failure", async () => {
      prismaMock.bankAccount.findMany
        .mockResolvedValueOnce([POWENS_ACCOUNT] as never)
        .mockResolvedValueOnce([QONTO_ACCOUNT] as never);
      syncAccountTransactionsInternal.mockRejectedValue(new Error("Powens timeout"));
      syncQontoTransactionsInternal.mockRejectedValue(new Error("Qonto timeout"));

      const response = await GET(req());
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(body.success).toBe(false);
      expect(body.outcome).toBe("failure");
    });

    it("une synchronisation sur deux en échec → HTTP 207, outcome partial", async () => {
      prismaMock.bankAccount.findMany
        .mockResolvedValueOnce([POWENS_ACCOUNT] as never)
        .mockResolvedValueOnce([QONTO_ACCOUNT] as never);
      syncAccountTransactionsInternal.mockRejectedValue(new Error("Powens timeout"));
      syncQontoTransactionsInternal.mockResolvedValue(4);

      const response = await GET(req());
      const body = await response.json();
      expect(response.status).toBe(207);
      expect(body.success).toBe(false);
      expect(body.outcome).toBe("partial");
      expect(body.transactionsImported).toBe(4);
    });
  });
});
