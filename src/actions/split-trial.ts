"use server";

import { isActiveBauxSociety } from "@/lib/baux-society";

import { ForbiddenError } from "@/lib/permissions";
import { z } from "zod";
import { requireSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { splitExpense } from "@/lib/commercial-review";

const text = z.string().trim().min(1).max(160);
const draft = z.object({
  file:z.object({ clause:text, effective:text, amendment:text, amended:text, expense:text, incurred:text,
    proof:text, proofVersion:z.string().regex(/^[a-f0-9]{64}$/).optional(), clauseVersion:z.string().regex(/^[a-f0-9]{64}$/).optional(), first:text, second:text, weight:text }).strict(),
  values:z.object({total:text,excluded:text,vacant:text,disputed:text,share:text,provisions:z.literal("")}).strict(),
}).strict();
const scope=z.object({societyId:text,leaseId:text,expense:text,revision:z.number().int().min(0).max(2147483646)}).strict();
type Row={lease:string;revision:number;payload:unknown};
const normalize=(s:string)=>s.normalize("NFC").toLowerCase().replace(/\s+/gu," ");

import { splitStorageEnabled } from "@/lib/baux-trial";

export async function splitTrial(input: unknown, save?: unknown) {
  const request = scope.safeParse(input);
  if (!request.success || !splitStorageEnabled())
    return {error:"Recette locale indisponible."} as const;
  const {societyId,leaseId,revision}=request.data;
  if (!await isActiveBauxSociety(societyId))
    return {error:"Société active modifiée ou inconnue. Rouvrez le bail."} as const;
  const expense=normalize(request.data.expense);
  let userId: string;
  try {
    userId=(await requireSocietyActionContext(societyId,{minRole:"GESTIONNAIRE",module:"baux",permission:"read"})).userId;
    await requireSocietyActionContext(societyId,{minRole:"GESTIONNAIRE",module:"charges",permission:"read"});
    if (save!==undefined) {
      await requireSocietyActionContext(societyId,{minRole:"GESTIONNAIRE",module:"baux",permission:"write"});
      await requireSocietyActionContext(societyId,{minRole:"GESTIONNAIRE",module:"charges",permission:"write"});
    }
    await requireSocietyActionContext(societyId,{module:"documents",permission:"read"});
  } catch (error) {
    if (!(error instanceof ForbiddenError)) throw error;
    return {error:"Accès refusé. Vérifiez vos droits Baux, Charges et Documents."} as const;
  }
  const data=save===undefined?undefined:draft.parse(save);
  if(data && (normalize(data.file.expense)!==expense || "error" in splitExpense(data.values,data.file)))
    return {error:"Revoyez la pièce et le calcul."} as const;
  return prisma.$transaction(async tx=>{
    const allowed=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Lease"
      WHERE id=${leaseId} AND "societyId"=${societyId} AND "deletedAt" IS NULL AND "leaseType"='COMMERCIAL_369'
      AND current_database()='fictif_baux' AND inet_server_addr() IS NULL FOR SHARE`;
    if(!allowed.length) return {error:"Dossier indisponible."} as const;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${JSON.stringify([societyId,expense])}))`;
    const [last]=await tx.$queryRaw<Row[]>`SELECT lease,revision,payload FROM "SplitTrial"
      WHERE society=${societyId} AND expense=${expense} ORDER BY revision DESC LIMIT 1`;
    if (last && last.lease!==leaseId) return {error:"Dossier indisponible."} as const;
    const previous=last && draft.parse(last.payload);
    if (!data || (previous && JSON.stringify(previous)===JSON.stringify(data)))
      return previous ? {data:previous,revision:last.revision} as const : {error:"Aucune simulation enregistrée."} as const;
    if ((last?.revision??0)!==revision) return {error:"Une version existe déjà. Rechargez-la."} as const;
    await tx.$executeRaw`INSERT INTO "SplitTrial" (society,lease,expense,revision,actor,payload)
      VALUES (${societyId},${leaseId},${expense},${revision+1},${userId},${JSON.stringify(data)}::jsonb)`;
    return {data,revision:revision+1} as const;
  });
}

type Item = z.infer<typeof draft>;
function compareItems(a: Item, b: Item) {
  const number = (s: string) => Number(s.replace(",", "."));
  const lots = (d: Item) => JSON.stringify([normalize(d.file.first), normalize(d.file.second)].sort());
  const checks = {
    justificatif: normalize(a.file.proof) === normalize(b.file.proof),
    date: a.file.incurred === b.file.incurred,
    montant: number(a.values.total) === number(b.values.total),
    locaux: lots(a) === lots(b),
    clause: normalize(a.file.clause) === normalize(b.file.clause) && a.file.effective === b.file.effective,
    avenant: normalize(a.file.amendment) === normalize(b.file.amendment) && a.file.amended === b.file.amended,
    taux: number(a.values.share) === number(b.values.share),
  };
  if (!checks.justificatif && !(checks.date && checks.montant)) return null;
  const labels = Object.entries(checks);
  return { same: labels.filter(([,ok]) => ok).map(([label]) => label),
    different: ["référence", ...labels.filter(([,ok]) => !ok).map(([label]) => label)] };
}

// Consultation indépendante de la sauvegarde. Une seule version par autre référence.
export async function inspectSplit(input: unknown, candidate?: unknown, before?: number, offset = 0) {
  const request = scope.safeParse(input);
  if (!Number.isSafeInteger(offset) || offset<0 || offset>2147483400 || offset%200!==0) throw Error("Tranche invalide");
  if (!request.success || !splitStorageEnabled() || (before !== undefined && !z.number().int().positive().max(2147483647).safeParse(before).success))
    throw Error("Consultation indisponible.");
  const { societyId, leaseId } = request.data;
  if (!await isActiveBauxSociety(societyId))
    return { denied: true, versions: [], matches: [], limited: false, next: undefined };
  const expense = normalize(request.data.expense);
  try {
    await requireSocietyActionContext(societyId, { minRole:"GESTIONNAIRE", module:"baux", permission:"read" });
    await requireSocietyActionContext(societyId, { minRole:"GESTIONNAIRE", module:"charges", permission:"read" });
    await requireSocietyActionContext(societyId, { module:"documents", permission:"read" });
  } catch (error) {
    if (!(error instanceof ForbiddenError)) throw error;
    return { denied: true, versions: [], matches: [], limited: false, next: undefined };
  }
  const probe = candidate === undefined ? undefined : draft.parse(candidate);
  if (probe && (normalize(probe.file.expense) !== expense || "error" in splitExpense(probe.values, probe.file)))
    throw Error("Dossier incomplet.");
  const rows = await prisma.$queryRaw<{ expense:string; revision:number; recorded:Date; payload:unknown }[]>`
    WITH eligible AS (
      SELECT t.expense, t.revision, t.recorded, t.payload FROM "SplitTrial" t
      JOIN "Lease" l ON l.id=t.lease AND l."societyId"=t.society
      WHERE t.society=${societyId} AND t.lease=${leaseId} AND l."deletedAt" IS NULL
        AND l."leaseType"='COMMERCIAL_369' AND current_database()='fictif_baux' AND inet_server_addr() IS NULL
    )
    (SELECT * FROM eligible WHERE expense=${expense} AND revision <= ${before === undefined ? 2147483647 : before - 1}
      ORDER BY revision DESC LIMIT 21)
    UNION ALL
    (SELECT * FROM (SELECT DISTINCT ON (expense) * FROM eligible WHERE expense<>${expense}
      ORDER BY expense,revision DESC) latest ORDER BY recorded DESC,expense LIMIT 201 OFFSET ${offset})
    ORDER BY recorded DESC,expense,revision DESC`;
  const own = rows.filter(r => r.expense === expense).sort((a,b) => b.revision - a.revision);
  const others = rows.filter(r => r.expense !== expense).sort((a,b) => +b.recorded - +a.recorded);
  const versions = own.slice(0,20).map(row => {
    const data = draft.parse(row.payload);
    return { revision:row.revision, recorded:row.recorded.toISOString(), file:data.file, values:data.values };
  });
  const base = probe ?? versions[0];
  const matches = !base || before ? [] : others.slice(0,200).flatMap(row => {
    const data = draft.parse(row.payload);
    const comparison = compareItems(base, data);
    return comparison ? [{ ...comparison, expense:data.file.expense, revision:row.revision,
      total:data.values.total, date:data.file.incurred }] : [];
  });
  return { versions, matches, limited:others.length > 200, next:own.length > 20 ? versions[19].revision : undefined };
}
