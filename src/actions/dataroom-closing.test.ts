import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { closingManifest, registerClosingCopy, verifyClosingCopy } from "./dataroom-closing";
import { requireSocietyActionContext } from "@/lib/action-society";
import { createAuditLog } from "@/lib/audit";
import { agreementRevision } from "@/lib/dataroom-signature-policy";

vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));

const expiration = new Date("2099-12-01");
const invite = {
  id: "i",
  email: "invite@example.test",
  groupId: "g",
  openedAt: new Date(),
  expiresAt: expiration,
  revokedAt: null,
};
const policy = {
  templateId: "ad597510-90d8-466e-a6e6-fe4d15d1292c",
  version: "0d34cb10-c832-4bf8-a012-17a78008d950",
  additional: [],
  exceptions: [],
  order: "parallel" as const,
};
function piece(id: string) {
  return {
    id: "dd-" + id,
    documentId: id,
    accessLevel: "VISIBLE",
    watermarkEnabled: null,
    document: {
      id,
      societyId: "s",
      fileName: id + ".pdf",
      storagePath: "documents/s/" + id + ".pdf",
      fileSize: 800,
      mimeType: "application/pdf",
      versionNumber: 1,
      deletedAt: null,
      versions: [],
    },
  };
}
const first = piece("bail");
const hidden = { ...piece("interne"), accessLevel: "HIDDEN" };
const bank = piece("RIB");
const protectedFile = { ...piece("photo"), watermarkEnabled: true };
const room = {
  id: "dr",
  name: "Vente",
  societyId: "s",
  society: { name: "SCI" },
  invitations: [invite],
  groups: [{ id: "g", name: "Conseils", permission: "VIEW_DOWNLOAD" }],
  expiresAt: expiration,
  status: "ACTIF",
  password: "hash",
  ndaRequired: false,
  allowDownload: true,
  watermarkEnabled: false,
  documents: [first, hidden, bank, protectedFile],
  qna: [{ note: "privé" }],
};
function setup(changes: object = {}) {
  db.dataroom.findFirstOrThrow.mockResolvedValue({ ...room, ...changes } as never);
}
const manifest = (scope = "buyer", selection: string[] = []) =>
  closingManifest("s", "dr", { scope, selection, invitationId: invite.id });
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSocietyActionContext).mockResolvedValue({ societyId: "s", userId: "admin" });
  db.dataroomAccess.findMany.mockResolvedValue([]);
  db.dataroomEvent.findMany.mockResolvedValue([]);
  db.dataroomSignature.findMany.mockResolvedValue([]);
  db.dataroomEnvelope.findMany.mockResolvedValue([]);
  setup();
});
it("exige un gestionnaire avec écriture sur les documents avant toute lecture", async () => {
  vi.mocked(requireSocietyActionContext).mockRejectedValueOnce(Error("Refus"));
  await expect(manifest("owner")).rejects.toThrow("Refus");
  expect(requireSocietyActionContext).toHaveBeenCalledWith("s", {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  expect(db.dataroom.findFirstOrThrow).not.toHaveBeenCalled();
});
it("réserve les pièces internes, Q/R et historiques au propriétaire et exclut le bancaire", async () => {
  setup({ status: "ARCHIVE", invitations: [] });
  const result = await manifest("owner");
  expect(result.recipient).toBe("SCI");
  expect(result.files.map((x) => x.name)).toEqual(["bail.pdf", "interne.pdf", "photo.pdf"]);
  expect(result.internal?.questions).toEqual(room.qna);
  expect(result.internal?.versions.map((v) => v.id)).not.toContain("RIB");
  expect(db.dataroomSignature.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { dataroomId: "dr" }, omit: { challengeHash: true } }),
  );
  expect(createAuditLog).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "admin",
      action: "EXPORT",
      details: expect.objectContaining({ scope: "owner", count: 3, invitationId: null }),
    }),
  );
});
it("limite l’archive acquéreur aux seuls téléchargements autorisés et sans filigrane", async () => {
  setup({
    documents: [
      ...room.documents,
      { ...piece("exclu"), visibleToGroups: ["autre"] },
      { ...piece("fiche"), allowDownload: false },
    ],
  });
  const result = await manifest();
  expect(result.files.map((x) => x.name)).toEqual(["bail.pdf"]);
  expect(result.recipient).toBe(invite.email);
  expect(result.internal).toBeNull();
  expect(db.dataroomAccess.findMany).not.toHaveBeenCalled();
  expect(db.dataroom.findFirstOrThrow.mock.calls[0][0]).toMatchObject({
    where: { id: "dr", societyId: "s" },
    include: {
      documents: { where: { document: { societyId: "s", deletedAt: null } } },
      invitations: { where: { id: "i" } },
    },
  });
});
it("limite le notaire à l’intersection de ses droits et de sa sélection", async () => {
  setup({ documents: [...room.documents, piece("titre")] });
  const result = await manifest("notary", ["interne", "RIB", "photo", "titre"]);
  expect(result.files.map((x) => x.name)).toEqual(["titre.pdf"]);
  await expect(manifest("notary", ["interne"])).rejects.toThrow();
});
it("fixe le chemin et l’empreinte sur la version publiée et exclut les masques", async () => {
  const v2 = { ...piece("v2").document, versionNumber: 2 };
  const vision = {
    revision: "r",
    stage: 1,
    mode: "DOWNLOAD",
    masks: [],
    title: "Bail public",
    versionId: "v2",
    versionNumber: 2,
    digest: "c".repeat(64),
    signedOffAt: new Date().toISOString(),
  };
  const selected = { ...first, document: { ...first.document, versions: [v2] }, vision };
  setup({ documents: [selected] });
  expect((await manifest()).files).toEqual([
    {
      name: "Bail public",
      storagePath: v2.storagePath,
      size: v2.fileSize,
      version: 2,
      digest: vision.digest,
    },
  ]);
  setup({
    documents: [{ ...selected, vision: { ...vision, masks: [{ page: 1, x: 0, y: 0, w: 0.5, h: 0.5 }] } }],
  });
  await expect(manifest()).rejects.toThrow();
});
it("refuse un dossier fermé ou une invitation sans ouverture, révoquée ou expirée", async () => {
  for (const patch of [
    { invitations: [] },
    { groups: [] },
    { status: "ARCHIVE" },
    { expiresAt: new Date(1) },
    { password: null },
    ...[{ openedAt: null }, { expiresAt: new Date(1) }, { revokedAt: new Date() }].map((changes) => ({
      invitations: [{ ...invite, ...changes }],
    })),
  ]) {
    setup(patch);
    await expect(manifest()).rejects.toThrow();
  }
  expect(createAuditLog).not.toHaveBeenCalled();
});
it("contrôle le justificatif de l’accord simple avant toute diffusion", async () => {
  setup({ ndaRequired: true });
  db.dataroomSignature.findFirstOrThrow.mockResolvedValue({ agreement: "ancien texte" } as never);
  await expect(manifest()).rejects.toThrow(/Accord/);
  expect(db.dataroomSignature.findFirstOrThrow).toHaveBeenCalledWith({
    where: { dataroomId: "dr", invitationId: "i", email: invite.email },
    orderBy: { signedAt: "desc" },
  });
  expect(createAuditLog).not.toHaveBeenCalled();
});
it("exige la bonne révision DocuSign et les deux preuves disponibles", async () => {
  setup({ ndaDocuSign: policy, ndaRequired: true });
  db.dataroomEnvelope.findFirstOrThrow.mockRejectedValueOnce(Error("Preuves manquantes"));
  await expect(manifest()).rejects.toThrow("Preuves manquantes");
  expect(createAuditLog).not.toHaveBeenCalled();
  expect(db.dataroomEnvelope.findFirstOrThrow.mock.calls[0][0]).toMatchObject({
    where: {
      dataroomId: "dr",
      societyId: "s",
      invitationId: "i",
      email: invite.email,
      status: "COMPLETED",
      revision: agreementRevision(policy, room.name, room.society.name),
      completedAt: { not: null },
      signedHash: { not: null },
      certificateHash: { not: null },
    },
  });
  db.dataroomEnvelope.findFirstOrThrow.mockResolvedValueOnce({ id: "proof" } as never);
  expect((await manifest()).files).toHaveLength(1);
  expect(db.dataroomSignature.findFirstOrThrow).not.toHaveBeenCalled();
});
it("rejette volumes excessifs, chemins étrangers et historique incomplet avant audit d’export", async () => {
  for (const documents of [
    Array(501).fill(first),
    [{ ...first, document: { ...first.document, fileSize: 80000001 } }],
    [{ ...first, document: { ...first.document, storagePath: "documents/autre/bail.pdf" } }],
  ]) {
    setup({ documents });
    await expect(manifest("owner")).rejects.toThrow();
  }
  setup();
  db.dataroomAccess.findMany.mockResolvedValueOnce(Array(10001).fill({}));
  await expect(manifest("owner")).rejects.toThrow();
  db.dataroomEvent.findMany.mockResolvedValueOnce(Array(10001).fill({}));
  await expect(manifest("owner")).rejects.toThrow();
  expect(createAuditLog).not.toHaveBeenCalled();
});
it("n'enregistre et ne compare une copie qu'en écriture dans la bonne société", async () => {
  const sha256 = "ab".repeat(32);
  await registerClosingCopy("s", "dr", sha256);
  expect(db.auditLog.create).toHaveBeenCalledWith({
    data: {
      userId: "admin",
      societyId: "s",
      action: "EXPORT",
      entity: "Dataroom",
      entityId: "dr",
      details: { event: "closing-copy", sha256 },
    },
  });
  db.auditLog.findFirst.mockResolvedValueOnce({ createdAt: expiration } as never);
  expect(await verifyClosingCopy("s", "dr", sha256)).toBe(expiration.toISOString());
  expect(db.auditLog.findFirst.mock.calls[0][0]?.where).toMatchObject({
    societyId: "s",
    entityId: "dr",
    entity: "Dataroom",
    action: "EXPORT",
    AND: [{ details: { path: ["event"], equals: "closing-copy" } }, { details: { path: ["sha256"], equals: sha256 } }],
  });
  vi.mocked(requireSocietyActionContext).mockRejectedValueOnce(Error("Refus"));
  await expect(verifyClosingCopy("autre", "dr", sha256)).rejects.toThrow("Refus");
  expect(db.auditLog.findFirst).toHaveBeenCalledTimes(1);
});
it("refuse les empreintes mal formées avant toute écriture", async () => {
  await expect(registerClosingCopy("s", "dr", "document.pdf")).rejects.toThrow();
  expect(db.auditLog.create).not.toHaveBeenCalled();
});
