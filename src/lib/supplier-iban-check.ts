import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encryption";
import { escapeLikeWildcards } from "@/lib/prisma-like";

/**
 * Contrôle « changement de RIB » des factures fournisseurs.
 *
 * Fraude courante : une fausse facture (ou une vraie, modifiée) reçue par
 * courriel porte l'IBAN du fraudeur ; l'IA l'extrait et le virement SEPA part.
 * On compare l'IBAN de la facture à ceux des factures déjà validées ou payées
 * du même fournisseur (même SIRET, sinon même nom) dans la société :
 *  - MATCH : IBAN déjà connu ;
 *  - NEW : premier IBAN connu pour ce fournisseur (rien à comparer) ;
 *  - MISMATCH : IBAN différent de ceux connus → alerte, et virement (SEPA,
 *    Qonto) bloqué tant qu'un utilisateur n'a pas confirmé l'avoir vérifié
 *    auprès du fournisseur par un autre canal.
 * La confirmation est liée à l'IBAN (empreinte) : un nouvel IBAN la périme.
 * Stockée dans `aiRawMetadata.ibanCheck` (pas de changement de schéma).
 */

export type SupplierIbanCheckStatus = "NONE" | "NEW" | "MATCH" | "MISMATCH";

export type SupplierIbanCheck = {
  status: SupplierIbanCheckStatus;
  currentMasked: string | null;
  knownMasked: string[];
  acknowledged: boolean;
};

export const IBAN_MISMATCH_ERROR =
  "L'IBAN de cette facture diffère de celui des factures précédentes de ce fournisseur. Vérifiez-le auprès du fournisseur (par téléphone, à un numéro déjà connu) puis confirmez-le sur la fiche de la facture avant tout virement.";

export function normalizeIban(iban: string): string {
  return iban.replace(/\s+/g, "").toUpperCase();
}

export function maskIban(iban: string): string {
  const normalized = normalizeIban(iban);
  if (normalized.length <= 8) return "••••";
  return `${normalized.slice(0, 4)} •••• ${normalized.slice(-4)}`;
}

export function ibanFingerprint(invoiceId: string, iban: string): string {
  return createHash("sha256").update(`${invoiceId}:${normalizeIban(iban)}`).digest("hex");
}

function safeDecrypt(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return normalizeIban(decrypt(value));
  } catch {
    return null;
  }
}

type AckMetadata = { ibanCheck?: { acknowledgedFingerprint?: string } };

function readAcknowledgedFingerprint(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const fingerprint = (metadata as AckMetadata).ibanCheck?.acknowledgedFingerprint;
  return typeof fingerprint === "string" ? fingerprint : null;
}

/** Compare l'IBAN d'une facture fournisseur à ceux connus pour le même fournisseur. */
export async function checkSupplierInvoiceIban(societyId: string, invoiceId: string): Promise<SupplierIbanCheck> {
  const invoice = await prisma.supplierInvoice.findFirst({
    where: { id: invoiceId, societyId },
    select: {
      id: true,
      supplierIbanEncrypted: true,
      supplierSiret: true,
      supplierName: true,
      aiRawMetadata: true,
    },
  });
  const current = safeDecrypt(invoice?.supplierIbanEncrypted);
  if (!invoice || !current) return { status: "NONE", currentMasked: null, knownMasked: [], acknowledged: false };

  const siret = invoice.supplierSiret?.replace(/\D/g, "") || null;
  const name = invoice.supplierName?.trim() || null;
  if (!siret && !name) {
    return { status: "NEW", currentMasked: maskIban(current), knownMasked: [], acknowledged: false };
  }

  const previous = await prisma.supplierInvoice.findMany({
    where: {
      societyId,
      id: { not: invoice.id },
      status: { in: ["VALIDATED", "PAID"] },
      supplierIbanEncrypted: { not: null },
      ...(siret
        ? { supplierSiret: { contains: siret.slice(0, 9) } }
        : { supplierName: { equals: escapeLikeWildcards(name!), mode: "insensitive" as const } }),
    },
    select: { supplierIbanEncrypted: true, supplierSiret: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const known = new Set<string>();
  for (const row of previous) {
    // SIRET : même entreprise (SIREN, 9 premiers chiffres) — les espaces sont ignorés.
    if (siret && row.supplierSiret?.replace(/\D/g, "").slice(0, 9) !== siret.slice(0, 9)) continue;
    const iban = safeDecrypt(row.supplierIbanEncrypted);
    if (iban) known.add(iban);
  }

  const knownMasked = [...known].map(maskIban);
  const acknowledged = readAcknowledgedFingerprint(invoice.aiRawMetadata) === ibanFingerprint(invoice.id, current);
  if (known.size === 0) return { status: "NEW", currentMasked: maskIban(current), knownMasked, acknowledged };
  if (known.has(current)) return { status: "MATCH", currentMasked: maskIban(current), knownMasked, acknowledged };
  return { status: "MISMATCH", currentMasked: maskIban(current), knownMasked, acknowledged };
}

/** Virement autorisé ? Refusé seulement pour un IBAN différent non confirmé. */
export async function assertSupplierIbanCleared(societyId: string, invoiceId: string): Promise<string | null> {
  const check = await checkSupplierInvoiceIban(societyId, invoiceId);
  if (check.status === "MISMATCH" && !check.acknowledged) return IBAN_MISMATCH_ERROR;
  return null;
}

/**
 * Enregistre la confirmation de l'IBAN courant (métadonnées de la facture).
 * Fonction interne : l'appelant contrôle l'accès à la société.
 */
export async function acknowledgeSupplierInvoiceIban(
  societyId: string,
  invoiceId: string,
  userId: string,
  expectedCipher?: string
): Promise<boolean> {
  const invoice = await prisma.supplierInvoice.findFirst({
    where: { id: invoiceId, societyId },
    select: { id: true, supplierIbanEncrypted: true, aiRawMetadata: true },
  });
  const current = safeDecrypt(invoice?.supplierIbanEncrypted);
  if (!invoice || !current || (expectedCipher !== undefined && expectedCipher !== invoice.supplierIbanEncrypted)) return false;
  const base =
    invoice.aiRawMetadata && typeof invoice.aiRawMetadata === "object" && !Array.isArray(invoice.aiRawMetadata)
      ? (invoice.aiRawMetadata as Record<string, unknown>)
      : {};
  const { count } = await prisma.supplierInvoice.updateMany({
    where: { id: invoice.id, societyId, ...(expectedCipher ? { pendingBankRequestId: null } : {}), supplierIbanEncrypted: invoice.supplierIbanEncrypted },
    data: {
      aiRawMetadata: {
        ...base,
        ibanCheck: {
          acknowledgedFingerprint: ibanFingerprint(invoice.id, current),
          acknowledgedBy: userId,
          acknowledgedAt: new Date().toISOString(),
        },
      },
    },
  });
  return count === 1;
}
