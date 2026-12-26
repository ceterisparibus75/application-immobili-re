import { z } from "zod";
import { canList } from "./dataroom-policy";
import { bankMetadata, bankRelations, isBankDocument } from "./bank-document";

export const stages = ["Découverte", "Confidentialité", "Intérêt", "Offre", "Audit", "Exclusivité", "Signature"];
export const modes = ["HIDDEN", "CARD", "PAGE", "DOWNLOAD"] as const;
export type Mode = (typeof modes)[number];
export const labels: Record<Mode, string> = {
  HIDDEN: "Aucun accès",
  CARD: "Fiche seule",
  PAGE: "Pages protégées",
  DOWNLOAD: "Téléchargement",
};
const stage = z.number().int().min(1).max(7);
const id = z.string().min(1).max(160);
const unit = z.number().min(0).max(1);
export const mask = z
  .object({ page: z.number().int().min(1).max(1000), x: unit, y: unit, w: unit.positive(), h: unit.positive() })
  .strict()
  .refine((m) => m.x + m.w <= 1.000001 && m.y + m.h <= 1.000001);
export type Mask = z.infer<typeof mask>;
export const visionRules = z
  .object({
    revision: z.string().max(64),
    review: z.boolean(),
    stages: z.array(z.object({ invite: id, stage })).max(5000),
    grants: z
      .array(
        z.object({
          scope: z.enum(["folder", "piece"]),
          key: z.string().max(260),
          audience: z.enum(["group", "invite", "public"]),
          target: z.string().max(160),
          mode: z.enum(modes),
        }),
      )
      .max(5000),
  })
  .strict();
export type Rules = z.infer<typeof visionRules>;
export type Grant = Rules["grants"][number];
export const blankRules: Rules = { revision: "", review: false, grants: [], stages: [] };
export const publication = z
  .object({
    versionId: id,
    versionNumber: z.number().int().positive(),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    title: z.string().trim().min(1).max(255),
    masks: z.array(mask).max(300),
    stage,
    mode: z.enum(modes),
    signedOffAt: z.string().datetime(),
    revision: id,
  })
  .strict();
export type Publication = z.infer<typeof publication>;

const versionFields = {
  ...bankMetadata,
  id: true,
  societyId: true,
  deletedAt: true,
  versionNumber: true,
  fileSize: true,
  mimeType: true,
  expiresAt: true,
} as const;
export const visionSelect = {
  ...bankRelations,
  ...versionFields,
  description: true,
  versions: { select: versionFields },
} as const;
type File = {
  id: string;
  societyId: string;
  deletedAt: Date | null;
  versionNumber: number;
  fileName: string;
  fileSize: number | null;
  mimeType: string | null;
  category: string | null;
  storagePath: string | null;
  expiresAt: Date | null;
};
type Item = {
  id: string;
  section: string | null;
  accessLevel: string;
  visibleToGroups?: unknown;
  allowDownload: boolean | null;
  vision?: unknown;
  document: File & { description: string | null; versions: File[] };
};
type RuleRoom<T extends Item> = {
  societyId: string;
  allowDownload: boolean;
  visionRules?: unknown;
  documents: T[];
};
export function renderable(file: Pick<File, "fileSize" | "mimeType">) {
  return (
    !!file.fileSize &&
    file.fileSize > 0 &&
    file.fileSize <= 15000000 &&
    ["application/pdf", "image/png", "image/jpeg"].includes(file.mimeType ?? "")
  );
}
export function normalizedFolder(name: string | null) {
  return (name ?? "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
}
export function resolveMode(
  rules: Rules,
  folder: string | null,
  piece: string,
  group?: string,
  invitation?: string,
) {
  const section = normalizedFolder(folder);
  let mode: Mode | undefined;
  let score = -1;
  for (const grant of rules.grants) {
    if (
      grant.audience === "public"
        ? !!group || !!invitation
        : grant.target !== (grant.audience === "invite" ? invitation : group)
    )
      continue;
    if (
      grant.scope === "piece"
        ? grant.key !== piece
        : grant.key !== "" && !(section === grant.key || section.startsWith(grant.key + "/"))
    )
      continue;
    const rank = (grant.scope === "piece" ? 1000 : grant.key.length) * 2 + Number(grant.audience === "invite");
    if (rank > score || (rank === score && mode && modes.indexOf(grant.mode) < modes.indexOf(mode))) {
      mode = grant.mode;
      score = rank;
    }
  }
  return mode;
}

/** One source of truth for the guest list, preview, downloads and derived exports.
 * No rule can lift the room or document download ceiling, or reveal a hidden item.
 * A missing version / malformed rule must never fall back to the GED original. */
export function visiblePieces<T extends Item>(
  room: RuleRoom<T>,
  group?: { id: string; permission: string } | null,
  invite?: { id: string } | null,
) {
  const config = visionRules.safeParse(room.visionRules ?? blankRules);
  const settings = config.data;
  const level = settings?.stages.find((x) => x.invite === invite?.id)?.stage ?? 1;
  return room.documents.flatMap((dd) => {
    const d = dd.document;
    if (
      !settings ||
      (!!invite && !group) ||
      !canList(dd, group?.id) ||
      d.deletedAt ||
      d.societyId !== room.societyId ||
      isBankDocument(d)
    )
      return [];
    const p = dd.vision == null ? null : publication.safeParse(dd.vision).data;
    if (p === undefined || (!p && settings.review) || (p && p.stage > level)) return [];
    const source = !p || p.versionId === d.id ? d : d.versions.find((v) => v.id === p.versionId);
    if (
      !source ||
      source.deletedAt ||
      source.societyId !== room.societyId ||
      (p && (source.versionNumber !== p.versionNumber || (source.expiresAt && +source.expiresAt <= Date.now())))
    )
      return [];
    const override = resolveMode(settings, dd.section, dd.id, group?.id, invite?.id);
    const mayDownload =
      room.allowDownload === true &&
      dd.allowDownload !== false &&
      (!group || group.permission === "VIEW_DOWNLOAD");
    const requested = override ?? p?.mode ?? (mayDownload ? "DOWNLOAD" : "CARD");
    if (requested === "HIDDEN" || p?.mode === "HIDDEN") return [];
    // Only an explicit PAGE/ DOWNLOAD rule may open a page in read-only groups.
    const mode = p && modes.indexOf(p.mode) < modes.indexOf(requested) ? p.mode : requested;
    const masks = p?.masks ?? [];
    const download = mode === "DOWNLOAD" && mayDownload && !masks.length;
    const previewEnabled = (mode === "PAGE" || (mode === "DOWNLOAD" && !!(override || p))) && renderable(source);
    const rights = { download, previewEnabled, masks, digest: p?.digest ?? null, controlled: !!p || !!override };
    const document = p
      ? {
          ...d,
          fileName: p.title,
          description: null,
          storagePath: source.storagePath,
          fileSize: source.fileSize,
          mimeType: source.mimeType,
          versionNumber: source.versionNumber,
        }
      : d;
    return [{ ...dd, document, rights }];
  });
}

export function inspection(file: {
  fileName: string;
  fullText: string | null;
  mimeType: string | null;
  expiresAt: Date | null;
}) {
  const text = [file.fileName, file.fullText].join(" ");
  const warnings: string[] = [];
  if (!file.fullText?.trim()) warnings.push("Texte non indexé. Relire le contenu visuellement.");
  if (/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b|\bIBAN\b/i.test(text))
    warnings.push("Coordonnées bancaires possibles");
  if (/[^\s@]+@[^\s@]+\.[a-z]+|(?:\+33|0)[1-9](?:[ .-]?\d{2}){4}/i.test(text))
    warnings.push("Adresse ou téléphone détecté");
  if (/https?:\/\//i.test(text)) warnings.push("Lien externe détecté");
  if (file.expiresAt && +file.expiresAt <= Date.now()) warnings.push("Pièce expirée, publication bloquée");
  if (file.mimeType !== "application/pdf")
    warnings.push("Vérifier métadonnées et contenus incorporés avant tout partage");
  return warnings;
}
