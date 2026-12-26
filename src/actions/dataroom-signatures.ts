"use server";

import { emptyProofFilter, proofWhere } from "@/lib/dataroom-proof-search";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { externalGroups } from "@/lib/dataroom-policy";
import { checkDataroomSignature } from "@/lib/dataroom-entitlements";
import { docuSignPolicy, signatureSettings, digest } from "@/lib/dataroom-signature-policy";
import { makeAgreementPdf } from "@/lib/dataroom-agreement-pdf";
import { providerMode, proofSummary, refreshEnvelope } from "@/lib/dataroom-envelope";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";

const authorize = (societyId: string, permission: "read" | "write") =>
  requireSocietyActionContext(z.string().min(1).max(128).parse(societyId), {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission,
  });
const roomId = z.string().min(1).max(128);
const uuid = z.string().uuid();

export async function signatureDesk(
  societyId: string,
  dataroomId: string,
  all = false,
  offset = 0,
  filter = emptyProofFilter,
) {
  await authorize(societyId, "read");
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { id: roomId.parse(dataroomId), societyId },
    select: {
      groups: true,
      templateKey: true,
      ndaDocuSign: true,
      ndaRequired: true,
      updatedAt: true,
      society: { select: { isDemo: true } },
    },
  });
  const where = proofWhere(societyId, dataroomId, all, filter, new Date());
  const [templates, proofs, feature] = await Promise.all([
    prisma.dataroomAgreementTemplate.findMany({
      where: { societyId },
      select: { id: true, title: true, createdAt: true },
      take: 100,
      orderBy: { createdAt: "desc" },
    }),
    prisma.dataroomEnvelope.findMany({
      where,
      select: { ...proofSummary, integrityCheckedAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 21,
      skip: z.number().int().min(0).max(100000).parse(offset),
    }),
    checkDataroomSignature(societyId),
  ]);
  const policy = docuSignPolicy.safeParse(room.ndaDocuSign);
  return {
    templates,
    proofs: proofs.slice(0, 20),
    more: proofs.length > 20,
    mode: room.society.isDemo ? null : providerMode(),
    allowed: feature.allowed,
    policy: policy.success ? policy.data : null,
    broken: room.ndaDocuSign !== null && !policy.success,
    groups: externalGroups(room).map((g) => ({ id: g.id, name: g.name })),
    nda: room.ndaRequired,
    version: room.updatedAt.toISOString(),
  };
}

const templateInput = z.object({
  title: z
    .string()
    .trim()
    .min(3)
    .max(90)
    .regex(/^[^\n\r<>]+$/),
  text: z.string().trim().min(15).max(12000),
});
export async function prepareAgreement(societyId: string, data: FormData, persist = false) {
  const context = await authorize(societyId, "write");
  if (!(await checkDataroomSignature(societyId)).allowed) throw Error("Option signature indisponible");
  const { title, text } = templateInput.parse({ title: data.get("title"), text: data.get("text") });
  const file = data.get("pdf");
  if (file && typeof file !== "string" && file.size > 650000) throw Error("PDF trop volumineux");
  const pdf = file && typeof file !== "string" && file.size ? new Uint8Array(await file.arrayBuffer()) : null;
  const template = { title, text, pdf };
  const { bytes } = await makeAgreementPdf(
    template,
    {
      societe_proprietaire: "Société exemple",
      reference_dataroom: "Dossier de démonstration",
      nom_destinataire: "Prénom Nom",
      email_destinataire: "exemple@example.org",
      date_edition: "01/01/2026",
    },
    [],
  );
  if (persist !== true) return { preview: Buffer.from(bytes).toString("base64") };
  const fingerprint = digest(JSON.stringify([title, text, pdf ? digest(pdf) : ""]));
  const result = await prisma.dataroomAgreementTemplate.create({
    data: { ...template, fingerprint, societyId },
    select: { id: true },
  });
  await createAuditLog({
    ...context,
    action: "CREATE",
    entity: "DataroomAgreementTemplate",
    entityId: result.id,
    details: { fingerprint },
  });
  return { id: result.id };
}

export async function configureAgreement(
  societyId: string,
  dataroomId: string,
  expected: string,
  settings: unknown,
) {
  const context = await authorize(societyId, "write");
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { id: roomId.parse(dataroomId), societyId },
    select: { groups: true, templateKey: true, updatedAt: true, society: { select: { isDemo: true } } },
  });
  if (room.updatedAt.toISOString() !== expected) throw Error("Fiche déjà modifiée");
  const config = settings === null ? null : signatureSettings.parse(settings);
  if (config) {
    if (!providerMode() || room.society.isDemo || !(await checkDataroomSignature(societyId)).allowed)
      throw Error("Signature indisponible");
    await prisma.dataroomAgreementTemplate.findFirstOrThrow({
      where: { societyId, id: config.templateId },
      select: { id: true },
    });
    const allowed = externalGroups(room).map((g) => g.id);
    if (
      config.exceptions.some((id) => !allowed.includes(id)) ||
      !allowed.some((id) => !config.exceptions.includes(id))
    )
      throw Error("Groupes invalides");
  }
  const version = randomUUID();
  const result = await prisma.dataroom.updateMany({
    where: { id: dataroomId, societyId, updatedAt: room.updatedAt },
    data: { ndaDocuSign: config ? { ...config, version } : Prisma.DbNull, invitationsOnly: true },
  });
  if (!result.count) throw Error("Fiche déjà modifiée");
  await createAuditLog({
    ...context,
    action: "UPDATE",
    entity: "Dataroom",
    entityId: dataroomId,
    details: {
      provider: config ? "DOCUSIGN" : "DEFAULT",
      version,
      templateId: config?.templateId,
      exceptions: config?.exceptions,
    },
  });
  revalidatePath("/dataroom/" + dataroomId);
}

export async function recheckAgreement(societyId: string, id: string) {
  await authorize(societyId, "write");
  const row = await prisma.dataroomEnvelope.findFirstOrThrow({
    where: { id: uuid.parse(id), societyId },
    select: proofSummary,
  });
  return (await refreshEnvelope(row)).status;
}

export async function downloadAgreement(
  societyId: string,
  id: string,
  part: "original" | "signed" | "certificate",
) {
  const context = await authorize(societyId, "read");
  z.enum(["original", "signed", "certificate"]).parse(part);
  const proof = await prisma.dataroomEnvelope.findFirstOrThrow({
    where: { id: uuid.parse(id), societyId },
    select: {
      original: true,
      originalHash: true,
      signed: true,
      signedHash: true,
      certificate: true,
      certificateHash: true,
      status: true,
    },
  });
  const data = proof[part];
  if (!data || (part !== "original" && proof.status !== "COMPLETED") || digest(data) !== proof[`${part}Hash`])
    throw Error("Preuve indisponible");
  await createAuditLog({
    ...context,
    action: "EXPORT",
    entity: "DataroomEnvelope",
    entityId: id,
    details: { part },
  });
  return Buffer.from(data).toString("base64");
}
