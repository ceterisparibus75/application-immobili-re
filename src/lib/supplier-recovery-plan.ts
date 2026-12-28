// Simulation pure. Aucun accès aux boîtes, aux fichiers ou à la base.
import { z } from "zod";

const id = z.string().trim().min(1);
const record = z.object({
  id, society: id, billedTo: id.nullable(),
  kind: z.enum(["invoice", "call", "statement", "credit", "unknown"]),
  issuer: id.nullable(), reference: id.nullable(), date: z.string().date().nullable(),
  cents: z.number().int().safe().nullable(), currency: z.string().regex(/^[A-Z]{3}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  building: id.optional(), lot: id.optional(), period: id.optional(),
  source: z.enum(["candidate", "supplier", "syndic", "ledger", "archive", "inbox", "rejection"]),
  settlement: z.enum(["unknown", "possible", "partial", "recorded", "pending_order", "grouped"]),
}).strict();

export type RecoveryItem = z.infer<typeof record>;
const norm = (v?: string | null) => v?.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "") || "";
const same = (a?: string | null, b?: string | null) => !!norm(a) && norm(a) === norm(b);

function match(a: RecoveryItem, b: RecoveryItem) {
  if (same(a.sha256, b.sha256)) return "empreinte";
  if (same(a.issuer,b.issuer) && same(a.reference,b.reference)) return "référence";
  if (same(a.building,b.building) && same(a.period,b.period) &&
      (a.kind === "call" || b.kind === "call" || b.source === "syndic")) return "immeuble et période";
  if (a.cents !== null && a.cents === b.cents && a.currency === b.currency &&
      (same(a.issuer,b.issuer) || same(a.reference,b.reference) || (a.date && a.date === b.date))) return "montant et indice";
  return null;
}

// Une seule société à la fois. Ne jamais ignorer silencieusement une ligne étrangère.
export function planRecovery(society: string, input: readonly RecoveryItem[]) {
  const rows = z.array(record).parse(input);
  if (!society.trim() || rows.some(r => r.society !== society) || new Set(rows.map(r => r.id)).size !== rows.length)
    throw new Error("Lot mélangé ou identifiants ambigus");
  rows.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return rows.filter(r => r.source === "candidate").map(a => {
    const links = rows.flatMap(b => {
      if (a.id === b.id) return [];
      const reason = match(a,b);
      return reason ? [{ id: b.id, source: b.source, reason, settlement: b.settlement }] : [];
    });
    const flags: string[] = [];
    if (a.billedTo !== society) flags.push("destinataire à établir");
    if (!norm(a.reference) || !norm(a.issuer) || !a.date || !a.sha256 || !a.cents ||
        a.cents < 0 || a.currency !== "EUR") flags.push("pièce à qualifier");
    if (a.kind !== "invoice" && a.kind !== "call") flags.push("nature à examiner séparément");
    if (a.kind === "call" && (!norm(a.building) || !norm(a.period) || !norm(a.lot))) flags.push("périmètre syndic incomplet");
    if (links.length) flags.push("rapprochement documentaire requis");
    if (a.settlement !== "unknown" || links.some(l => l.settlement !== "unknown")) flags.push("contrôle bancaire requis");
    return { id: a.id, links, flags, settlement: a.settlement,
      queue: flags.length ? "suspendre" : a.kind === "call" ? "revue syndic" : "revue fournisseur" };
  });
}
