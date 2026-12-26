type Metadata = { bankRestricted?: boolean; fileName?: string | null; category?: string | null; storagePath?: string | null; aiSummary?: string | null; aiTags?: string[]; userTags?: string[] };
export const bankMetadata = { bankRestricted: true, fileName: true, category: true, storagePath: true, aiSummary: true, aiTags: true, userTags: true } as const;

function sensitive(meta?: Metadata | null) {
  if (!meta) return false;
  if (meta.bankRestricted) return true;
  if ([meta.fileName, meta.storagePath].some(value => /\.xml$/i.test(value ?? ""))) return true;
  const text = [meta.fileName, meta.category, meta.storagePath, ...(meta.aiTags ?? []), ...(meta.userTags ?? [])]
    .join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return /(?:relevé d.identité bancaire|coordonnées bancaires|relevé de compte bancaire)/i.test(meta.aiSummary ?? "") || /(?:^| )(?:sepa|pain 001|r ?i ?b|mouvements? bancaires?|iban|banque|releves? (?:de compte|bancaires?)|coordonnees bancaires|justificatif bancaire|releve d identite bancaire|bank statement)(?: |$|[0-9])/.test(text);
}

export function isBankDocument(doc: Metadata & { parentDocument?: (Metadata & { versions?: Metadata[] }) | null; versions?: Metadata[] }) {
  return sensitive(doc) || sensitive(doc.parentDocument) || !!doc.parentDocument?.versions?.some(sensitive) || !!doc.versions?.some(sensitive);
}

export const bankRelations = {
  parentDocument: { select: { ...bankMetadata, versions: { select: bankMetadata } } },
  versions: { select: bankMetadata },
} as const;

export const bankSelection = { ...bankMetadata, ...bankRelations } as const;
