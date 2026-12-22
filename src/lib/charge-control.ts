import { toCents } from "./money-cents";
import { toParisDayKey } from "./paris-date";

export function plain(s: string) {
  return s.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replace(/[^a-z0-9]+/g," ").trim();
}

export const kinds = {
  ordinary:"Dépense courante", works:"Travaux", fund:"Fonds travaux ALUR",
  adjustment:"Régularisation", previous:"Solde antérieur", fee:"Pénalité", other:"Autre poste",
};
export type Kind = keyof typeof kinds;
export function classify(text: string, hint?: string): Kind {
  const s = plain(text);
  if (/solde anterieur|report a nouveau|solde precedent|reprise de solde/.test(s)) return "previous";
  if (hint && Object.hasOwn(kinds,hint)) return hint as Kind;
  if (/penalit|relance|interets de retard/.test(s)) return "fee";
  if (/alur|fonds (de )?travaux/.test(s)) return "fund";
  if (/regularisation|solde (de )?charges/.test(s)) return "adjustment";
  if (/travaux/.test(s)) return "works";
  if (/courante|provision/.test(s)) return "ordinary";
  return "other";
}

type Expense = {
  id:string; buildingId:string; date:Date; periodStart:Date; amount:number; description:string;
  supplierName:string|null; invoiceUrl:string|null; extraInvoiceUrls:string[]; isPaid:boolean;
  supplierInvoice:{id:string}|null;
};
export function expenseAlerts(rows: Expense[], linked: Set<string>) {
  const groups = new Map<string, Expense[]>();
  for (const c of rows) {
    const key = c.buildingId + "/" + toParisDayKey(c.date);
    const pool = groups.get(key) ?? [];
    pool.push(c);
    groups.set(key,pool);
  }
  return rows.map(c => {
    const pool = groups.get(c.buildingId + "/" + toParisDayKey(c.date))!;
    const flags:string[] = [];
    const peers = pool.filter(p => p.id !== c.id && !(c.invoiceUrl?.startsWith("/documents?documentId=") && p.invoiceUrl === c.invoiceUrl));
    const duplicate = peers.find(p => toCents(p.amount) === toCents(c.amount));
    const overlap = peers.find(p => toCents(p.amount) !== toCents(c.amount) &&
      toParisDayKey(p.periodStart) === toParisDayKey(c.periodStart) &&
      /copro|appel de (fonds|provision)|syndic/.test(plain(c.description+" "+p.description)));
    if (duplicate) flags.push("Doublon possible");
    if (overlap) flags.push("Total et poste à comparer");
    if (classify(c.description) === "previous") flags.push("Solde antérieur à contrôler");
    if (!c.invoiceUrl && !c.extraInvoiceUrls.length && !c.supplierInvoice) flags.push("Justificatif manquant");
    if (!linked.has(c.id)) flags.push(c.isPaid ? "Réglée sans rapprochement" : "Règlement à vérifier");
    if (!c.isPaid && linked.has(c.id)) flags.push("Statut de règlement incohérent");
    return { flags, peer:(duplicate ?? overlap)?.id };
  });
}

export function scoreDebit(c:{amount:number; date:Date; supplierName:string|null; description:string; reference?:string|null},
  t:{amount:number; transactionDate:Date; label:string; reference:string|null}, history:string[]) {
  const text=plain(t.label+" "+(t.reference ?? ""));
  const ref=plain(c.reference ?? "").replaceAll(" ","");
  const days=Math.abs(Date.parse(toParisDayKey(t.transactionDate))-Date.parse(toParisDayKey(c.date)))/86400000;
  const exact=toCents(c.amount)===-toCents(t.amount);
  const reasons:string[]=[];
  let score=0;
  if (exact) { score+=50; reasons.push("Montant exact"); }
  if (ref.length>=5 && text.replaceAll(" ","").includes(ref)) { score+=26; reasons.push("Référence identique"); }
  const tokens = plain((c.supplierName ?? "")+" "+c.description).split(" ").filter(w=>w.length>=5 && !["charges","appel","facture","fonds","virement","provisions"].includes(w));
  if (tokens.some(w=>text.split(" ").includes(w))) { score+=12; reasons.push("Libellé commun"); }
  if (history.some(h=>plain(h).split(" ").filter(w=>w.length>=5 && !/^(virement|instantane|prelevement|carte|paiement|[0-9]+)$/.test(w) && text.split(" ").includes(w)).length>=2)) {
    score+=15; reasons.push("Habitude de règlement");
  }
  if (days<=45) { score+=days<=7 ? 10 : 5; reasons.push(days+" j d’écart"); }
  return { exact, score:Math.min(100,score), reasons };
}

export function suggestAsset(address:string,assets:{id:string;addressLine1?:string;name:string}[]) {
  const hint=" "+plain(address)+" ";
  const matches=assets.filter(a=>[a.name,a.addressLine1].some(v=>v&&plain(v).length>=7&&hint.includes(" "+plain(v)+" ")));
  return matches.length===1?matches[0].id:"";
}
