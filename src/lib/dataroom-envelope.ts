import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import {
  createEnvelope,
  downloadSignedDocument,
  getEnvelopeStatus,
  getEnvelopeSigners,
  getEmbeddedSigningUrl,
  findEnvelopeIdByCustomField,
} from "@/lib/docusign";
import { makeAgreementPdf } from "./dataroom-agreement-pdf";
import { agreementRevision, signaturePolicy, digest, countersigner } from "./dataroom-signature-policy";
import type { ShareableDataroom } from "./dataroom-share-access";
import { externalGroups } from "./dataroom-policy";
import { mapDocuSignStatus } from "./signature-transitions";
import type { Prisma } from "@/generated/prisma/client";

export const DATAROOM_FIELD = "mygestiaDataroomEnvelopeId";
export const activeStatuses = ["CREATING", "SENT", "DELIVERED"];
export const proofSummary = {
  id: true,
  societyId: true,
  dataroomId: true,
  invitationId: true,
  revision: true,
  signer: true,
  email: true,
  circuit: true,
  title: true,
  envelopeId: true,
  status: true,
  createdAt: true,
  completedAt: true,
  integrityValid: true,
  originalHash: true,
  signedHash: true,
  certificateHash: true,
  history: true,
} as const;
type Summary = Prisma.DataroomEnvelopeGetPayload<{ select: typeof proofSummary }>;
export function providerMode() {
  if (
    !env.DOCUSIGN_API_KEY ||
    !env.DOCUSIGN_ACCOUNT_ID ||
    !env.DOCUSIGN_USER_ID ||
    !env.DOCUSIGN_PRIVATE_KEY ||
    !env.DOCUSIGN_WEBHOOK_SECRET
  )
    return null;
  const auth = env.DOCUSIGN_AUTH_URL ?? "https://account-d.docusign.com";
  const base = env.DOCUSIGN_BASE_URL ?? "https://demo.docusign.net/restapi/v2.1";
  if (
    process.env.VERCEL_ENV !== "production" &&
    /^https:\/\/account-d\.docusign\.com\/?$/.test(auth) &&
    /^https:\/\/demo\.docusign\.net\/restapi\/v2\.1\/?$/.test(base)
  )
    return "Sandbox";
  if (
    process.env.VERCEL_ENV === "production" &&
    /^https:\/\/account\.docusign\.com\/?$/.test(auth) &&
    /^https:\/\/(?!demo\.)[a-z\d-]+\.docusign\.net\/restapi\/v2\.1\/?$/.test(base) &&
    env.AUTH_URL.startsWith("https://")
  )
    return "Production";
  return null;
}
const change = (status: string) => ({ status, at: new Date().toISOString() });
const firstSigner = (row: Summary) => ({ name: row.signer, email: row.email, clientUserId: row.id });
const remoteId = z.string().uuid();
const circuitSchema = z
  .array(countersigner.extend({ routingOrder: z.number().int().positive() }))
  .min(1)
  .max(4);
export function circuitMatches(
  row: Pick<Summary, "id" | "circuit">,
  remote: Awaited<ReturnType<typeof getEnvelopeSigners>>,
) {
  const circuit = circuitSchema.safeParse(row.circuit);
  return (
    circuit.success &&
    circuit.data.length === remote.length &&
    circuit.data.every((expected, i) => {
      const actual = remote.find((r) => r.recipientId === String(i + 1));
      return (
        !!actual &&
        actual.email?.trim().toLowerCase() === expected.email &&
        actual.name === expected.name &&
        (i === 0 ? actual.clientUserId === row.id : !actual.clientUserId) &&
        actual.status === "completed"
      );
    })
  );
}
function checkedPdf(bytes: Buffer) {
  if (
    bytes.length < 10 ||
    bytes.length > 3000000 ||
    bytes.subarray(0, 5).toString() !== "%PDF-" ||
    !bytes.subarray(-2048).includes("%%EOF")
  )
    throw Error("Preuve PDF invalide");
  return new Uint8Array(bytes);
}
async function advance(
  row: Summary,
  status: string,
  envelopeId: string,
  proof: Prisma.DataroomEnvelopeUpdateManyMutationInput = {},
) {
  const history = Array.isArray(row.history) ? row.history : [];
  await prisma.dataroomEnvelope.updateMany({
    where: { id: row.id, status: row.status, envelopeId: row.envelopeId },
    data: { ...proof, envelopeId, status, history: [...history, change(status)] },
  });
  return prisma.dataroomEnvelope.findUniqueOrThrow({ where: { id: row.id }, select: proofSummary });
}

// Jamais de validation par le client ou par l'URL de retour. L'événement Connect
// déclenche uniquement une relecture auprès du compte émetteur.
export async function refreshEnvelope(row: Summary): Promise<Summary> {
  if (!activeStatuses.includes(row.status)) return row;
  if (!providerMode()) throw Error("Configuration DocuSign indisponible");
  const found =
    row.envelopeId ?? (await findEnvelopeIdByCustomField(DATAROOM_FIELD, row.id, new Date(+row.createdAt - 60000)));
  if (!found) return row; // échec indéterminé : interdiction d'émettre une deuxième enveloppe
  const envelopeId = remoteId.parse(found);
  const result = await getEnvelopeStatus(envelopeId);
  if (result.envelopeId !== envelopeId) throw Error("Enveloppe inattendue");
  const status = mapDocuSignStatus(result.status);
  if (!status || row.status === status || (row.status === "DELIVERED" && status === "SENT")) return row;
  if (status !== "COMPLETED") return advance(row, status, envelopeId);
  const at = new Date(result.completedDateTime ?? "");
  if (!Number.isFinite(+at) || !circuitMatches(row, await getEnvelopeSigners(envelopeId)))
    throw Error("Signataires non confirmés");
  const [signed, certificate] = await Promise.all(
    ["1", "certificate"].map(async (key) => checkedPdf(await downloadSignedDocument(envelopeId, key))),
  );
  return advance(row, "COMPLETED", envelopeId, {
    signed,
    certificate,
    completedAt: at,
    signedHash: digest(signed),
    certificateHash: digest(certificate),
  });
}
export async function syncEnvelopeEvent(envelopeId: string, correlation?: string) {
  if (!remoteId.safeParse(envelopeId).success) return;
  const row = await prisma.dataroomEnvelope.findUnique({ where: { envelopeId }, select: proofSummary });
  if (row) return refreshEnvelope(row);
  if (!correlation || !remoteId.safeParse(correlation).success) return;
  const pending = await prisma.dataroomEnvelope.findUnique({ where: { id: correlation }, select: proofSummary });
  if (pending && !pending.envelopeId) return refreshEnvelope(pending);
}

export async function startEnvelope(room: ShareableDataroom, email: string, signer: string) {
  const { ceremony, invitationId, societyId } = room;
  if (!ceremony || !invitationId || room.invitedEmail !== email || !providerMode()) throw Error("Accès indisponible");
  const { revision, config } = ceremony;
  const key = { invitationId_revision: { invitationId, revision } };
  const current = await prisma.dataroomEnvelope.findUnique({ where: key, select: proofSummary });
  if (current) {
    if (current.email !== email || current.societyId !== societyId || current.dataroomId !== room.id)
      throw Error("Accès modifié");
    return current;
  }
  if (config.additional.some((s) => s.email === email)) throw Error("Destinataire en double");
  const template = await prisma.dataroomAgreementTemplate.findFirstOrThrow({
    where: { id: config.templateId, societyId },
  });
  const fingerprint=digest(JSON.stringify([template.title,template.text,template.pdf?digest(template.pdf):""]));
  if(fingerprint!==template.fingerprint)throw Error("Modèle modifié");
  const { bytes, page } = await makeAgreementPdf(
    template,
    {
      societe_proprietaire: room.societyName,
      reference_dataroom: room.name,
      nom_destinataire: signer,
      email_destinataire: email,
      date_edition: new Date().toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }),
    },
    config.additional,
  );
  const id = randomUUID();
  const circuit = [{ email, name: signer }, ...config.additional].map((s, i) => ({
    ...s,
    routingOrder: config.order === "parallel" ? 1 : i + 1,
  }));
  // Réservation transactionnelle avant l'appel payant. Révoquer, changer le modèle
  // ou remplacer le mot de passe pendant le rendu doit annuler la création.
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${room.id} AND "societyId"=${societyId} FOR UPDATE`;
    const live = await tx.dataroom.findFirstOrThrow({
      where: {
        id: room.id,
        societyId,
        status: "ACTIF",
        expiresAt: { gt: new Date() },
        password: room.passwordHash,
        shareToken: room.originalHash,
        society: { isActive: true, isDemo: false },
      },
      include: { society: { select: { name: true } } },
    });
    const inv = await tx.dataroomInvitation.findFirstOrThrow({
      where: {
        id: invitationId,
        email,
        dataroomId: room.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        groupId: { in: externalGroups(live).map((g) => g.id) },
      },
    });
    const required = signaturePolicy(live.ndaDocuSign, inv.groupId);
    if (!required || required === "blocked" || revision !== agreementRevision(required, live.name, live.society.name))
      throw Error("Accord modifié");
    return tx.dataroomEnvelope.create({
      data: {
        id,
        invitationId,
        revision,
        dataroomId: live.id,
        societyId,
        signer,
        email,
        title: template.title,
        templateId: template.id,
        original: new Uint8Array(bytes),
        originalHash: digest(bytes),
        circuit,
        history: [change("CREATING")],
      },
      select: proofSummary,
    });
  });
  const envelopeId = remoteId.parse(
    await createEnvelope({
      subject: (template.title + " · " + room.name).slice(0, 95),
      documents: [{ contentBase64: Buffer.from(bytes).toString("base64"), name: "accord.pdf" }],
      signers: circuit.map((s, i) => ({
        ...s,
        ...(i === 0 ? { clientUserId: id } : {}),
        signPage: page,
        signX: 52,
        signY: 164 + i * 164,
      })),
      customFields: { [DATAROOM_FIELD]: id },
    }),
  );
  return advance(row, "SENT", envelopeId);
}

export async function signingLink(row: Summary) {
  if (!row.envelopeId || !["SENT", "DELIVERED"].includes(row.status)) return null;
  const callback = new URL("/dataroom/share/docusign-complete", env.AUTH_URL);
  const url = new URL(await getEmbeddedSigningUrl(row.envelopeId, firstSigner(row), callback.href));
  if (url.protocol !== "https:" || !/^([a-z0-9-]+\.)+docusign\.(net|com)$/.test(url.hostname))
    throw Error("URL inattendue");
  return url.href;
}
