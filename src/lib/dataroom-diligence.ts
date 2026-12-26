import { DATAROOM_TEMPLATES } from "./dataroom-templates";
import { incompatibleCategory } from "./document-classification";
import { publication } from "./dataroom-vision";

type Inventory = {
  id: string;
  fileName: string;
  category: string | null;
  versionNumber: number;
  createdAt: Date;
  expiresAt: Date | null;
  aiMetadata: unknown;
  aiTags: string[];
  userTags: string[];
};
type Lot = { area: number; dpeClass: string | null };
type Lease = {
  currentRentHT: number;
  baseRentHT: number;
  startDate: Date;
  endDate: Date;
  paymentFrequency: string;
};
export type CheckInput = Inventory & { lot: Lot | null; lease: Lease | null; editable: boolean };
const day = 86400000;
function plain(s: string) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
function indexText(d: Inventory) {
  return plain([d.fileName, d.category, ...d.userTags, ...d.aiTags].join(" "));
}
const types = [
  ["titre_propriete", "Titre de propriété", /\btitre (?:de )?propriete\b/],
  ["diagnostic", "Diagnostic", /\b(dpe|diagnostic|amiante|plomb|termites)\b/],
  ["reglement_copro", "Règlement de copropriété", /\breglement (?:de )?copro(?:priete)?\b/],
  ["etat_des_lieux", "État des lieux", /\betat des lieux\b/],
  ["quittance", "Quittance", /\bquittance\b/],
  ["avenant", "Avenant", /\bavenant (?:au )?bail\b/],
  ["bail", "Bail", /\b(bail|contrat de location)\b/],
  ["facture", "Facture", /\bfacture\b/],
  ["plan", "Plan", /\bplan\b/],
] as const;
export function unmasked(vision: unknown, doc: { id: string; versionNumber: number }) {
  if (vision == null) return true;
  const config = publication.safeParse(vision).data;
  return (
    !!config &&
    config.mode !== "HIDDEN" &&
    !config.masks.length &&
    config.versionId === doc.id &&
    config.versionNumber === doc.versionNumber
  );
}

export function suggestion(d: Inventory) {
  if (d.category && d.category !== "autre") return null;
  const ext = d.fileName.match(/\.(pdf|jpg|jpeg|png|docx?|webp)$/i)?.[0];
  const text = indexText(d);
  const known = types.filter(([, , pattern]) => pattern.test(text));
  const choice = known[0];
  if (
    !choice ||
    !ext ||
    (known.length > 1 && !(known.length === 2 && choice[0] === "avenant" && known[1][0] === "bail"))
  )
    return null;
  const [category, label] = choice;
  if (incompatibleCategory({ category, fileName: d.fileName })) return null;
  return {
    category,
    label,
    name:
      label +
      " - " +
      d.createdAt.toISOString().slice(0, 10) +
      " - " +
      d.id.slice(-8) +
      " - v" +
      d.versionNumber +
      ext,
  };
}

const keywords: [RegExp, RegExp][] = [
  [/titre.*propriete/, /titre (de )?propriete|acte (d )?acquisition/],
  [/taxe fonciere/, /taxe fonciere|avis foncier/],
  [/\b(bail|baux)\b/, /\b(bail|baux|avenant|contrat de location)\b/],
  [/diagnostic/, /diagnostic|\bdpe\b|amiante|plomb|termites/],
  [/etat (locatif|des loyers)|quittancement/, /etat (locatif|des loyers)|quittance|rent roll/],
  [/travaux/, /travaux|devis/],
];
function resembles(label: string, d: Inventory) {
  const wanted = plain(label),
    text = indexText(d);
  const pattern = keywords.find(([key]) => key.test(wanted))?.[1];
  if (pattern) return pattern.test(text);
  const terms = wanted
    .split(" ")
    .filter(
      (w) =>
        w.length >= 4 &&
        !["pour", "avec", "dans", "liste", "copie", "dernier", "derniers", "derniere"].includes(w),
    );
  return !!terms.length && terms.every((w) => text.includes(w.replace(/s$/, "")));
}

function metadata(value: unknown) {
  const values = new Map<string, string>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "number" || typeof v === "string")
        values.set(plain(k).replaceAll(" ", ""), String(v).trim());
    }
  }
  return (...keys: string[]) => keys.map((k) => values.get(k)).find(Boolean);
}
function number(v?: string) {
  const x = v
    ?.replace(/[\s\u202f]/g, "")
    .replace(/(€|EUR|m²|m2)$/i, "")
    .replace(",", ".");
  return x && /^\d{1,9}(\.\d{1,3})?$/.test(x) ? Number(x) : null;
}
function date(s?: string) {
  const iso = s?.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, "$3-$2-$1");
  if (!iso || !/^\d{4}-\d\d-\d\d$/.test(iso) || !Number.isFinite(Date.parse(iso))) return null;
  return new Date(iso).toISOString().slice(0, 10) === iso ? iso : null;
}
export function findings(d: CheckInput, now: Date) {
  const messages: string[] = [];
  const meta = metadata(d.aiMetadata);
  if (d.expiresAt) {
    if (+d.expiresAt <= +now) messages.push("Échéance dépassée. Remplacer ou justifier la pièce.");
    else if (+d.expiresAt - +now <= 30 * day)
      messages.push("Échéance dans les 30 jours. Prévoir le renouvellement.");
  }
  const area = number(meta("surface", "surfacem2", "surfaceprivative"));
  if (d.lot && area !== null && Math.abs(area - d.lot.area) > 0.01)
    messages.push(
      "Surface relevée " + area + " m², lot " + d.lot.area + " m². Vérifier la nature des surfaces.",
    );
  const diagnostic = meta("typediagnostic", "typedudiagnostic")?.toUpperCase();
  const dpe = (meta("classedpe", "dpe", "classeenergie", "classeenergetique") ??
    (diagnostic === "DPE" ? meta("classeouresultat") : undefined))?.toUpperCase();
  if (d.lot?.dpeClass && dpe && /^[A-G]$/.test(dpe) && dpe !== d.lot.dpeClass)
    messages.push(
      "Classe DPE relevée " + dpe + ", lot " + d.lot.dpeClass + ". Vérifier la date du diagnostic.",
    );
  if (d.lease) {
    const value = number(meta("loyermensuelht", "loyerhtmensuel", "loyermensuel"));
    const ref = d.category === "bail" ? d.lease.baseRentHT : d.lease.currentRentHT;
    if (value !== null && d.lease.paymentFrequency === "MENSUEL" && Math.abs(value - ref) > 0.01)
      messages.push(
        "Loyer mensuel relevé " +
          value +
          " €, bail " +
          ref +
          " € HT (" +
          (d.category === "bail" ? "initial" : "actuel") +
          "). Vérifier charges, taxes et révisions.",
      );
    for (const [label, key, refDate] of [
      ["début", "datedebutbail", d.lease.startDate],
      ["fin", "datefinbail", d.lease.endDate],
    ] as const) {
      const recorded = date(meta(key));
      const reference = refDate.toISOString().slice(0, 10);
      if (recorded && recorded !== reference)
        messages.push(
          "Date de " + label + " relevée " + recorded + ", bail " + reference + ". Vérifier les avenants.",
        );
    }
  }
  return messages;
}

export function diligence(
  docs: CheckInput[],
  templateKey: string | null,
  now: Date,
  checklist?: { required: boolean; label: string; section: string }[],
) {
  const template = DATAROOM_TEMPLATES.find((t) => t.key === templateKey);
  const checks = (checklist ?? template?.checklist ?? [])
    .filter((t) => t.required)
    .map((item) => {
      const candidates = docs.filter((d) => resembles(item.label, d));
      const valid = candidates.filter((d) => !d.expiresAt || d.expiresAt > now);
      return {
        label: item.label,
        section: item.section,
        source: valid[0]?.fileName ?? null,
        expired: !!candidates.length && !valid.length,
      };
    });
  const pieces = docs.map((d) => ({
    id: d.id,
    name: d.fileName,
    version: d.versionNumber,
    findings: findings(d, now),
    proposal: d.editable ? suggestion(d) : null,
  }));
  return {
    checks,
    pieces,
    matched: checks.filter((c) => c.source).length,
    compared: docs.filter((d) => (d.lease || d.lot) && d.aiMetadata).length,
    template: template?.label ?? "Sans modèle",
    date: now.toISOString(),
  };
}
