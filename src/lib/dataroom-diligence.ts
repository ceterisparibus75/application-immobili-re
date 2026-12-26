import { DATAROOM_TEMPLATES } from "./dataroom-templates";
import { incompatibleCategory } from "./document-classification";
import { toParisDayKey } from "./paris-date";
import { monthlyEquivalent, annualAmount, PAYMENT_FREQUENCY_MONTHS } from "./lease-periodicity";
import { roundCents } from "./invoice-rounding";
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
  indexType?: string | null;
  initialIndexQuarter?: string | null;
  revisionFrequency?: number | null;
  currentRentHT: number;
  baseRentHT: number;
  startDate: Date;
  endDate: Date;
  paymentFrequency: string;
  rentAt?: (date: Date) => number;
  exitDate?: Date | null;
};
export type CheckInput = Inventory & {
  lot: Lot | null;
  lease: Lease | null;
  editable: boolean;
  roll?: { row: number; lease: Lease | null; values: unknown; at: string | null }[];
};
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
  const values = metadata(d.aiMetadata);
  const kind=values("typedocument","typededocument","naturedocument");
  const diagnostic=values("typediagnostic","typedudiagnostic");
  return plain([d.fileName, d.category, kind, diagnostic, ...d.userTags, ...d.aiTags].join(" "));
}
const types = [
  ["courrier","Avis d’indexation",/\b(?:avis|courrier|lettre) (?:de |d )?(?:revision|indexation)\b/],
  ["acte_acquisition", "Acte d’acquisition", /\bacte (?:d )?acquisition\b/],
  ["permis_construire", "Permis de construire", /\bpermis de construire\b/],
  ["autorisation_travaux", "Autorisation de travaux", /\bautorisation de travaux\b/],
  ["pv_ag", "Procès-verbal AG", /\b(?:pv|proces verbal) (?:d )?(?:ag|assemblee generale)\b/],
  ["liasse_fiscale", "Liasse fiscale", /\bliasse fiscale\b/],
  ["comptes_annuels", "Comptes annuels", /\bcomptes annuels\b/],
  ["kbis", "Extrait Kbis", /\bkbis\b/],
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
  if (/\b(annexe|attestation) (?:de |au )?bail\b/.test(text)) return null;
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
  [/\bdpe\b/, /\bdpe\b|diagnostic de performance energetique/],
  [/\bamiante\b/, /\bamiante\b/],
  [/\bplomb\b/, /\bplomb\b/],
  [/diagnostic/, /diagnostic|\bdpe\b|amiante|plomb|termites/],
  [/quittancement/, /etat (locatif|des loyers)|quittance|rent roll/],
  [/etat (locatif|des loyers)/, /etat (locatif|des loyers)|rent roll/],
  [/travaux/, /travaux|devis/],
];
function resembles(label: string, d: Inventory) {
  const wanted = plain(label),
    text = indexText(d);
  if (/\b(bail|baux)\b/.test(wanted) && !/\bavenants?\b/.test(wanted) &&
    /\b(avenants?|annexes?|attestations?)\b/.test(text)) return false;
  if (/\bavenants?\b/.test(wanted) && !/\b(et|ou)\b/.test(wanted)) return /\bavenants?\b/.test(text);
  if (/\b(bail|baux)\b/.test(wanted) && !/\b(indexation|revision)\b/.test(wanted) &&
    /\b(?:avis|courrier|lettre) (?:de |d )?(?:revision|indexation)\b/.test(text)) return false;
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
// Les lignes d’état locatif ne sont reliées que par un numéro univoque, jamais par un nom de personne.
export function isRentRoll(doc: Inventory) {
  return /\b(etat locatif|etat des loyers|rent roll)\b/.test(indexText(doc));
}

// Lecture locale du texte déjà indexé d'un état MyGestia. Les libellés de biens ne sont pas transmis.
export function indexedRentRoll(text: string) {
  const header = /^État locatif\s+(\d{2}\/\d{2}\/\d{4})\s+\/\s+\d+$/u;
  const columns = "Immeuble Lot principal Bail Début Fin théorique Loyer HT (€) Fréquence";
  if (!text.includes(columns)) return [];
  const items: { row: number; values: unknown; ref: string | null; at: string | null }[] = [];
  let at: string | null = null,
    inTable = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const start = header.exec(line);
    if (start) {
      at = date(start[1]);
      inTable = false;
      continue;
    }
    if (line === columns) {
      inTable = true;
      continue;
    }
    if (!inTable || !line) continue;
    if (items.length >= 200) throw RangeError("État locatif trop volumineux.");
    const cells = line.match(
      /(?:^|\s)([A-Za-z0-9._-]{1,80}) (?:\* )?(\d{4}-\d{2}-\d{2}) (\d{4}-\d{2}-\d{2}) ([\d \u00a0\u202f]{1,18},\d{2}) (MENSUEL|TRIMESTRIEL|SEMESTRIEL|ANNUEL)$/,
    );
    const rent = number(cells?.[4]);
    const values =
      cells && rent !== null
        ? {
            loyerannuelht: roundCents(annualAmount(rent, cells[5])),
            datedebutbail: cells[2],
            datefinbail: cells[3],
            frequence: cells[5],
          }
        : null;
    items.push({ row: items.length + 1, values, ref: cells?.[1] ?? null, at });
  }
  return items;
}
export function rentRoll(doc: Inventory) {
  if (!isRentRoll(doc)) return [];
  const data = doc.aiMetadata;
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const rows = Object.entries(data).find(
    ([key, value]) =>
      ["lignes", "etatlocatif", "rentroll"].includes(plain(key).replaceAll(" ", "")) && Array.isArray(value),
  )?.[1];
  if (!Array.isArray(rows)) return [];
  if (rows.length > 200) throw RangeError("État locatif trop volumineux.");
  const at = metadata(data)("dateetatlocatif", "dateetat", "datedereference");
  return rows.map((values: unknown, i: number) => {
    const row = metadata(values);
    const ref = row("numerobail", "numerodebail", "referencebail", "leasenumber");
    return {
      row: i + 1,
      values,
      ref: ref && ref.length <= 100 ? ref : null,
      at: date(row("dateetatlocatif", "dateetat", "datedereference") ?? at),
    };
  });
}
function compareRent(value: unknown, lease: Lease, at: Date, initial: boolean) {
  const values = metadata(value);
  const monthly = number(values("loyermensuelht", "loyerhtmensuel", "loyermensuel"));
  const annual = number(values("loyerannuelht", "loyerhtannuel"));
  if (
    (monthly === null && annual === null) ||
    !Object.hasOwn(PAYMENT_FREQUENCY_MONTHS, lease.paymentFrequency)
  )
    return null;
  const base = initial ? lease.baseRentHT : (lease.rentAt?.(at) ?? lease.currentRentHT);
  if (!Number.isFinite(base)) return null;
  const diff: string[] = [];
  for (const [label, observed, target] of [
    ["mensuel", monthly, monthlyEquivalent(base, lease.paymentFrequency)],
    ["annuel", annual, annualAmount(base, lease.paymentFrequency)],
  ] as const) {
    if (observed !== null && Math.abs(roundCents(observed - roundCents(target))) > 0.01)
      diff.push(
        "Loyer " +
          label +
          " relevé " +
          observed +
          " €, bail " +
          roundCents(target) +
          " € HT (" +
          (initial ? "initial" : "au " + toParisDayKey(at)) +
          "). Vérifier charges, taxes et révisions.",
      );
  }
  return diff;
}

function rollCheck(doc: CheckInput, now: Date) {
  let compared = 0;
  const pending: number[] = [];
  const issues: string[] = [];
  for (const row of doc.roll ?? []) {
    const { at, lease } = row;
    if (
      !at ||
      !lease ||
      at > toParisDayKey(now) ||
      at < toParisDayKey(lease.startDate) ||
      (lease.exitDate && at >= toParisDayKey(lease.exitDate))
    ) {
      pending.push(row.row);
      continue;
    }
    const result = compareRent(row.values, lease, new Date(at), false);
    const rowMeta = metadata(row.values);
    const period = rowMeta("frequence")?.toUpperCase();
    if (period && Object.hasOwn(PAYMENT_FREQUENCY_MONTHS, period) && lease.paymentFrequency !== period)
      issues.push("État locatif, ligne " + row.row + ". La fréquence ne correspond pas au bail.");
    for (const [key, ref, label] of [
      ["datedebutbail", lease.startDate, "début"],
      ["datefinbail", lease.endDate, "fin"],
    ] as const) {
      const recorded = date(rowMeta(key));
      if (recorded && recorded !== toParisDayKey(ref))
        issues.push(
          "État locatif, ligne " +
            row.row +
            ". Date de " +
            label +
            " différente du bail. Contrôler les avenants.",
        );
    }
    if (!result) pending.push(row.row);
    else {
      compared++;
      issues.push(...result.map((message) => "État locatif, ligne " + row.row + ". " + message));
    }
  }
  if (pending.length)
    issues.push(
      "État locatif, lignes à vérifier manuellement (" +
        pending.join(", ") +
        "). Contrôler le numéro du bail, le périmètre, la date et le loyer HT.",
    );
  return { compared, issues };
}

export function findings(d: CheckInput, now: Date) {
  const messages: string[] = [];
  if (d.roll && isRentRoll(d) && !d.roll.length && !d.lease)
    messages.push("État locatif non rapproché. Vérifier les lignes sur la pièce originale.");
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
  const dpe = (
    meta("classedpe", "dpe", "classeenergie", "classeenergetique") ??
    (diagnostic === "DPE" ? meta("classeouresultat") : undefined)
  )?.toUpperCase();
  if (d.lot?.dpeClass && dpe && /^[A-G]$/.test(dpe) && dpe !== d.lot.dpeClass)
    messages.push(
      "Classe DPE relevée " + dpe + ", lot " + d.lot.dpeClass + ". Vérifier la date du diagnostic.",
    );
  if (d.lease && !d.roll?.length) {
    const amendment = d.category === "avenant" || /\bavenant\b/.test(plain(d.fileName));
    const initial = !amendment && d.category === "bail";
    if (initial || amendment || suggestion(d)?.category === "bail") {
      const extracted = meta("typeindice", "indicederevision", "typeindexation")?.toUpperCase();
      const page = number(meta("pageindexation"));
      const label = (amendment ? "Avenant" : "Bail initial") + (page && Number.isInteger(page) ? " · page indiquée " + page : "");
      if (extracted && /^(IRL|ILAT|ILC|ICC|POURCENTAGE_FIXE)$/.test(extracted) && extracted !== d.lease.indexType) {
        messages.push(label + " · Indice relevé " + extracted + ", indice enregistré " +
          (d.lease.indexType || "non renseigné") + ". Vérifier la clause et les avenants en vigueur.");
      }
      const period = number(meta("periodicitemois"));
      if (period && Number.isInteger(period) && d.lease.revisionFrequency && period !== d.lease.revisionFrequency)
        messages.push(label + " · Périodicité relevée de " + period + " mois, contre " + d.lease.revisionFrequency + " mois enregistrés.");
      const quarter = meta("trimestrereference")?.toUpperCase().replace(/^T/,"");
      const year = meta("anneereference");
      if (initial && quarter && /^[1-4]$/.test(quarter) && year && /^\d{4}$/.test(year) && d.lease.initialIndexQuarter) {
        const observed = "T" + quarter + " " + year;
        if(observed !== d.lease.initialIndexQuarter)
          messages.push("Bail initial · Trimestre relevé " + observed + ", référence initiale " + d.lease.initialIndexQuarter + ".");
      }
    }
    const asOf = amendment ? meta("dateeffet", "datedeffet", "datedereference") :
      meta("dateetatlocatif", "dateetat", "datedereference");
    const day = date(asOf);
    if (amendment && !asOf && meta("loyermensuelht","loyerhtmensuel","loyermensuel","loyerannuelht","loyerhtannuel")) {
      messages.push("Avenant sans date d’effet exploitable. Loyer à contrôler manuellement.");
    } else if (
      !asOf ||
      (day &&
        day <= toParisDayKey(now) &&
        day >= toParisDayKey(d.lease.startDate) &&
        (!d.lease.exitDate || day < toParisDayKey(d.lease.exitDate)))
    ) {
      messages.push(
        ...(compareRent(d.aiMetadata, d.lease, day ? new Date(day) : now, initial) ?? []),
      );
    } else messages.push("Date de référence du loyer à vérifier. Comparaison non effectuée.");
    for (const [label, key, refDate] of [
      ["début", "datedebutbail", d.lease.startDate],
      ["fin", "datefinbail", d.lease.endDate],
    ] as const) {
      const recorded = date(meta(key));
      const reference = toParisDayKey(refDate);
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
  checklist?: { required: boolean; label: string; section: string; done?: boolean }[],
) {
  const template = DATAROOM_TEMPLATES.find((t) => t.key === templateKey);
  const checks = (checklist ?? template?.checklist ?? [])
    .filter((t) => t.required)
    .map((item) => {
      const candidates = docs.filter((d) => resembles(item.label, d));
      const valid = candidates
        .filter((d) => !d.expiresAt || d.expiresAt > now)
        .sort((a, b) => +b.createdAt - +a.createdAt);
      const review = Boolean(item.done && !valid.length);
      return {
        label: item.label,
        section: item.section,
        source: valid[0]?.fileName ?? null,
        count: valid.length,
        review,
        renewing: valid.length > 0 && valid.every((d) => d.expiresAt && +d.expiresAt - +now <= 30 * day),
        expired: !!candidates.length && !valid.length,
      };
    });
  const pieces = docs.map((d) => {
    const roll = rollCheck(d, now);
    return {
      id: d.id,
      name: d.fileName,
      version: d.versionNumber,
      findings: [...findings(d, now), ...roll.issues],
      rollRows: d.roll?.length ?? 0,
      rollCompared: roll.compared,
      proposal: d.editable ? suggestion(d) : null,
    };
  });
  return {
    checks,
    pieces,
    matched: checks.filter((c) => c.source).length,
    compared: docs.filter((d) => (d.lease || d.lot) && d.aiMetadata).length,
    template: template?.label ?? "Sans modèle",
    date: now.toISOString(),
  };
}
