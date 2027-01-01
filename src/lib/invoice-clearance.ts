import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { tenantSiren } from "./einvoicing-data";

const entity = "InvoicePaymentReviewV1";
const fields = {
  id: true, updatedAt:true, societyId: true, tenantId: true, leaseId: true, invoiceType: true,
  invoiceNumber: true, issueDate: true, dueDate: true, periodStart: true, periodEnd: true,
  totalHT: true, totalVAT: true, totalTTC: true, note: true, status: true,
  society: { select: { name: true, siret: true, vatRegime: true, legalMentions: true } },
  tenant: { select: { id: true, societyId: true, updatedAt: true, deletedAt: true, entityType: true,
    companyName: true, firstName: true, lastName: true, siren: true, siret: true, autoEntrepreneurSiret: true } },
  lease: { select: { tenantId:true, id: true, societyId: true, updatedAt: true, leaseType: true, deletedAt: true } },
  lines: { orderBy: { id: "asc" }, select: { id: true, label: true, totalHT: true, totalTTC: true,
    totalVAT: true, quantity: true, vatRate: true, unitPrice: true } },
} satisfies Prisma.InvoiceSelect;

type Snapshot = Prisma.InvoiceGetPayload<{ select: typeof fields }>;
export const decisionSchema = z.object({
  quality: z.enum(["private","professional"]),
  operation: z.enum(["personal","business"]),
  clause: z.enum(["excluded","standard"]),
  evidence: z.string().trim().min(3).max(64).regex(/^[\p{L}\d ._/-]+$/u),
  verified: z.literal(true),
}).strict();
export type Decision = z.infer<typeof decisionSchema>;
export const HOLD = "Envoi suspendu. Ouvrez la facture et vérifiez le destinataire, l’opération et la clause.";
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

// Les changements techniques (archivage, statut envoyé) ne modifient pas les mentions.
function contentFingerprint(i:Snapshot) {
  return hash({...i,updatedAt:undefined,status:undefined});
}

type Source = Pick<Snapshot,"updatedAt"|"lines"|"society"> & {
  tenant: {updatedAt:Date};
  lease?: {updatedAt:Date}|null;
};
function sourceFingerprint(i: Source) {
  const {name,siret,vatRegime,legalMentions} = i.society;
  return hash([i.updatedAt, i.tenant.updatedAt, i.lease?.updatedAt, name,siret,vatRegime,legalMentions,
    i.lines.map(l=>[l.id,l.label,l.totalHT,l.totalTTC,l.totalVAT,l.quantity,l.vatRate,l.unitPrice]).sort()]);
}

function identity(i: Snapshot) {
  const t = i.tenant;
  if (t.deletedAt || t.societyId !== i.societyId || t.id !== i.tenantId ||
      (i.leaseId && (!i.lease || i.lease.tenantId !== i.tenantId || i.lease.deletedAt || i.lease.societyId !== i.societyId || i.lease.id !== i.leaseId))) return null;
  const digits = (s?:string|null) => s?.replace(/\s/g,"") ?? "";
  if ((digits(t.siren) && digits(t.siren).length !== 9) ||
      [t.siret,t.autoEntrepreneurSiret].some(s => digits(s) && digits(s).length !== 14)) return null;
  if (t.entityType === "PERSONNE_MORALE") {
    if (t.autoEntrepreneurSiret?.trim() || !t.companyName?.trim() || !tenantSiren(t)) return null;
    const id = tenantSiren(t);
    if ([t.siren,t.siret].some(s => s?.trim() && tenantSiren({entityType:t.entityType,siren:s}) !== id)) return null;
    return "professional";
  }
  if (t.entityType !== "PERSONNE_PHYSIQUE" || !t.firstName?.trim() || !t.lastName?.trim()) return null;
  if (t.autoEntrepreneurSiret?.trim()) return tenantSiren(t) && !t.siren?.trim() && !t.siret?.trim() ? "professional" : null;
  return t.siren?.trim() || t.siret?.trim() ? null : "private";
}

function compatible(i: Snapshot, d: Decision) {
  if (identity(i) !== d.quality) return false;
  if (d.quality === "private") return d.operation === "personal" && d.clause === "excluded";
  if (d.operation !== "business") return false;
  if (d.clause === "excluded") return true;
  return !["AVOIR","QUITTANCE","DEPOT_DE_GARANTIE"].includes(i.invoiceType) &&
    !["HABITATION","MEUBLE","ETUDIANT","MOBILITE","COLOCATION"].includes(i.lease?.leaseType ?? "");
}

export async function inspectClearance(societyId: string, id: string, db: Prisma.TransactionClient = prisma) {
  const i = await db.invoice.findFirst({ where: { societyId, id }, select: fields });
  if (!i || !i.invoiceNumber || ["BROUILLON","ANNULEE"].includes(i.status)) return null;
  const fingerprint = contentFingerprint(i);
  const kind = i.lines.length && i.lines.every(l=>l.label.trim()) ? identity(i) : null;
  const exempt = ["QUITTANCE","DEPOT_DE_GARANTIE"].includes(i.invoiceType);
  // Seul le loyer résidentiel simple, sans indice professionnel ni mention libre,
  // peut rester neutre sans attribuer une qualité professionnelle au destinataire.
  const neutral = kind === "private" && i.invoiceType === "APPEL_LOYER" &&
    ["HABITATION","MEUBLE","ETUDIANT","MOBILITE","COLOCATION"].includes(i.lease?.leaseType ?? "") &&
    !i.note?.trim() && !i.society.legalMentions?.trim();
  const last = exempt || neutral ? null : await db.auditLog.findFirst({
    where: { societyId, entity, entityId:id, action:"UPDATE" },
    orderBy: [{ createdAt:"desc" },{ id:"desc" }],
    select: { id:true, userId:true, details:true, createdAt:true },
  });
  const result = z.object({ fingerprint:z.literal(fingerprint), decision:decisionSchema }).safeParse(last?.details);
  const decision = result.success && last?.userId && kind && compatible(i,result.data.decision) ? result.data.decision : null;
  const mode = exempt || neutral || decision?.quality === "private" ? "none" as const :
    decision?.clause === "standard" ? "professional" as const : decision ? "excluded" as const : undefined;
  return {
    fingerprint, version:hash([fingerprint,last?.id ?? null]), kind, mode,
    required: !exempt && !neutral, approvedAt:decision ? last?.createdAt.toISOString() : undefined,
    decision, source:sourceFingerprint(i),
  };
}

export async function recordClearance(societyId: string, id: string, actor: string, version: string, input: unknown) {
  const parsed = decisionSchema.nullable().safeParse(input);
  if (!parsed.success || !actor) return false;
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE "societyId"=${societyId} AND id=${id} FOR UPDATE`;
    const state = await inspectClearance(societyId,id,tx);
    if (!state?.required || !state.kind || state.version !== version) return false;
    const invoice = await tx.invoice.findFirst({where:{id,societyId},select:fields});
    if (!invoice || contentFingerprint(invoice)!==state.fingerprint || (parsed.data ? !compatible(invoice,parsed.data) : !state.decision)) return false;
    await tx.auditLog.create({data:{societyId, userId:actor, entity, entityId:id, action:"UPDATE",
      details:{fingerprint:state.fingerprint,decision:parsed.data}}});
    return true;
  },{isolationLevel:"Serializable"});
}

export function matchesInvoice(state:{source:string},invoice:Source) {
  return state.source === sourceFingerprint(invoice);
}

export async function emissionClearance(societyId: string, id: string, version?: string,
  source?: Source) {
  const state = await inspectClearance(societyId,id);
  if (!state?.mode || (version !== undefined && state.version !== version)) return null;
  if (source && !matchesInvoice(state,source)) return null;
  return {version:state.version,mode:state.mode,required:state.required};
}
