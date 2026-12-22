import {NextResponse} from "next/server";
import {env} from "@/lib/env";
import {prisma} from "@/lib/prisma";
import {verifyCronSecret} from "@/lib/cron-auth";
import {cronJsonResponse} from "@/lib/cron-result";
import {syncBuilding} from "@/lib/syndic-sync";

export const maxDuration=300;
export async function GET(req:Request){
  if(!env.CRON_SECRET || !verifyCronSecret(req.headers.get("authorization")))return NextResponse.json({error:"Accès refusé"},{status:401});
  const end=Date.now()+190000;
  const due=await prisma.syndicSource.findMany({where:{nextAt:{lte:new Date()},building:{society:{isDemo:false}}},
    orderBy:{nextAt:"asc"},take:40,select:{societyId:true,buildingId:true}});
  let failed=0,succeeded=0;
  for(const source of due){
    if(Date.now()>end)break;
    try{
      const result=await syncBuilding(source.societyId,source.buildingId);
      if(result.error)failed++;else succeeded++;
    }catch{failed++}
  }
  return cronJsonResponse({failed,succeeded},{failed,succeeded});
}
