import { z } from "zod";
import { prisma } from "@/lib/prisma";

export const preferencesSchema = z
  .object({
    monthlyQuota: z.number().int().positive().max(1_000_000).nullable(),
    unitCents: z.number().int().nonnegative().max(1_000_000).nullable(),
    monthlyBudgetCents: z.number().int().nonnegative().max(1_000_000_000).nullable(),
  })
  .refine((row) => row.monthlyBudgetCents === null || row.unitCents !== null);

export function parseLimit(value: FormDataEntryValue | null, money = false) {
  if (typeof value !== "string") return NaN;
  const raw = value.trim().replace(",", ".");
  if (!raw) return null;
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw) || (!money && raw.includes("."))) return NaN;
  return money ? Math.round(Number(raw) * 100) : Number(raw);
}

export const signatureFilters = {
  all: "Toutes",
  waiting: "En attente",
  signed: "Signées",
  stopped: "Interrompues",
  review: "À vérifier",
} as const;
export const signatureOrigins = {
  all: "Tous les circuits",
  document: "Documents · DocuSign",
  agreement: "Confidentialité · DocuSign",
  simple: "Confidentialité · Code e-mail",
} as const;
export type SignatureOrigin = keyof typeof signatureOrigins;
export type Filter = keyof typeof signatureFilters;

type Budget = z.infer<typeof preferencesSchema>;
export function usageEstimate(envelopes: number, config: Budget | null) {
  const cost = config?.unitCents == null ? null : envelopes * config.unitCents;
  return {
    cost,
    quotaHit: config?.monthlyQuota != null && envelopes >= config.monthlyQuota,
    budgetHit: config?.monthlyBudgetCents != null && cost != null && cost >= config.monthlyBudgetCents,
  };
}

export function usagePeriod(month?: string, now = new Date()) {
  const period = month && /^20\d\d-(0[1-9]|1[0-2])$/.test(month) ? month : now.toISOString().slice(0, 7);
  const from = new Date(period + "-01T00:00:00.000Z");
  const until = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  return { period, from, until };
}

export type CenterLine = {
  id: string;
  origin: "document" | "agreement" | "simple";
  title: string;
  kind: string;
  signer: string;
  status: string;
  created: Date;
  target: string | null;
  bucket: Exclude<Filter, "all">;
};

// Les mêmes filtres de société et d’habilitation s’appliquent aux compteurs et à chaque source du journal.
// Aucun PDF, lien d’invitation, jeton OAuth, adresse ni identifiant distant ne sort de la requête.
export async function centerData(
  societyId: string,
  leases: boolean,
  month: string | undefined,
  filter: Filter,
  page: number,
  admin: boolean,
  origin: SignatureOrigin = "all",
) {
  const { period, from, until } = usagePeriod(month);
  const createdAt = { gte: from, lt: until };
  const [lines, documents, agreements, simple, settings, society] = await Promise.all([
    prisma.$queryRaw<CenterLine[]>`
      WITH lines AS (
        SELECT s.id, 'document' AS origin, s."documentName" AS title, s."documentType"::text AS kind,
               s."signerName" AS signer, s.status::text AS status, s."createdAt" AS created, l.id AS target,
               s."signedDocumentError" IS NOT NULL OR s."statusCheckFailures" >= 6 AS issue
        FROM "SignatureRequest" s LEFT JOIN "Lease" l ON l.id=s."leaseId" AND l."societyId"=s."societyId" AND l."deletedAt" IS NULL
        WHERE s."societyId"=${societyId} AND s."createdAt">=${from} AND s."createdAt"<${until}
          AND (${leases}::boolean OR (s."leaseId" IS NULL AND s."documentType" NOT IN ('BAIL','ETAT_DES_LIEUX')))
        UNION ALL
        SELECT e.id, 'agreement', e.title, 'NDA', e.signer, e.status, e."createdAt", r.id, e."integrityValid" IS FALSE
        FROM "DataroomEnvelope" e LEFT JOIN "Dataroom" r ON r.id=e."dataroomId" AND r."societyId"=e."societyId"
        WHERE e."societyId"=${societyId} AND e."createdAt">=${from} AND e."createdAt"<${until}
        UNION ALL
        SELECT a.id, 'simple', r.name, 'NDA', a.signer, 'COMPLETED', a."signedAt", r.id, false
        FROM "DataroomSignature" a JOIN "Dataroom" r ON r.id=a."dataroomId"
        WHERE r."societyId"=${societyId} AND a."signedAt">=${from} AND a."signedAt"<${until}
      ), classified AS (
        SELECT *, CASE WHEN issue THEN 'review' WHEN status='COMPLETED' THEN 'signed'
          WHEN status IN ('SENT','DELIVERED','CREATING') THEN 'waiting'
          WHEN status IN ('VOIDED','DECLINED','FAILED') THEN 'stopped' ELSE 'review' END AS bucket FROM lines
      )
      SELECT id,origin,title,kind,signer,status,created,target,bucket FROM classified
      WHERE (${filter}::text = 'all' OR bucket = ${filter}::text)
      AND (${origin}::text = 'all' OR origin = ${origin}::text)
      ORDER BY created DESC,origin ASC,id ASC LIMIT 26 OFFSET ${page * 25}
    `,
    prisma.signatureRequest.count({
      where: {
        societyId,
        createdAt,
        envelopeId: { not: null },
        ...(!leases ? { leaseId: null, documentType: { notIn: ["BAIL", "ETAT_DES_LIEUX"] } } : {}),
      },
    }),
    prisma.dataroomEnvelope.count({ where: { societyId, createdAt, envelopeId: { not: null } } }),
    prisma.dataroomSignature.count({ where: { room: { societyId }, signedAt: createdAt } }),
    admin
      ? prisma.signatureWorkspace.findUnique({
          where: { societyId },
          select: {
            monthlyQuota: true,
            unitCents: true,
            monthlyBudgetCents: true,
            accountLabel: true,
            provider: true,
            linkedAt: true,
          },
        })
      : null,
    prisma.society.findUniqueOrThrow({
      where: { id: societyId },
      select: { name: true, isActive: true, isDemo: true },
    }),
  ]);
  return {
    lines: lines.slice(0, 25),
    more: lines.length > 25,
    period,
    documents,
    agreements,
    simple,
    settings,
    society,
  };
}
