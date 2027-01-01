import { createHash } from "node:crypto";
import { toParisDayKey } from "./paris-date";
import { isResidentialLease } from "./charge-statement-rules";

export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[’']/g, " ").replace(/\s+/g, " ").trim();
}

const topics = [
  /\b(?:teom|ordures menageres)\b/, /\b(?:taxe fonciere|tfpb)\b/,
  /\b(?:eau chaude|ecs)\b/, /\beau\b(?! chaude)(?: froide)?/, /\bchauffage\b/,
  /\bascenseurs?\b/, /\b(?:nettoyage|menage)\b/, /\belectricite\b/,
  /\bespaces verts?\b/, /\bassurances?\b/, /\bgardien(?:nage)?\b/,
];
const forbiddenCommercial = /grosses reparations|travaux (?:de l |relevant de l )?article 606|honoraires de gestion des loyers|locaux vacants/;
const flatRate = /\b(?:forfait (?:mensuel |annuel )?(?:de |pour |sur )?charges|charges (?:sont |seront )?(?:fixees )?(?:au forfait|forfaitaires|forfaitisees|sous forme de forfait)|sans regularisation)\b/;
// Une exclusion globale concerne aussi les postes qui ne sont pas nommés.
const noCharges = /^(?:(?:bail|location|contrat|loyer)\s+)?(?:sans charges?(?: locatives?| recuperables?)?|aucune charge(?: locative)?(?: recuperable| refacturable| a la charge du locataire)?|(?:les )?charges(?: locatives)? (?:non recuperables|non refacturables|a la charge (?:exclusive )?du (?:bailleur|proprietaire))|pas de charges(?: recuperables)?)$/;
const owner = /\b(?:a la charge (?:exclusive )?du (?:bailleur|proprietaire)|supporte[e]?s? par le (?:bailleur|proprietaire)|non recuperables?|non refacturables?|incombent? au (?:bailleur|proprietaire)|(?:bailleur|proprietaire) (?:supporte(?:ra)?|prend(?:ra)? en charge)|(?:locataire|preneur) ne (?:supporte(?:ra)?|paie(?:ra)?|rembourse(?:ra)?) pas|ne (?:sera |sont |seront )?pas (?:imput|recuper|refactur)|exclu(?:e|es|s)?|sauf|a l exception)\b/;
const occupant = /\b(?:a la charge (?:exclusive )?du (?:locataire|preneur)|(?:le )?(?:locataire|preneur) (?:supporte(?:ra)?|paie(?:ra)?|regle(?:ra)?|rembourse(?:ra)?|acquitte(?:ra)?|prend(?:ra)? en charge)|(?:supporte[e]?s?|paye[e]?s?) par le (?:locataire|preneur)|refacture[e]?s? au (?:locataire|preneur))\b/;
const methods = [
  ["TANTIEME", /\b(?:tantiemes?|milliemes?)\b/], ["SURFACE", /\bsurfaces?\b/],
  ["COMPTEUR", /\b(?:compteurs?|consommations? individuelles?)\b/], ["NB_LOTS", /\b(?:nombre de lots|parts egales par lot)\b/],
] as const;

export type Findings = { blocks: string[]; doubts: string[] };
export type ClauseFile = { text: string | null; amendment: boolean; effective?: string };
export function inspectClause(files: ClauseFile[], type: string, start: string, category: string, method?: string, rate?: number): Findings {
  const blocks: string[] = [], doubts: string[] = [];
  if (!files.some(f => !f.amendment)) blocks.push("Bail absent de la GED du contrat.");
  if (files.filter(f => !f.amendment).length > 1) doubts.push("Plusieurs baux à départager.");
  const name = normalize(category);
  const topic = topics.find(re => re.test(name));
  const residential = isResidentialLease(type);
  if (residential && /\b(?:taxe fonciere|tfpb|assurance pno|fonds travaux)\b/.test(name) && !/part (?:teom|ordures menageres)$/.test(name))
    blocks.push("Poste propriétaire à retirer du décompte d’habitation.");
  if (type === "COMMERCIAL_369" && forbiddenCommercial.test(name))
    blocks.push("Poste à écarter ou reclasser au regard de l’article R. 145-35.");
  if (topics.filter(t => t.test(name)).length > 1 && !/eau chaude/.test(name))
    doubts.push("Plusieurs natures de dépenses dans la même catégorie.");
  if (residential && (!topic || /assurance|gardien|ascenseur/.test(name))) doubts.push("Vérifier la rubrique du décret 87-713.");
  let globalExclusion = false;
  let positive = false, excluded = false, fixed = false, provisions = false, amendmentExclusion = false;
  for (const file of files) {
    if (!file.text?.trim() || file.text.length >= 100000) doubts.push("Bail ou avenant illisible ou potentiellement tronqué.");
    if (file.amendment && (!file.effective || file.effective > start)) doubts.push("Vérifier la date d’effet et les périodes de l’avenant.");
    const text = normalize(file.text ?? "");
    for (const sentence of text.split(/[;!?]|\.(?:\s|$)/)) {
      if (noCharges.test(sentence.trim())) globalExclusion = true;
      if (flatRate.test(sentence)) {
        if (/aucun forfait|pas de forfait|hors forfait/.test(sentence)) doubts.push("Portée du forfait à vérifier.");
        else fixed = true;
      }
      if (/\bprovisions? (?:mensuelles? )?(?:sur |pour |de )?(?:les )?charges\b/.test(sentence)) provisions = true;
      const mentions = topic ? topic.test(sentence) : name.length >= 4 && sentence.includes(name);
      const common = /\b(?:repartition des charges|charges (?:locatives|recuperables|communes))\b/.test(sentence);
      if (!mentions && !common) continue;
      if (owner.test(sentence)) {
        if (mentions) {
          excluded = true;
          if (file.amendment && file.effective && file.effective <= start) amendmentExclusion = true;
        }
        else doubts.push("Vérifier les exclusions générales de charges.");
      }
      if (mentions && occupant.test(sentence)) {
        if (/\b(?:bailleur|proprietaire)\b/.test(sentence) || topics.filter(re => re.test(sentence)).length > 1)
          doubts.push("Plusieurs postes ou parties dans la clause. Confirmer l’attribution de cette dépense.");
        if (/\b(?:ne|pas|jamais|sous reserve|uniquement|limite|plafond|hors|si|sauf|exception|non|sans)\b/.test(sentence) || sentence.length > 420)
          doubts.push("Clause conditionnelle ou ambiguë.");
        else if (!owner.test(sentence)) positive = true;
      }
      for (const [key, pattern] of methods) if (pattern.test(sentence) && method !== key)
        doubts.push("Clé de répartition différente ou non renseignée.");
      for (const m of sentence.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)) {
        if (rate === undefined || Math.abs(Number(m[1].replace(",", ".")) - rate) > 0.005)
          doubts.push("Pourcentage contractuel à rapprocher de la quote-part.");
      }
      if (/\b(?:plafond|maximum|limite|franchise|dans la limite)\b/.test(sentence)) doubts.push("Plafond ou franchise à vérifier.");
    }
  }
  if (globalExclusion) blocks.push("Bail sans charges récupérables. Vérifier la clause et ses avenants avant décompte.");
  if (fixed) blocks.push("Forfait ou absence de régularisation dans le contrat.");
  if (fixed && provisions) doubts.push("Forfait et provisions mentionnés ensemble.");
  if (excluded && (!positive || amendmentExclusion)) blocks.push("Clause d’exclusion ou poste à la charge du bailleur.");
  if (excluded && positive && !amendmentExclusion) doubts.push("Clauses contradictoires entre bail et avenants.");
  if (type !== "COMMERCIAL_369" && !residential) doubts.push("Vérifier le régime contractuel particulier de ce bail.");
  if (!positive) doubts.push("Aucune imputation explicite de cette rubrique au locataire détectée.");
  if (residential && !provisions) doubts.push("Régime des provisions à confirmer.");
  return { blocks, doubts: [...new Set(doubts)] };
}

export type ExpenseContent = {
  amount: number; periodStart: Date; periodEnd: Date; supplierName?: string | null;
  buildingId: string; categoryId: string;
};
type Supplier = {
  amountTTC: number | null; currency: string; supplierName: string | null;
  periodStart: Date | null; periodEnd: Date | null; buildingId: string | null; categoryId: string | null;
};

export function inspectExpense(c: ExpenseContent, category: string, texts: (string | null)[], supplier?: Supplier): Findings {
  const blocks: string[] = [], doubts: string[] = [];
  const start = toParisDayKey(c.periodStart), end = toParisDayKey(c.periodEnd);
  const cents = Math.round(c.amount * 100);
  if (supplier) {
    if (supplier.amountTTC == null || Math.round(supplier.amountTTC * 100) !== cents || supplier.currency !== "EUR")
      blocks.push("Montant TTC ou devise de la facture fournisseur incohérent.");
    if (supplier.buildingId !== c.buildingId || supplier.categoryId !== c.categoryId)
      blocks.push("Facture fournisseur affectée à un autre immeuble ou poste.");
    if (supplier.supplierName !== c.supplierName) doubts.push("Fournisseur différent.");
    if (!supplier.periodStart || !supplier.periodEnd || toParisDayKey(supplier.periodStart) !== start || toParisDayKey(supplier.periodEnd) !== end)
      doubts.push("Période fournisseur à vérifier.");
    if (!texts.length) {
      if (!supplier.supplierName) doubts.push("Fournisseur non identifié.");
      return { blocks, doubts };
    }
  }
  if (!texts.length) doubts.push("Texte du justificatif absent. Vérifier l’original.");
  if (texts.length > 1) doubts.push("Ventilation des originaux à vérifier.");
  const topic = topics.find(re => re.test(normalize(category)));
  for (const raw of texts) {
    if (!raw?.trim() || raw.length >= 100000) {
      doubts.push("Texte de la pièce indisponible ou incomplet.");
      continue;
    }
    const text = normalize(raw);
    if (/\b(?:devis|pro forma|proforma|appel de (?:fonds|provisions?)|relance|solde anterieur)\b/.test(text))
      doubts.push("Vérifier qu’il s’agit d’une dépense définitive.");
    if (!/\b(?:facture|decompte|avis d imposition|avoir|releve de charges)\b/.test(text))
      doubts.push("Nature de la pièce à confirmer.");
    if (/\bavoir\b/.test(text) && cents > 0) doubts.push("Vérifier le signe de l’avoir.");
    if (/\b(?:fonds (?:de )?travaux|penalites? de retard|mise en demeure|grosses reparations|article 606|honoraires de gestion des loyers)\b/.test(text))
      doubts.push("La pièce mentionne des frais potentiellement exclus. Contrôler leur déduction.");
    if (topic ? !topic.test(text) : !text.includes(normalize(category))) doubts.push("Rubrique absente du justificatif.");
    if (c.supplierName && !text.includes(normalize(c.supplierName))) doubts.push("Fournisseur non retrouvé dans la pièce.");
    const totals = [...text.matchAll(/\b(?:total ttc|montant ttc|net a payer|total a payer)\s*[:=]?\s*(?:eur|€)?\s*(-?\d+(?:[ .]\d{3})*(?:[.,]\d{2})?)(?![\d.,])\s*(?:€|eur\b)/g)]
      .map(m => Math.round(Number(m[1].replace(/[ .](?=\d{3}(?:\D|$))/g,"").replace(",", ".")) * 100));
    if (!totals.length || totals.some(n => n !== cents)) doubts.push("Total TTC absent ou différent du montant imputé. Vérifier la ventilation.");
    const periods = [...text.matchAll(/\bdu (\d{1,2})[./-](\d{1,2})[./-](\d{4}) au (\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/g)];
    const day = (d: string, m: string, y: string) => y + "-" + m.padStart(2, "0") + "-" + d.padStart(2, "0");
    if (periods.length !== 1 || day(periods[0][1], periods[0][2], periods[0][3]) !== start ||
        day(periods[0][4], periods[0][5], periods[0][6]) !== end) doubts.push("Période absente ou différente sur la pièce.");
  }
  return { blocks, doubts: [...new Set(doubts)] };
}
