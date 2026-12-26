import { describe, it, vi, expect, beforeEach } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { circuitMatches, refreshEnvelope, startEnvelope, signingLink } from "./dataroom-envelope";
import { digest, signaturePolicy, agreementRevision, ceremonyScope, completedScope } from "./dataroom-signature-policy";
import { makeAgreementPdf } from "./dataroom-agreement-pdf";
import { mergeAgreement } from "./dataroom-signature-templates";
import { getDataroomViewer } from "./dataroom-share-access";
import { issueViewerToken } from "./dataroom-viewer";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/dataroom/[token]/envelope/route";
vi.mock("@/lib/env", () => ({
  env: {
    DOCUSIGN_WEBHOOK_SECRET: "test",
    DOCUSIGN_API_KEY: "test",
    DOCUSIGN_ACCOUNT_ID: "test",
    DOCUSIGN_USER_ID: "test",
    DOCUSIGN_PRIVATE_KEY: "test",
    AUTH_URL: "https://test.invalid",
  },
}));
vi.mock("@/lib/rate-limit", () => ({ getApiRatelimit: () => ({ limit: async () => ({ success: true }) }) }));
vi.mock("bcryptjs", () => ({ default: { compare: async () => true } }));
vi.mock("@/lib/dataroom-entitlements", () => ({ checkDataroomSignature: async () => ({ allowed: true }) }));
const api = vi.hoisted(() => ({
  getEnvelopeStatus: vi.fn(),
  getEnvelopeSigners: vi.fn(),
  downloadSignedDocument: vi.fn(),
  createEnvelope: vi.fn(),
  getEmbeddedSigningUrl: vi.fn(),
  findEnvelopeIdByCustomField: vi.fn(),
}));
vi.mock("@/lib/docusign", () => api);

const settings = {
  version: "6047f521-3ed7-42c1-9692-79996f0b2fcd",
  templateId: "ad2c4395-7639-4aad-9c18-42decd71046c",
  order: "parallel" as const,
  additional: [],
  exceptions: ["guest"],
};
const person = { name: "Zoé Durand", email: "zoe@example.org" };
const invite = {
  email: person.email,
  id: "86b3af25-80dc-457f-bb3d-a2880187fb42",
  groupId: "x",
  dataroomId: "d",
  expiresAt: new Date("2099-01-01"),
  revokedAt: null,
};
const token = "i-" + invite.id;
const room = {
  id: "d",
  name: "Dossier",
  societyId: "s",
  shareToken: "hash",
  password: "p",
  ndaRequired: true,
  ndaDocuSign: settings,
  groups: [{ id: "x", name: "Acheteurs", permission: "VIEW" }],
  society: { name: "SCI" },
  expiresAt: invite.expiresAt,
  status: "ACTIF",
  documents: [],
};
const id = "18538d95-50a5-43ef-b5fb-9188db4cd30b";
const envelopeId = "2f0986d4-0b38-4369-b359-cae9ce01f23f";
const signer = { ...person, recipientId: "1", clientUserId: id, status: "completed" };
const revision = agreementRevision(settings, room.name, room.society.name);
const key = room.shareToken + "." + invite.id;
const pending = {
  id,
  envelopeId,
  status: "SENT",
  societyId: "s",
  dataroomId: "d",
  createdAt: new Date(),
  revision,
  history: [],
  email: person.email,
  signer: person.name,
  circuit: [{ ...person, routingOrder: 1 }],
  invitationId: invite.id,
  completedAt: null,
  integrityValid: null,
  originalHash: "x",
  signedHash: null,
  certificateHash: null,
  title: "NDA",
};
const signed = { ...pending, status: "COMPLETED", completedAt: new Date(), signedHash: "s", certificateHash: "c" };
const f = {
  date_edition: "12/12/2026",
  societe_proprietaire: "SCI",
  reference_dataroom: "Dossier",
  nom_destinataire: person.name,
  email_destinataire: person.email,
};
const url = "https://test.invalid/api/dataroom/" + token;
function request(scope: string, action = "refresh") {
  const viewer = issueViewerToken({ dataroomId: "d", shareTokenHash: scope }, person.email);
  return new Request(url, {
    method: "POST",
    headers: { "x-dataroom-password": "pw", "x-viewer-token": viewer },
    body: JSON.stringify({ signer: person.name, action }),
  });
}
const params = { params: Promise.resolve({ token }) };
beforeEach(() => {
  vi.resetAllMocks();
  process.env.AUTH_SECRET = "test-signatures";
  prismaMock.dataroomInvitation.findUnique.mockResolvedValue(invite as never);
  prismaMock.dataroom.findUnique.mockResolvedValue(room as never);
  api.getEnvelopeStatus.mockResolvedValue({
    status: "completed",
    envelopeId,
    completedDateTime: "2026-12-01T10:20:00Z",
  });
  api.getEnvelopeSigners.mockResolvedValue([signer]);
  api.downloadSignedDocument.mockResolvedValue(Buffer.from("%PDF-1.6\n%%EOF"));
  prismaMock.dataroomEnvelope.findUniqueOrThrow.mockResolvedValue(signed as never);
});
describe("Dataroom · DocuSign", () => {
  it("exige un destinataire et bloque les réglages incohérents", () => {
    expect(signaturePolicy(settings)).toBe("blocked");
    expect(signaturePolicy({}, "x")).toBe("blocked");
    expect(signaturePolicy(settings, "guest")).toBeNull();
    expect(signaturePolicy(settings, "nouveau")).toEqual(settings);
    expect(agreementRevision({ ...settings, version: id }, room.name, room.society.name)).not.toBe(revision);
  });
  it("personnalise le PDF et réserve une page distincte aux signatures", async () => {
    expect(mergeAgreement("Pour {{nom_destinataire}}", f)).toBe("Pour Zoé Durand");
    expect(() => mergeAgreement("{{inconnu}}", f)).toThrow();
    const pdf = await makeAgreementPdf({ title: "Accord", text: "Pour {{nom_destinataire}}" }, f, []);
    expect(pdf.page).toBe(2);
    await expect(
      makeAgreementPdf({ title: "Accord", text: "Test", pdf: new Uint8Array(650001) }, f, []),
    ).rejects.toThrow();
  });
  it("ne confond pas le code, la signature simple et l’accès final", async () => {
    for (const scope of [key, ceremonyScope(key, revision), completedScope(key, "ancien")]) {
      const response = await getDataroomViewer(request(scope), token);
      expect(response).toBeInstanceOf(NextResponse);
    }
    expect(prismaMock.dataroomEnvelope.findFirst).not.toHaveBeenCalled();
  });
  it("exige une preuve en base et vérifie à nouveau la révocation", async () => {
    const scope = completedScope(key, revision);
    prismaMock.dataroomEnvelope.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(signed as never);
    expect(await getDataroomViewer(request(scope), token)).toBeInstanceOf(NextResponse);
    expect(await getDataroomViewer(request(scope), token)).toMatchObject({ receiptId: id, signer: person.name });
    expect(prismaMock.dataroomEnvelope.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ revision, societyId: "s", invitationId: invite.id, status: "COMPLETED" }),
      }),
    );
    prismaMock.dataroomInvitation.findUnique.mockResolvedValue({ ...invite, revokedAt: new Date() } as never);
    expect(await getDataroomViewer(request(scope), token)).toBeInstanceOf(NextResponse);
  });
  it("refuse les substitutions et contresignatures manquantes", () => {
    expect(circuitMatches(pending, [signer])).toBe(true);
    for (const change of [
      { email: "x@example.org" },
      { clientUserId: "other" },
      { status: "declined" },
      { name: "A B" },
    ])
      expect(circuitMatches(pending, [{ ...signer, ...change }])).toBe(false);
    expect(circuitMatches({ ...pending, circuit: [...pending.circuit, ...pending.circuit] }, [signer])).toBe(false);
  });
  it("archive ensemble le certificat et le PDF ou ne publie rien", async () => {
    api.downloadSignedDocument.mockResolvedValueOnce(Buffer.from("html"));
    await expect(refreshEnvelope(pending)).rejects.toThrow();
    expect(prismaMock.dataroomEnvelope.updateMany).not.toHaveBeenCalled();
    const result = await refreshEnvelope(pending);
    expect(result.status).toBe("COMPLETED");
    expect(prismaMock.dataroomEnvelope.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id, envelopeId, status: "SENT" },
        data: expect.objectContaining({
          signedHash: digest(Buffer.from("%PDF-1.6\n%%EOF")),
          certificate: expect.any(Uint8Array),
          status: "COMPLETED",
        }),
      }),
    );
  });
  it("reprend une réservation indéterminée sans nouvel envoi", async () => {
    const waiting = { ...pending, status: "CREATING", envelopeId: null };
    prismaMock.dataroomEnvelope.findUnique.mockResolvedValue(waiting as never);
    const result = await startEnvelope(
      {
        ...room,
        societyName: "SCI",
        passwordHash: "p",
        originalHash: "hash",
        invitedEmail: person.email,
        invitationId: invite.id,
        ceremony: { config: settings, revision, sessionKey: key },
      },
      person.email,
      person.name,
    );
    expect(await refreshEnvelope(result)).toEqual(waiting);
    expect(api.createEnvelope).not.toHaveBeenCalled();
    expect(api.findEnvelopeIdByCustomField).toHaveBeenCalled();
  });
  it("refuse toute redirection vers une origine externe à DocuSign", async () => {
    api.getEmbeddedSigningUrl.mockResolvedValue("https://docusign.net.example.org");
    await expect(signingLink(pending)).rejects.toThrow();
  });
  it("vérifie la session de signature et ne délivre le jeton final qu’après confirmation", async () => {
    const scope = ceremonyScope(key, revision);
    const bad = await POST(request(key), params);
    expect(bad.status).toBe(401);
    prismaMock.dataroomEnvelope.findFirst.mockResolvedValue(pending as never);
    api.getEnvelopeStatus.mockResolvedValueOnce({ status: "delivered", envelopeId });
    prismaMock.dataroomEnvelope.findUniqueOrThrow.mockResolvedValueOnce({ ...pending, status: "DELIVERED" } as never);
    const open = await POST(request(scope), params);
    expect(await open.json()).toEqual({ status: "DELIVERED", url: null });
    prismaMock.dataroomInvitation.updateMany.mockResolvedValue({ count: 1 });
    const result = await POST(request(scope), params);
    expect(await result.json()).toMatchObject({ signer: person.name, viewerToken: expect.any(String) });
  });
});
