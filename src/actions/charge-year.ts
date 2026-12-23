"use server";

import { revalidatePath } from "next/cache";
import { requireSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { chargeReviewInput } from "@/lib/charge-year";
import { annualCallsWhere, leaseOccupancyInPeriod } from "./charge-shared";

export async function saveChargeReview(societyId: string, input: unknown) {
  const parsed = chargeReviewInput.safeParse(input);
  if (!parsed.success) return { error: "Vérifiez la date et les montants. Pour calculer, documentez les contrôles en note. Les provisions externes exigent un montant HT, une référence et aucun écart en attente. Pour un décompte déjà adressé, référence et régularisation sont obligatoires. Pour autoriser le calcul, retirez les montants externes et le pointage." };
  const { leaseId, fiscalYear, version, ...data } = parsed.data;
  try {
    const { userId } = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"charge-reports:" + societyId}))`;
      const lease = await tx.lease.findFirst({
        where: { id: leaseId, societyId, deletedAt: null, lot: { building: { societyId } } },
        select: { startDate: true, endDate: true, exitDate: true, entryDate: true, status: true,
          chargeRegularizations: { where: { fiscalYear, societyId }, select: { isFinalized: true } },
          chargeYearReviews: { where: { fiscalYear } } },
      });
      if (!lease || !leaseOccupancyInPeriod(lease, new Date(fiscalYear,0,1),new Date(fiscalYear,11,31)))
        return { error: "Bail indisponible sur cet exercice." };
      if (lease.chargeRegularizations.some(r => r.isFinalized)) return { error: "Décompte déjà finalisé." };
      if(data.status==="IMPORTED" && await tx.invoice.findFirst({
        where:annualCallsWhere(societyId,leaseId,fiscalYear),select:{id:true}
      })) return {error:"Des appels internes existent. Vérifiez les factures avant de reprendre des provisions externes."};
      const prior = lease.chargeYearReviews[0];
      if ((prior?.version ?? 0) !== version) return { error: "Ce contrôle a changé. Rechargez la page." };
      if (prior?.status === "EXTERNAL" && data.status !== "EXTERNAL")
        return { error: "Un décompte déjà adressé ne peut pas être rouvert pour facturation." };
      const saved = prior
        ? await tx.chargeYearReview.update({where:{leaseId_fiscalYear:{leaseId,fiscalYear},version}, data:{...data,version:{increment:1}}})
        : await tx.chargeYearReview.create({data:{leaseId,fiscalYear,...data}});
      await tx.auditLog.create({data:{societyId,userId,entity:"ChargeYearReview",entityId:leaseId,
        action:prior?"UPDATE":"CREATE",details:{fiscalYear,version:saved.version,status:saved.status,previous:prior ? JSON.parse(JSON.stringify(prior)) : null}}});
      return {error:""};
    }, {isolationLevel:"ReadCommitted"});
    if (!result.error) revalidatePath("/charges/comptes-rendus");
    return result;
  } catch {
    return { error: "Enregistrement impossible. Vérifiez vos droits et actualisez le contrôle." };
  }
}
