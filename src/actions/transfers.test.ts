import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import {
  createTransfer,
  confirmTransferUpload,
  getTransfers,
  getTransferSources,
  getTransferUpload,
  revokeTransfer,
  sendTransfer,
} from "./transfers";
import { requireSocietyActionContext } from "@/lib/action-society";
import { sendTransferInvitation } from "@/lib/transfer-mail";
import { digest } from "@/lib/dataroom-signature-policy";
import { uploadGrant, transferRevision } from "@/lib/transfer";
import { createAuditLog } from "@/lib/audit";
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: vi.fn() }));
vi.mock("@/lib/transfer", () => ({
  transferEnabled: () => true,
  transferLimits: async () => ({ maxBytes: 100, maxDays: 7 }),
  uploadGrant: vi.fn(),
  transferRevision: vi.fn(),
  TRANSFER_BUCKET: "private",
}));
vi.mock("@/lib/transfer-mail", () => ({ sendTransferInvitation: vi.fn() }));

const file = { name: "plan.pdf", size: 60, mime: "application/pdf" };
const email = "a@example.fr";
const input = { title: "Plans", message: "", days: 7, files: [file], emails: [email], documentIds: [] };
const doc = {
  id: "d",
  fileName: "GED.pdf",
  storagePath: "documents/s/d.pdf",
  mimeType: "application/pdf",
  fileSize: 40,
  versionNumber: 1,
  societyId: "s",
  versions: [],
  expiresAt: null,
  deletedAt: null,
};
const uploaded = {
  ...file,
  id: "f",
  transferId: "t",
  size: BigInt(60),
  status: "CLEAN",
  digest: "a".repeat(64),
  storageRevision: "rev",
  path: "s/t/0d34cb10-c832-4bf8-a012-17a78008d950",
};
const recipient = { id: "r", transferId: "t", tokenHash: "old", email };
function setup(changes: object = {}) {
  db.transfer.findFirstOrThrow.mockResolvedValue({
    id: "t",
    societyId: "s",
    status: "DRAFT",
    recipients: [recipient],
    files: [uploaded],
    ...changes,
  } as never);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSocietyActionContext).mockResolvedValue({ userId: "u", societyId: "s" });
  db.society.findUniqueOrThrow.mockResolvedValue({ isActive: true, isDemo: false } as never);
  db.user.findUniqueOrThrow.mockResolvedValue({ email: "sender@example.fr" } as never);
  db.document.findMany.mockResolvedValue([doc] as never);
  db.transfer.count.mockResolvedValue(0);
  db.transfer.updateMany.mockResolvedValue({ count: 1 });
  db.transferRecipient.updateMany.mockResolvedValue({ count: 1 });
  setup();
});
it("interdit les sociétés de démonstration et exige le droit d’écriture", async () => {
  db.society.findUniqueOrThrow.mockResolvedValue({ isDemo: true, isActive: true } as never);
  await expect(createTransfer("s", input)).rejects.toThrow();
  expect(requireSocietyActionContext).toHaveBeenCalledWith("s", {
    module: "documents",
    minRole: "GESTIONNAIRE",
    permission: "write",
  });
  expect(db.transfer.create).not.toHaveBeenCalled();
});
it("fige le cumul GED et dépôt dans une création atomique en attente de scan", async () => {
  const { id, uploadIds } = await createTransfer("s", {
    ...input,
    documentIds: ["d"],
    buildingId: "b",
    unitId: "l",
  });
  expect(db.lot.findFirstOrThrow).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: "l", buildingId: "b", building: { societyId: "s" } } }),
  );
  const data = db.transfer.create.mock.calls[0][0].data;
  expect(data).toMatchObject({
    id,
    userId: "u",
    societyId: "s",
    status: "DRAFT",
    files: {
      create: [
        {
          status: "PENDING",
          id: uploadIds[0],
          size: BigInt(60),
          path: expect.stringMatching("^s/" + id + "/"),
        },
        { status: "PENDING", documentId: "d", size: BigInt(40), path: doc.storagePath },
      ],
    },
  });
  expect(sendTransferInvitation).not.toHaveBeenCalled();
});
it.each([
  { days: 14 },
  { emails: [email, email.toUpperCase()] },
  { files: [{ ...file, name: "x.html" }] },
  { files: [{ ...file, name: "../test.pdf" }] },
  { files: [{ ...file, size: 61 }], documentIds: ["d"] },
  { files: [file, { ...file, name: "autre.pdf" }] },
  { dataroomId: "room", invitationIds: ["i"] },
  { dataroomId: "room", emails: [], invitationIds: ["i"], documentIds: ["d"] },
])("rejette une demande invalide avant toute création, cas %#", async (changes) => {
  await expect(createTransfer("s", { ...input, ...changes })).rejects.toThrow();
  expect(db.transfer.create).not.toHaveBeenCalled();
});
it("n’autorise que le chemin préenregistré d’un dépôt en attente", async () => {
  await expect(getTransferUpload("s", "t", "f")).rejects.toThrow();
  for (const changes of [{ path: "elsewhere/t/" + uploaded.path.split("/")[2] }, { documentId: "d" }]) {
    setup({ files: [{ ...uploaded, status: "PENDING", ...changes }] });
    await expect(getTransferUpload("s", "t", "f")).rejects.toThrow();
  }
  setup({ files: [{ ...uploaded, status: "PENDING", storageRevision: null }] });
  await getTransferUpload("s", "t", "f");
  expect(uploadGrant).toHaveBeenCalledTimes(1);
  expect(uploadGrant).toHaveBeenCalledWith(uploaded.path);
});
it("exclut les secrets du suivi et charge la sélection GED par identifiant", async () => {
  db.transfer.findMany.mockResolvedValue([]);
  db.building.findMany.mockResolvedValue([]);
  db.lot.findMany.mockResolvedValue([]);
  await getTransfers("s");
  const select = db.transfer.findMany.mock.calls[0][0]?.select;
  expect(JSON.stringify(select)).not.toMatch(/tokenHash|path|codeHash|digest|senderEmail/);
  expect((await getTransferSources("s", undefined, ["d"])).documents).toEqual([
    { id: "d", name: "GED.pdf", size: 40 },
  ]);
  expect(db.document.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ societyId: "s", id: { in: ["d"] } }) }),
  );
});
it.each([{ status: "PENDING" }, { status: "REJECTED" }, { digest: null }, { storageRevision: null }])(
  "bloque les envois non analysés, cas %#",
  async (changes) => {
    setup({ files: [{ ...uploaded, ...changes }] });
    await expect(sendTransfer("s", "t")).rejects.toThrow();
    expect(sendTransferInvitation).not.toHaveBeenCalled();
  },
);
it("renouvelle le lien personnel, annule le code et ne journalise pas le secret", async () => {
  await sendTransfer("s", "t", "r");
  const [transfer, r, raw] = vi.mocked(sendTransferInvitation).mock.calls[0];
  expect(transfer.status).toEqual("READY");
  expect(raw).toMatch(/^[a-f0-9]{64}$/);
  expect(r.tokenHash).toBe(digest(raw));
  expect(db.transferRecipient.updateMany).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      where: expect.objectContaining({ id: "r", tokenHash: "old", revokedAt: null }),
      data: expect.objectContaining({ tokenHash: r.tokenHash, codeHash: null, sentAt: null }),
    }),
  );
  expect(db.transferRecipient.updateMany).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ data: { sentAt: expect.any(Date) } }),
  );
  expect(JSON.stringify(vi.mocked(createAuditLog).mock.calls)).not.toContain(raw);
});
it("laisse le destinataire en échec relançable et poursuit les autres envois", async () => {
  setup({ recipients: [recipient, { ...recipient, id: "r2", email: "b@example.fr" }] });
  vi.mocked(sendTransferInvitation).mockRejectedValueOnce(Error("SMTP"));
  await expect(sendTransfer("s", "t")).rejects.toThrow("1 envoi");
  expect(sendTransferInvitation).toHaveBeenCalledTimes(2);
  expect(db.transferRecipient.updateMany).toHaveBeenCalledTimes(3);
  expect(db.transferRecipient.updateMany.mock.calls[2][0]).toMatchObject({
    where: { id: "r2" },
    data: { sentAt: expect.any(Date) },
  });
});
it("évite le doublon si une autre demande a déjà renouvelé le lien", async () => {
  db.transferRecipient.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(sendTransfer("s", "t")).rejects.toThrow();
  expect(sendTransferInvitation).not.toHaveBeenCalled();
});
it("révoque un seul lien et ne clôt le transfert que si le dernier lien disparaît", async () => {
  await revokeTransfer("s", "t", "r");
  expect(db.transferRecipient.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "r", transferId: "t", transfer: { societyId: "s" }, revokedAt: null },
    }),
  );
  expect(db.transfer.updateMany).toHaveBeenCalledWith({
    where: { id: "t", societyId: "s", recipients: { none: { revokedAt: null } } },
    data: { status: "REVOKED" },
  });
});
it("limite à 100 transferts actifs dans une transaction sérialisable", async () => {
  db.transfer.count.mockResolvedValue(100);
  await expect(createTransfer("s", input)).rejects.toThrow("100 transferts actifs");
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
  expect(db.transfer.create).not.toHaveBeenCalled();
});
it("priorise tous les accès encore actifs et ne révèle que l’état du dépôt", async () => {
  db.transfer.findMany
    .mockResolvedValueOnce([{ id: "active", files: [uploaded] }] as never)
    .mockResolvedValueOnce([{ id: "history", files: [] }] as never);
  const { rows } = await getTransfers("s");
  expect(rows.map((r) => r.id)).toEqual(["active", "history"]);
  expect(rows[0].files[0].uploaded).toBe(true);
  expect(rows[0].files[0]).not.toHaveProperty("storageRevision");
  expect(db.transfer.findMany.mock.calls[0][0]?.take).toBeUndefined();
  expect(db.transfer.findMany.mock.calls[1][0]?.take).toBe(100);
});
it("ne réveille l’analyse qu’après vérification du fichier dans le stockage", async () => {
  setup({ files: [{ ...uploaded, status: "PENDING", storageRevision: null }] });
  vi.mocked(transferRevision).mockRejectedValueOnce(Error("incomplet")).mockResolvedValueOnce("rev");
  db.transferFile.updateMany.mockResolvedValue({ count: 1 });
  await expect(confirmTransferUpload("s", "t", "f")).rejects.toThrow("incomplet");
  expect(db.transferFile.updateMany).not.toHaveBeenCalled();
  await confirmTransferUpload("s", "t", "f");
  expect(transferRevision).toHaveBeenCalledWith("private", uploaded.path, uploaded.size);
  expect(db.transferFile.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        transferId: "t",
        status: "PENDING",
        storageRevision: null,
        documentId: null,
      }),
      data: { storageRevision: "rev", nextScanAt: expect.any(Date) },
    }),
  );
});

it("prépare un lien de collecte individuel de 48 heures sans fichier initial", async () => {
  const now = Date.now();
  await createTransfer("s", { ...input, files: [], collection: true });
  const data = db.transfer.create.mock.calls[0][0].data;
  expect(data).toMatchObject({ collection: true, status: "DRAFT", files: { create: [] } });
  expect(+new Date(data.expiresAt)).toBeGreaterThanOrEqual(now + 48 * 3600000);
  expect(+new Date(data.expiresAt)).toBeLessThanOrEqual(Date.now() + 48 * 3600000);
  await expect(createTransfer("s", { ...input, collection: true })).rejects.toThrow();
  await expect(
    createTransfer("s", { ...input, files: [], collection: true, emails: [email, "b@example.fr"] }),
  ).rejects.toThrow();
});
it("une invitation à déposer ne publie jamais les pièces au déposant", async () => {
  setup({ collection: true, files: [] });
  await sendTransfer("s", "t");
  expect(db.transfer.updateMany).not.toHaveBeenCalled();
  expect(sendTransferInvitation).toHaveBeenCalledWith(
    expect.objectContaining({ collection: true, status: "DRAFT" }),
    expect.anything(),
    expect.anything(),
  );
});
it("accepte les homonymes dans des dossiers distincts et vérifie le plafond global", async () => {
  const files = ["Nord", "Sud"].map((directory) => ({ ...file, directory, size: 50 }));
  await createTransfer("s", { ...input, files });
  await expect(
    createTransfer("s", { ...input, files: [files[0], { ...files[1], size: 51 }] }),
  ).rejects.toThrow();
  await expect(
    createTransfer("s", { ...input, files: [{ ...file, directory: "../Sortie" }] }),
  ).rejects.toThrow();
});
