import { z } from "zod";
import { planRecovery, type RecoveryItem } from "./supplier-recovery-plan";

// Simulation hors connexion. Le contexte représente les habilitations contrôlées
// côté serveur. Aucun identifiant de client ou société n'est repris du courriel.
const key = z.string().trim().min(1);
const company = z.object({ id: key, name: key, siren: z.string().regex(/^\d{9}$/) }).strict();
const config = z.object({
  client: key, mailbox: key, enabled: z.boolean(),
  companies: z.array(company).min(1),
}).strict();
const identity = (value: string) => value.normalize("NFC").toUpperCase().replace(/\s+/g," ").trim();
export type Incoming = {
  id: string;
  // Seulement le bloc destinataire du fichier, jamais son expéditeur ou son objet.
  recipients: { siren: string; name: string }[];
  item: Omit<RecoveryItem,"id"|"society"|"billedTo"|"source">;
};
export function collectionPreview(
  settings: z.input<typeof config>,
  context: { client: string; mailbox: string; canReview: boolean; allowed: readonly string[] },
  files: readonly Incoming[],
  known: readonly RecoveryItem[],
) {
  const box = config.parse(settings);
  const scope = new Set(box.companies.map(c => c.id));
  if (!box.enabled || context.canReview !== true || context.client !== box.client ||
      context.mailbox !== box.mailbox || scope.size !== box.companies.length ||
      box.companies.some(c => !context.allowed.includes(c.id)) ||
      new Set(box.companies.map(c => c.siren)).size !== scope.size ||
      known.some(r => !scope.has(r.society) || r.source === "candidate" ||
        (r.billedTo !== null && r.billedTo !== r.society))) {
    throw new Error("Périmètre de collecte non confirmé");
  }
  const ids = files.map(f => key.parse(f.id));
  if (new Set(ids).size !== files.length || files.some((f,i)=>f.id!==ids[i])) {
    throw new Error("Identifiants de pièces ambigus");
  }
  const pending: string[] = [];
  const assigned: RecoveryItem[] = [];
  for (const f of files) {
    const recipient = f.recipients.length === 1 ? f.recipients[0] : null;
    const match = recipient && box.companies.find(c => c.siren === recipient.siren &&
      identity(c.name) === identity(recipient.name));
    if (!match || !f.item.sha256) { pending.push(f.id); continue; }
    assigned.push({ ...f.item, id: f.id, society: match.id, billedTo: match.id, source:"candidate" });
  }
  // Un même fichier attribué à deux entités ou à un destinataire inconnu reste au niveau de la boîte.
  const conflicts = new Set<string>();
  for (const doc of assigned) {
    const hash = doc.sha256!.toLowerCase();
    if (files.some(f=>f.id!==doc.id && f.item.sha256?.toLowerCase()===hash &&
      !assigned.some(a=>a.id===f.id && a.society===doc.society)) ||
      known.some(k=>k.society!==doc.society && k.sha256?.toLowerCase()===hash)) conflicts.add(doc.id);
  }
  pending.push(...conflicts);
  return {
    review: pending.sort(),
    queues: box.companies.map(c=>({
      society:c.id,
      rows:planRecovery(c.id,[
        ...known.filter(k=>k.society===c.id),
        ...assigned.filter(a=>a.society===c.id && !conflicts.has(a.id)),
      ]),
    })),
  };
}
