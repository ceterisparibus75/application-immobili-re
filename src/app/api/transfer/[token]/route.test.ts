import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { notifyTransferDownload, sendTransferInvitation } from "@/lib/transfer-mail";
import type { Transfer, TransferRecipient } from "@/generated/prisma/client";

const m = vi.hoisted(() => ({
  get: vi.fn(),
  access: vi.fn(),
  sender: vi.fn(),
  update: vi.fn(),
  enabled: vi.fn(),
  society: vi.fn(),
  sources: vi.fn(),
  limit: vi.fn(),
  mail: vi.fn(),
  quota: vi.fn(),
  revision: vi.fn(),
  bucket: vi.fn(),
  sign: vi.fn(),
  log: vi.fn(),
  counter: vi.fn(),
}));
vi.mock("@/lib/env", () => ({
  env: {
    AUTH_URL: "https://gestion.example",
    AUTH_SECRET: "mock-test-secret-only",
    SUPABASE_STORAGE_BUCKET: "ged",
  },
}));
vi.mock("@/lib/permissions", () => ({ requireSocietyAccess: m.access }));
vi.mock("@/lib/prisma", () => {
  const db = {
    transferRecipient: {
      findUnique: m.get,
      updateMany: m.update,
      findUniqueOrThrow: m.counter,
    },
    society: { findFirst: m.society },
    user: { findUnique: m.sender },
    auditLog: { create: m.log },
  };
  return {
    prisma: { ...db, $transaction: (fn: (tx: typeof db) => unknown) => fn(db) },
  };
});
vi.mock("@/lib/transfer", () => ({
  transferEnabled: m.enabled,
  transferLimits: async () => ({ maxBytes: 10e9 }),
  TRANSFER_BUCKET: "private",
  transferRevision: m.revision,
  transferStorage: () => ({ storage: { from: m.bucket } }),
}));
vi.mock("@/lib/transfer-source", () => ({
  validateTransferSources: m.sources,
}));
vi.mock("@/lib/email", () => ({ sendMail: m.mail }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: m.quota }));
vi.mock("@/lib/rate-limit", () => ({
  getDataroomViewerCodeRatelimit: () => ({ limit: m.limit }),
  getDataroomViewerRoomRatelimit: () => ({ limit: m.limit }),
  getDataroomViewerVerifyRatelimit: () => ({ limit: m.limit }),
}));
const token = "a".repeat(64);
const tokenHash = createHash("sha256").update(token).digest("hex");
function sample() {
  const transfer: Transfer = {
    id: "t",
    collection: false,
    presentation: null,
    societyId: "s",
    userId: "u",
    senderEmail: "a@example.com",
    title: "<titre>",
    message: "bonjour",
    status: "READY",
    dataroomId: null,
    buildingId: null,
    unitId: null,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3600000),
    purgedAt: null,
    nextPurgeAt: new Date(),
    sweptAt: null,
  };
  const recipient: TransferRecipient = {
    id: "r",
    transferId: "t",
    email: "b@example.com",
    invitationId: null,
    tokenHash,
    revokedAt: null,
    sentAt: new Date(),
    codeHash: null,
    codeExpiresAt: null,
    attempts: 0,
    lastCodeAt: null,
    downloads: 0,
    lastDownloadAt: null,
  };
  return {
    ...recipient,
    transfer: {
      ...transfer,
      files: [
        {
          id: "f",
          transferId: "t",
          name: "Bail & état.pdf",
          size: BigInt(9000),
          path: "s/t/uuid",
          documentId: null as string | null,
          status: "CLEAN",
          digest: "a".repeat(64),
          storageRevision: "v1",
        },
      ],
    },
  };
}
let r: ReturnType<typeof sample>;
const call = (action: string, data: object = {}, rawToken = token) =>
  POST(
    new Request("https://gestion.example/api/transfer/" + rawToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...data }),
    }),
    { params: Promise.resolve({ token: rawToken }) },
  );
beforeEach(() => {
  vi.resetAllMocks();
  r = sample();
  m.get.mockResolvedValue(r);
  m.access.mockResolvedValue({ role: "GESTIONNAIRE" });
  m.sender.mockResolvedValue({ isActive: true, email: r.transfer.senderEmail, emailVerified: new Date() });
  m.enabled.mockReturnValue(true);
  m.society.mockResolvedValue({ id: "s" });
  m.sources.mockResolvedValue(null);
  m.limit.mockResolvedValue({ success: true });
  m.mail.mockResolvedValue({ success: true });
  m.revision.mockResolvedValue("v1");
  m.bucket.mockReturnValue({ createSignedUrl: m.sign });
  m.sign.mockResolvedValue({
    data: { signedUrl: "https://storage.example/file?sig=test" },
  });
  m.update.mockImplementation(async ({ data }) => {
    Object.assign(r, {
      ...data,
      attempts: data.attempts?.increment ? r.attempts + 1 : (data.attempts ?? r.attempts),
    });
    return { count: 1 };
  });
  m.counter.mockResolvedValue({ downloads: 1 });
});
async function code() {
  const result = await call("code");
  expect(await result.json()).toEqual({ ok: true });
  return />(\d{6})</.exec(m.mail.mock.calls[0][2])![1];
}
async function auth() {
  const otp = await code();
  const res = await call("verify", { code: otp });
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data.files).toEqual([{ id: "f", name: "Bail & état.pdf", size: 9000 }]);
  return data.session as string;
}
describe("Transfert nominatif", () => {
  it("adresse le lien uniquement au destinataire et ne divulgue pas le message avant vérification", async () => {
    await sendTransferInvitation(r.transfer, r, token);
    expect(m.mail.mock.calls[0][0]).toBe(r.email);
    expect(m.mail.mock.calls[0][2]).toContain("https://gestion.example/transfer/" + token);
    expect(m.mail.mock.calls[0][2]).not.toContain(r.transfer.message);
    await expect(sendTransferInvitation(r.transfer, r, "b".repeat(64))).rejects.toThrow();
    m.mail.mockResolvedValue({ success: false });
    await expect(sendTransferInvitation(r.transfer, r, token)).rejects.toThrow();
  });
  it("ne transmet le code qu’à l’adresse enregistrée et le consomme une seule fois", async () => {
    const otp = await code();
    expect(m.get.mock.calls[0][0].where).toEqual({ tokenHash });
    expect(m.mail.mock.calls[0][0]).toBe(r.email);
    expect(r.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect((await call("verify", { code: otp })).status).toBe(200);
    expect(r.codeHash).toBeNull();
    expect((await call("verify", { code: otp })).status).toBe(400);
  });
  it("compte les erreurs et refuse un code expiré ou consommé en parallèle", async () => {
    const otp = await code();
    expect((await call("verify", { code: otp === "123456" ? "234567" : "123456" })).status).toBe(400);
    expect(r.attempts).toBe(1);
    m.update.mockResolvedValueOnce({ count: 0 });
    expect((await call("verify", { code: otp })).status).toBe(400);
    r.codeExpiresAt = new Date(0);
    expect((await call("verify", { code: otp })).status).toBe(400);
  });
  it("limite les envois et invalide le code en cas d’échec", async () => {
    m.limit.mockResolvedValueOnce({ success: false });
    expect((await call("code")).status).toBe(429);
    m.quota.mockResolvedValueOnce("Quota");
    expect((await call("code")).status).toBe(429);
    expect(m.mail).not.toHaveBeenCalled();
    m.mail.mockResolvedValueOnce({ success: false });
    expect((await call("code")).status).toBe(502);
    expect(r.codeHash).toBeNull();
  });
  it.each(["revoked", "expired", "pending", "source", "inactive", "purged", "disabled"])(
    "bloque le transfert avant envoi (%s)",
    async (reason) => {
      if (reason === "revoked") r.revokedAt = new Date();
      if (reason === "expired") r.transfer.expiresAt = new Date(0);
      if (reason === "pending") r.transfer.files[0].status = "PENDING";
      if (reason === "source") m.sources.mockRejectedValue(new Error());
      if (reason === "inactive") m.society.mockResolvedValue(null);
      if (reason === "purged") r.transfer.purgedAt = new Date();
      if (reason === "disabled") m.enabled.mockReturnValue(false);
      expect((await call("code")).status).toBe(403);
      expect(m.mail).not.toHaveBeenCalled();
    },
  );
  it("borne la durée du lien, journalise sans secret et prévient une seule fois", async () => {
    const session = await auth();
    m.sources.mockResolvedValue(new Date(Date.now() + 28000));
    const res = await call("download", { session, fileId: "f" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(new URL((await res.json()).url).searchParams.get("download")).toBe("Bail & état.pdf");
    expect(m.bucket).toHaveBeenCalledWith("private");
    expect(m.sign.mock.calls[0][1]).toBeLessThanOrEqual(28);
    expect(m.log.mock.calls[0][0].data.details).toEqual({
      event: "DOWNLOAD_AUTHORIZED",
      recipientId: "r",
      fileId: "f",
    });
    expect(m.mail.mock.calls[1][0]).toBe(r.transfer.senderEmail);
    expect(m.mail.mock.calls[1][2]).toContain("&lt;titre&gt;");
    m.counter.mockResolvedValue({ downloads: 2 });
    await call("download", { session, fileId: "f" });
    expect(m.mail).toHaveBeenCalledTimes(2);
  });
  it.each(["retiré", "inactif", "adresse modifiée", "adresse non vérifiée", "supprimé"])(
    "ne notifie pas le créateur du transfert si son compte est %s",
    async (reason) => {
      if (reason === "retiré") m.access.mockRejectedValueOnce(new Error("Accès retiré"));
      m.sender.mockResolvedValueOnce(
        reason === "supprimé"
          ? null
          : {
              isActive: reason !== "inactif",
              email: reason === "adresse modifiée" ? "nouveau@example.com" : r.transfer.senderEmail,
              emailVerified: reason === "adresse non vérifiée" ? null : new Date(),
            },
      );
      expect(await notifyTransferDownload(r.transfer, r)).toBe(false);
      expect(m.access).toHaveBeenCalledWith("u", "s", {
        minRole: "GESTIONNAIRE",
        module: "documents",
        permission: "write",
      });
      expect(m.sender.mock.calls[0][0].where).toEqual({ id: "u" });
      expect(m.mail).not.toHaveBeenCalled();
      expect(m.quota).not.toHaveBeenCalled();
    },
  );
  it("vérifie la révision du fichier GED et son propriétaire", async () => {
    const file = r.transfer.files[0];
    file.documentId = "d";
    file.path = "documents/s/bail.pdf";
    const session = await auth();
    m.revision.mockResolvedValueOnce("v2");
    expect((await call("download", { session, fileId: "f" })).status).toBe(403);
    file.path = "documents/other/bail.pdf";
    expect((await call("download", { session, fileId: "f" })).status).toBe(403);
    expect(m.sign).not.toHaveBeenCalled();
    file.path = "documents/s/bail.pdf";
    expect((await call("download", { session, fileId: "f" })).status).toBe(200);
    expect(m.bucket).toHaveBeenCalledWith("ged");
  });
  it("refuse une session réutilisée par un autre destinataire ou une autre pièce", async () => {
    const session = await auth();
    expect((await call("download", { session, fileId: "other" })).status).toBe(403);
    r.id = "other";
    expect((await call("download", { session, fileId: "f" })).status).toBe(401);
    expect(m.sign).not.toHaveBeenCalled();
  });
  it("retient le lien si la révision change pendant la signature", async () => {
    const session = await auth();
    m.revision.mockResolvedValueOnce("v1").mockResolvedValueOnce("v2");
    expect((await call("download", { session, fileId: "f" })).status).toBe(403);
    expect(m.log).not.toHaveBeenCalled();
  });
  it("n’émet pas de lien si le journal échoue", async () => {
    const session = await auth();
    m.log.mockRejectedValueOnce(new Error("base indisponible"));
    const response = await call("download", { session, fileId: "f" });
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("url");
    expect(m.mail).toHaveBeenCalledTimes(1);
  });
  it("refuse l’URL si les droits changent pendant la signature ou l’écriture du journal", async () => {
    const session = await auth();
    m.sources.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error());
    expect((await call("download", { session, fileId: "f" })).status).toBe(403);
    m.update.mockResolvedValueOnce({ count: 0 });
    expect((await call("download", { session, fileId: "f" })).status).toBe(403);
    expect(m.log).not.toHaveBeenCalled();
    expect(m.mail).toHaveBeenCalledTimes(1);
  });
});

it("autorise le code pour une demande vide mais refuse les téléchargements au déposant", async () => {
  r.transfer.collection = true;
  r.transfer.status = "DRAFT";
  r.transfer.files = [];
  const data = await (await call("verify", { code: await code() })).json();
  expect(data).toMatchObject({ ok: true, collection: true, maxBytes: 10e9, files: [] });
  expect((await call("download", { session: data.session, fileId: "f" })).status).toBe(403);
  expect((await call("confirm", { session: "invalide", fileId: "f" })).status).toBe(401);
  expect(m.sign).not.toHaveBeenCalled();
});
it("refuse les dépôts avec une session de lecture même valide", async () => {
  const session = await auth();
  const file = { name: "bail.pdf", size: 5, mime: "application/pdf" };
  expect((await call("reserve", { session, file })).status).toBe(403);
  expect((await call("confirm", { session, fileId: "f" })).status).toBe(403);
});

it("annonce la durée restante du lien si elle est inférieure à trente minutes", async () => {
  r.transfer.expiresAt = new Date(Date.now() + 90000);
  const otp = await code();
  const res = await call("verify", { code: otp });
  const result = await res.json();
  expect(result.validForMs).toBeGreaterThan(0);
  expect(result.validForMs).toBeLessThanOrEqual(90000);
});
