import { payerSchema } from "./vat";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { generateLetterSchema } from "@/validations/letter-template";
import { BUILTIN_TEMPLATES, interpolateTemplate } from "@/lib/letter-templates";
import { loadLetterRecipientData } from "@/lib/letter-recipient-data";
import { buildRecipientValues } from "@/lib/letter-recipient-values";
import { generateLetterPdf } from "@/lib/letter-pdf";
import { formatDateFr, toParisDay } from "@/lib/paris-date";
import {
  buildRevisionLetterDataWithLogo,
  loadRevisionLetterRecord,
} from "@/lib/revision-letter-server";
import { renderRevisionLetterPdf } from "@/lib/revision-letter-pdf";
import { resolveIndexationRegime } from "@/lib/rent-revision-proposal";
import { registeredReason, type PostalSource } from "./rules";
import { decouperAdresse } from "./adresse-postale";
import {
  configMySendingBox,
  MySendingBoxError,
  prixClientCentimes,
  tarifPostal,
  validerAdresse,
} from "./mysendingbox-client";

export const postalInput = z.object({
  payer: payerSchema.optional(),
  source: z.union([
    z.object({ revisionId: z.string().cuid() }).strict(),
    generateLetterSchema.required({ tenantId: true }),
  ]),
  mode: z.enum(["LRAR", "ECOPLI"]),
});
export const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");

function address(name = "", raw = "") {
  const a = decouperAdresse(
    name,
    raw.trim().replace(/,? +(?=\d{5}\s+\D)/, "\n"),
  );
  if (!/^france$/i.test(a.address_country))
    throw new MySendingBoxError(
      "Adresse française attendue, avec code postal et ville.",
    );
  return validerAdresse(a);
}

export async function revisionForPost(societyId: string, id: string) {
  const r = await loadRevisionLetterRecord(societyId, id);
  if (
    !r ||
    r.notifiedAt ||
    !["PROPOSEE", "VALIDEE"].includes(r.status) ||
    resolveIndexationRegime(r.lease) !== "REVISION_TRIENNALE" ||
    !(await prisma.lease.findFirst({
      where: {
        societyId,
        id: r.leaseId,
        ...(r.status === "PROPOSEE" ? { currentRentHT: r.previousRentHT } : {}),
        tenant: { societyId, deletedAt: null },
      },
      select: { id: true },
    }))
  )
    throw new MySendingBoxError(
      "Demande triennale indisponible ou à recalculer.",
    );
  return r;
}

async function documentFor(societyId: string, source: PostalSource, now: Date) {
  if ("revisionId" in source) {
    const r = await revisionForPost(societyId, source.revisionId);
    const data = await buildRevisionLetterDataWithLogo(r, now, "demande");
    return {
      tenantId: r.lease.tenantId,
      leaseId: r.leaseId,
      source: "revision/" + r.id,
      snapshot: data,
      pdf: await renderRevisionLetterPdf(data),
    };
  }
  const template = BUILTIN_TEMPLATES.find((t) => t.id === source.templateId);
  if (!template) throw new MySendingBoxError("Modèle inconnu.");
  return {
    tenantId: source.tenantId,
    leaseId: source.leaseId,
    source: template.id,
    template,
  };
}

export async function prepare(
  societyId: string,
  input: z.infer<typeof postalInput>,
  annex?: File,
) {
  const { mode, source } = input;
  const { environment } = configMySendingBox();
  if (registeredReason(source) && mode !== "LRAR")
    throw new MySendingBoxError("Recommandé avec AR requis pour ce pli.");
  const now = toParisDay(new Date());
  const doc = await documentFor(societyId, source, now);
  const target = await loadLetterRecipientData(societyId, doc);
  if (
    !target.ok ||
    !doc.tenantId ||
    !(await prisma.tenant.findFirst({
      where: { id: doc.tenantId, societyId, deletedAt: null },
      select: { id: true },
    }))
  )
    throw new MySendingBoxError("Locataire ou bail introuvable.");
  const d = target.data;
  const addresses = {
    from: address(d.societyName, d.societyAddress),
    to: address(d.tenantName, d.tenantAddress),
  };
  let pdf = doc.pdf;
  let content = JSON.stringify(doc.snapshot);
  if (doc.template && "values" in source) {
    const t = doc.template;
    const { values, missing } = buildRecipientValues(
      source.values,
      t.variables,
      d,
      { bodyHtml: t.bodyHtml, today: formatDateFr(now) },
    );
    const field = t.variables.find((v) => v.required && !values[v.key]?.trim());
    if (missing.length || field)
      throw new MySendingBoxError(
        "Champ requis : " + (field?.label ?? missing[0]),
      );
    if (t.id.startsWith("conge_bailleur_")) {
      if (!["HABITATION", "MEUBLE", "COLOCATION"].includes(d.leaseType ?? ""))
        throw new MySendingBoxError(
          "Vérifiez le régime du bail avant de donner congé.",
        );
      const lease = await prisma.lease.findFirst({
        where: {
          id: target.leaseId ?? "",
          societyId,
          tenantId: doc.tenantId,
          deletedAt: null,
          status: "EN_COURS",
        },
        select: { isFurnished: true },
      });
      if (!lease) throw new MySendingBoxError("Bail en cours requis.");
      const furnished = d.leaseType === "MEUBLE" || lease.isFurnished;
      if (furnished && t.id === "conge_bailleur_vente")
        throw new MySendingBoxError(
          "Ce modèle de vente vise uniquement le logement vide. Utilisez un courrier adapté au meublé.",
        );
      if (!furnished && !annex)
        throw new MySendingBoxError("Joignez la notice d’information en PDF.");
    }
    if (
      t.id === "renouvellement_bail" &&
      values.NOUVEAU_LOYER?.trim() &&
      !annex
    )
      throw new MySendingBoxError(
        "Joignez les références et les mentions applicables à la réévaluation.",
      );
    for (const variable of t.variables) values[variable.key] ??= "";
    const options = {
      senderName: d.societyName,
      senderAddress: d.societyAddress,
      recipientName: d.tenantName!,
      recipientAddress: d.tenantAddress!,
      date: values.DATE ?? formatDateFr(now),
      lieu: values.LIEU ?? "",
      subject: t.subject,
      bodyHtml: interpolateTemplate(t.bodyHtml, values),
      societyName: d.societyName,
      societySiret: d.societySiret,
    };
    content = JSON.stringify(options);
    pdf = await generateLetterPdf(options);
  }
  if (!pdf) throw new MySendingBoxError("Document indisponible.");
  const letter = await PDFDocument.load(pdf);
  if (annex) {
    if (annex.size > 3_000_000)
      throw new MySendingBoxError("Annexe limitée à 3 Mo.");
    const bytes = Buffer.from(await annex.arrayBuffer());
    const extra = await PDFDocument.load(bytes);
    if (!extra.getPageCount() || extra.getPageCount() > 80)
      throw new MySendingBoxError("Annexe de 1 à 80 pages attendue.");
    for (const page of await letter.copyPages(extra, extra.getPageIndices()))
      letter.addPage(page);
    pdf = Buffer.from(await letter.save());
    content += digest(bytes);
  }
  const pages = letter.getPageCount();
  if (pages > 90 || pdf.length > 4_000_000)
    throw new MySendingBoxError("Pli limité à 90 pages et 4 Mo.");
  const id = digest(
    JSON.stringify([
      environment,
      societyId,
      doc.source,
      doc.tenantId,
      target.leaseId,
      addresses,
      content,
    ]),
  );
  const quotedCents = prixClientCentimes(
    await tarifPostal(mode, pages, addresses.to.address_country),
  );
  return {
    id,
    environment,
    societyId,
    source: doc.source,
    tenantId: doc.tenantId,
    recipient: d.tenantName!,
    addresses,
    mode,
    quotedCents,
    pdf: new Uint8Array(pdf),
    pages,
  };
}
