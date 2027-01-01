"use server";

import { prisma } from "@/lib/prisma";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { isActiveBauxSociety } from "@/lib/baux-society";
import { computeLeaseEndDate } from "@/lib/lease-creation";
import { z } from "zod";

export async function neighborLeases(input: unknown) {
  const { societyId, lots, date, months } = z.object({
    societyId:z.string().min(1), lots:z.array(z.string().min(1)).min(1).max(200),
    date:z.string().date(), months:z.number().int().min(1).max(1200)
  }).parse(input);
  if (!await isActiveBauxSociety(societyId) ||
      !await getOptionalSocietyActionContext(societyId,{module:"baux",permission:"read"})) return null;
  const from = new Date(date);
  const items = await prisma.lease.findMany({
    where:{societyId,deletedAt:null,startDate:{lte:computeLeaseEndDate(from,months)},
      AND:[{OR:[{lotId:{in:lots}},{leaseLots:{some:{lotId:{in:lots}}}}]},
        {OR:[{exitDate:{gte:from}},{exitDate:null,OR:[{endDate:{gte:from}},
          {status:{in:["EN_COURS","CONTENTIEUX"]}}]}]}]},
    select:{id:true,leaseNumber:true,startDate:true,status:true},
    orderBy:[{startDate:"desc"},{id:"asc"}],take:21,
  });
  return items.map(x=>({...x,startDate:x.startDate.toISOString().slice(0,10)}));
}
