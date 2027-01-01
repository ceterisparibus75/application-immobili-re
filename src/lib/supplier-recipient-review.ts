import { z } from "zod";
import { collectionPreview, type Incoming } from "./supplier-collection-preview";
import type { RecoveryItem } from "./supplier-recovery-plan";

const key = z.string().min(1).refine(s => s.trim() === s);
const evidence = z.object({
  client: key, mailbox: key, id: key,
  role: z.enum(["primary", "attachment"]),
  parent: key.optional(),
  blocks: z.array(z.object({
    medium: z.enum(["pdf", "xml"]),
    origin: z.enum(["buyer", "sender", "inferred"]),
    name: z.string(), number: z.string(),
  }).strict()),
}).strict();

export type RecipientEvidence = z.infer<typeof evidence> & { item: Incoming["item"] };
type Config = Parameters<typeof collectionPreview>[0];
type Rights = Parameters<typeof collectionPreview>[1];
const nameKey = (s: string) => s.normalize("NFC").trim().replace(/\s+/gu, " ").toUpperCase();

// Aucun identifiant issu de la configuration ne remplace un identifiant manquant.
function companyNumber(value: string) {
  const clean = value.trim().replace(/[ \u00a0\u202f]/g, "");
  if (!/^\d{9}(?:\d{5})?$/.test(clean) || clean.startsWith("000000000")) return null;
  return clean.slice(0, 9);
}

// Projection facultative avant la file de revue. Les pièces et les blocs sont
// fournis par un adaptateur serveur habilité, jamais par un client navigateur.
export function recipientReview(config: Config, rights: Rights,
  inputs: readonly RecipientEvidence[], known: readonly RecoveryItem[]) {
  collectionPreview(config, rights, [], known);
  const files = inputs.map(({item, ...raw}) => ({...evidence.parse(raw), item}));
  const ids = new Set(files.map(x => x.id));
  if (ids.size !== files.length || files.some(x => x.client !== rights.client ||
    x.mailbox !== rights.mailbox || (x.role === "primary" && x.parent !== undefined)) ||
    known.some(x => ids.has(x.id))) throw Error("Périmètre ou références ambigus");

  const reasons = new Map<string, Set<string>>();
  const groups = new Map<string, string[]>();
  const targets = new Map<string, string>();
  const primary = new Map(files.filter(f => f.role === "primary").map(f => [f.id, f]));
  const flag = (id: string, reason: string) => {
    const set = reasons.get(id) ?? new Set<string>();
    set.add(reason);
    reasons.set(id, set);
  };
  for (const f of files) {
    const hash = f.item.sha256?.toLowerCase();
    if (!hash || !/^[a-f0-9]{64}$/.test(hash)) flag(f.id, "Empreinte à vérifier");
    else {
      const group = groups.get(hash) ?? [];
      group.push(f.id);
      groups.set(hash, group);
    }
    const buyer = f.blocks.filter(b => b.origin === "buyer");
    if (!buyer.length) flag(f.id, "Destinataire non documenté");
    for (const medium of ["pdf", "xml"]) {
      const blocks = buyer.filter(b => b.medium === medium);
      if (blocks.length > 1) flag(f.id, "Plusieurs destinataires dans un support");
    }
    const candidates = new Set<string>();
    for (const b of buyer) {
      const number = companyNumber(b.number);
      if (!number) { flag(f.id, "SIREN ou SIRET à vérifier"); continue; }
      const c = config.companies.find(c => c.siren === number);
      if (!c) flag(f.id, "Société hors sélection");
      else if (nameKey(c.name) !== nameKey(b.name)) flag(f.id, "Nom et identifiant discordants");
      else candidates.add(c.id);
    }
    if (candidates.size > 1) flag(f.id, "Destinataires PDF et XML discordants");
    if (!reasons.has(f.id) && candidates.size === 1) targets.set(f.id, [...candidates][0]);
  }
  for (const [hash, group] of groups) {
    const companies = new Set(group.map(id => targets.get(id)));
    for (const k of known) if (k.sha256?.toLowerCase() === hash) companies.add(k.society);
    if (companies.size > 1 || (group.length > 1 && companies.has(undefined)))
      for (const id of group) flag(id, "Original à réconcilier entre dossiers");
  }
  const parents = new Map<string,string>();
  for (const f of files) {
    if (f.role !== "attachment") continue;
    const parent = f.parent && primary.get(f.parent);
    if (!parent || reasons.has(parent.id) || reasons.has(f.id) ||
        targets.get(parent.id) !== targets.get(f.id) ||
        parent.item.sha256?.toLowerCase() === f.item.sha256?.toLowerCase())
      flag(f.id, "Lien à la pièce principale à vérifier");
    else parents.set(f.id, parent.id);
  }
  const incoming: Incoming[] = [];
  for (const f of primary.values()) {
    if (reasons.has(f.id)) continue;
    const c = config.companies.find(c => c.id === targets.get(f.id));
    if (!c) throw Error("Identité non résolue");
    incoming.push({ id: f.id, item: f.item, recipients: [{ name: c.name, siren: c.siren }] });
  }
  const plan = collectionPreview(config, rights, incoming, known);
  for (const id of plan.review) flag(id, "Contrôle de la boîte requis");
  const links = [...parents].flatMap(([id, parent]) => {
    if (reasons.has(parent)) { flag(id, "Pièce principale suspendue"); return []; }
    return [{ id, parent }];
  });
  const sort = (a: {id:string},b: {id:string}) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return { queues: plan.queues, attachments: links.sort(sort),
    review: [...reasons].map(([id, why]) => ({id, reasons:[...why].sort()})).sort(sort) };
}
