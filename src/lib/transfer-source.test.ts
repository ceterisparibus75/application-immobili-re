import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import type { Transfer, TransferRecipient, TransferFile } from "@/generated/prisma/client";
import { resolveTransferSources, validateTransferSources } from "./transfer-source";
import { validReceipt } from "./dataroom-nda-server";
import { agreementRevision } from "./dataroom-signature-policy";
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("./dataroom-nda-server", () => ({ validReceipt: vi.fn() }));

const invite = {
  id: "i",
  email: "a@example.fr",
  groupId: "g",
  expiresAt: new Date("2097-01-01"),
  openedAt: new Date(),
  revokedAt: null,
};
const doc = {
  id: "d",
  fileName: "original.pdf",
  storagePath: "documents/s/d.pdf",
  mimeType: "application/pdf",
  fileSize: 5,
  versionNumber: 1,
  societyId: "s",
  versions: [],
  expiresAt: null,
  deletedAt: null,
};
const piece = { id: "item", document: doc, accessLevel: "INHERIT", watermarkEnabled: null };
const room = {
  id: "room",
  societyId: "s",
  name: "Vente",
  society: { name: "SCI" },
  invitations: [invite],
  documents: [piece],
  password: "hash",
  status: "ACTIF",
  expiresAt: new Date("2098-01-01"),
  groups: [{ id: "g", name: "Invités", permission: "VIEW_DOWNLOAD" }],
  watermarkEnabled: false,
  allowDownload: true,
};
const transfer = { id: "t", societyId: "s", dataroomId: "room" } as Transfer;
const recipient = { transferId: "t", email: invite.email, invitationId: invite.id } as TransferRecipient;
function prepare(changes: object = {}) {
  db.dataroom.findFirst.mockResolvedValue({ ...room, ...changes } as never);
}
beforeEach(() => {
  prepare();
  db.document.findMany.mockResolvedValue([doc] as never);
});
const resolve = () => resolveTransferSources("s", ["d"], "room", ["i"]);
async function snapshot() {
  const { files } = await resolve();
  return files.map((f) => ({ ...f, transferId: "t" }) as TransferFile);
}
it("fige la version publiée, son titre, son empreinte et la première échéance", async () => {
  const v = {
    ...doc,
    id: "v",
    storagePath: "documents/s/v.pdf",
    versionNumber: 2,
    expiresAt: new Date("2096-01-01"),
  };
  const vision = {
    versionId: "v",
    versionNumber: 2,
    title: "public",
    digest: "a".repeat(64),
    masks: [],
    stage: 1,
    mode: "DOWNLOAD",
    signedOffAt: new Date().toISOString(),
    revision: "one",
  };
  prepare({ documents: [{ ...piece, document: { ...doc, versions: [v] }, vision }] });
  const files = await snapshot();
  expect(files[0]).toMatchObject({
    name: "public.pdf",
    digest: vision.digest,
    path: v.storagePath,
    documentId: "d",
  });
  expect(await validateTransferSources(transfer, recipient, files)).toEqual(v.expiresAt);
  await expect(
    validateTransferSources(transfer, recipient, [{ ...files[0], digest: "b".repeat(64) }]),
  ).rejects.toThrow();
  for (const update of [
    { stage: 2 },
    { masks: [{ page: 1, x: 0, y: 0, w: 1, h: 1 }] },
    { mode: "PAGE" },
    { revision: "two" },
    { versionId: "missing" },
  ]) {
    prepare({
      documents: [{ ...piece, document: { ...doc, versions: [v] }, vision: { ...vision, ...update } }],
    });
    await expect(validateTransferSources(transfer, recipient, files)).rejects.toThrow();
  }
});
it.each([
  { status: "ARCHIVE" },
  { password: null },
  { expiresAt: new Date(0) },
  { documents: [] },
  { allowDownload: false },
  { watermarkEnabled: true },
  { groups: [] },
  { invitations: [{ ...invite, email: "other@example.fr" }] },
  { invitations: [{ ...invite, revokedAt: new Date() }] },
  { invitations: [{ ...invite, openedAt: null }] },
  { invitations: [{ ...invite, expiresAt: new Date(0) }] },
  { documents: [{ ...piece, accessLevel: "HIDDEN" }] },
  { documents: [{ ...piece, visibleToGroups: ["other"] }] },
])("revalide les autorisations après envoi, cas %#", async (changes) => {
  const files = await snapshot();
  prepare(changes);
  await expect(validateTransferSources(transfer, recipient, files)).rejects.toThrow();
});
it("refuse un deuxième invité sans accès à l’une des pièces", async () => {
  prepare({
    groups: [...room.groups, { id: "view", name: "Lecture", permission: "VIEW" }],
    invitations: [invite, { ...invite, id: "j", groupId: "view" }],
  });
  await expect(resolveTransferSources("s", ["d"], "room", ["i", "j"])).rejects.toThrow();
});
it("vérifie la preuve DocuSign avec certificat et révision", async () => {
  const policy = {
    templateId: "ad597510-90d8-466e-a6e6-fe4d15d1292c",
    version: "0d34cb10-c832-4bf8-a012-17a78008d950",
    additional: [],
    exceptions: [],
    order: "parallel" as const,
  };
  prepare({ ndaDocuSign: policy });
  await expect(resolve()).rejects.toThrow();
  expect(db.dataroomEnvelope.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        dataroomId: "room",
        societyId: "s",
        invitationId: "i",
        email: invite.email,
        status: "COMPLETED",
        OR: [{ integrityValid: null }, { integrityValid: true }],
        completedAt: { not: null },
        signedHash: { not: null },
        certificateHash: { not: null },
        revision: agreementRevision(policy, "Vente", "SCI"),
      },
    }),
  );
  db.dataroomEnvelope.findFirst.mockResolvedValue({ id: "e" } as never);
  expect((await resolve()).expiresAt).toEqual(invite.expiresAt);
});
it("vérifie la signature simple actuelle", async () => {
  prepare({ ndaRequired: true });
  db.dataroomSignature.findFirst.mockResolvedValue({ id: "sig" } as never);
  vi.mocked(validReceipt).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await expect(resolve()).rejects.toThrow();
  expect((await resolve()).files).toHaveLength(1);
});
it("bloque les modifications et retraits de la GED, même pour un lien direct", async () => {
  const { files } = await resolveTransferSources("s", ["d"]);
  expect(db.document.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { societyId: "s", id: { in: ["d"] }, deletedAt: null } }),
  );
  for (const changes of [
    { deletedAt: new Date() },
    { fileSize: 6 },
    { storagePath: "documents/b/d.pdf" },
    { versionNumber: 2 },
    { fileName: "RIB.pdf" },
    { versions: [{ fileName: "RIB.pdf" }] },
    { expiresAt: new Date(0) },
  ]) {
    db.document.findMany.mockResolvedValue([{ ...doc, ...changes }] as never);
    await expect(
      validateTransferSources({ ...transfer, dataroomId: null }, { ...recipient, invitationId: null }, [
        { ...files[0], transferId: "t" } as TransferFile,
      ]),
    ).rejects.toThrow();
  }
});
