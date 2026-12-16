/**
 * Réception automatique des factures fournisseurs par courriel (webhook Resend
 * `email.received`) — règles communes (audit Codex du 16/12/2026, A224 à A227).
 *
 * - A224 : une pièce jointe s'identifie par l'identifiant que Resend lui donne
 *   (`attachments[].id` du webhook, repris par l'API des pièces jointes), jamais
 *   par son nom : deux « facture.pdf » dans un même courriel sont deux pièces.
 *   Le chemin de stockage et la référence de la facture en dérivent : uniques
 *   par pièce et stables (une reprise retombe sur le même chemin).
 * - A226 : la boîte configurée est cherchée parmi TOUS les destinataires
 *   (to, cc, bcc et en-têtes Delivered-To / X-Original-To quand ils sont fournis).
 * - A227 : une pièce sans nom reçoit « piece-jointe-<n>.pdf » (n = rang dans le
 *   courriel, à partir de 1) ; un PDF est reconnu par son type MIME ou, pour un
 *   type générique, par ses premiers octets « %PDF ».
 */

/** Pièce jointe telle que décrite dans le webhook `email.received` (SDK resend 6.x). */
export type InboundAttachmentMeta = {
  id?: string | null;
  filename?: string | null;
  content_type?: string | null;
  content_disposition?: string | null;
  content_id?: string | null;
};

/** Pièce jointe renvoyée par l'API `emails.receiving.attachments` (avec lien de téléchargement). */
export type DownloadableAttachment = {
  id?: string | null;
  filename?: string | null;
  content_type?: string | null;
  content_id?: string | null;
  download_url?: string | null;
};

export type InboundRecipientsInput = {
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  headers?: Record<string, unknown> | null;
};

/** En-têtes qui portent l'adresse de remise effective (transferts, listes). */
const DELIVERY_HEADERS = ["delivered-to", "x-original-to", "x-forwarded-to", "envelope-to"];

/** Adresse électronique d'un champ « Nom <adresse> » ou d'une adresse nue. */
export function extractEmailAddress(field: string): string {
  const match = field.match(/<([^>]+)>/);
  return (match ? match[1] : field).trim();
}

function toList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") return value.split(",");
  return [];
}

/**
 * Adresses candidates (en minuscules, sans doublon) dans l'ordre to, cc, bcc,
 * puis en-têtes de remise. Les adresses des boîtes sont créées en minuscules.
 */
export function collectInboundRecipients(input: InboundRecipientsInput): string[] {
  const raw = [...toList(input.to), ...toList(input.cc), ...toList(input.bcc)];
  const headers = input.headers ?? {};
  for (const [name, value] of Object.entries(headers)) {
    if (DELIVERY_HEADERS.includes(name.toLowerCase())) raw.push(...toList(value));
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const field of raw) {
    const email = extractEmailAddress(field).toLowerCase();
    if (!email || !email.includes("@") || seen.has(email)) continue;
    seen.add(email);
    result.push(email);
  }
  return result;
}

function normalizedMime(contentType: string | null | undefined): string {
  return (contentType ?? "").split(";")[0].trim().toLowerCase();
}

/** Type MIME d'un PDF (`application/pdf`, `application/x-pdf`…). */
export function isPdfMime(contentType: string | null | undefined): boolean {
  const mime = normalizedMime(contentType);
  return mime === "application/pdf" || mime === "application/x-pdf" || mime === "application/acrobat";
}

/** Types génériques sous lesquels des messageries envoient des PDF. */
const GENERIC_MIMES = new Set(["", "application/octet-stream", "binary/octet-stream", "application/unknown", "application/force-download"]);

/**
 * Pièce à examiner : type PDF, nom en .pdf, ou type générique (le contenu
 * tranchera). Les images insérées dans le corps (logos, signatures) sont écartées.
 */
export function isPdfCandidate(meta: InboundAttachmentMeta): boolean {
  if (isPdfMime(meta.content_type)) return true;
  if (meta.filename && /\.pdf$/i.test(meta.filename.trim())) return true;
  return GENERIC_MIMES.has(normalizedMime(meta.content_type));
}

/** Le contenu commence-t-il par la signature PDF « %PDF » (après d'éventuels octets parasites) ? */
export function isPdfBuffer(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 1024).toString("latin1");
  return head.includes("%PDF-");
}

/** Une pièce est un PDF si son type MIME le dit ou si ses premiers octets le prouvent. */
export function isPdfAttachment(meta: InboundAttachmentMeta, content: Buffer): boolean {
  return isPdfMime(meta.content_type) || isPdfBuffer(content);
}

/** Nom affiché : celui du courriel, sinon « piece-jointe-<n>.pdf » ; extension .pdf ajoutée si absente. */
export function inboundAttachmentFileName(meta: InboundAttachmentMeta, position: number): string {
  const name = typeof meta.filename === "string" ? meta.filename.trim() : "";
  if (!name) return `piece-jointe-${position}.pdf`;
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

/** Clé stable d'une pièce dans son courriel : identifiant Resend, sinon Content-ID, sinon rang. */
export function inboundAttachmentKey(meta: InboundAttachmentMeta, position: number): string {
  const id = typeof meta.id === "string" ? meta.id.trim() : "";
  if (id) return id;
  const contentId = typeof meta.content_id === "string" ? meta.content_id.replace(/[<>]/g, "").trim() : "";
  if (contentId) return `cid-${contentId}`;
  return `rang-${position}`;
}

/** La pièce téléchargeable qui correspond à la pièce du webhook : par identifiant, puis Content-ID. Jamais par nom. */
export function findDownloadableAttachment(
  meta: InboundAttachmentMeta,
  list: DownloadableAttachment[],
): DownloadableAttachment | null {
  if (meta.id) {
    const byId = list.find((item) => item.id === meta.id);
    if (byId) return byId;
  }
  if (meta.content_id) {
    const byContentId = list.find((item) => item.content_id && item.content_id === meta.content_id);
    if (byContentId) return byContentId;
  }
  return null;
}

function safePart(value: string, max: number): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, max);
}

/** Référence interne de la facture (format historique conservé : FINV-EMAIL-<courriel>-<pièce>). */
export function inboundInvoiceReference(emailId: string, attachmentKey: string): string {
  const part = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  return ["FINV-EMAIL", part(emailId), part(attachmentKey)].join("-");
}

/** Chemin de stockage unique par pièce et stable d'une tentative à l'autre. */
export function inboundStoragePath(societyId: string, emailId: string, attachmentKey: string, fileName: string): string {
  return `documents/${societyId}/supplier-invoices/email/${safePart(emailId, 80)}/${safePart(attachmentKey, 80)}_${safePart(fileName, 120)}`;
}
