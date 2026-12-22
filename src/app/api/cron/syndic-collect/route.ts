import {NextRequest,NextResponse} from "next/server";
import {env} from "@/lib/env";
import {verifyCronSecret} from "@/lib/cron-auth";
import {cronJsonResponse} from "@/lib/cron-result";
import {collectNext} from "@/lib/syndic-job";

export const maxDuration=300;
export async function GET(req:NextRequest){
  if(!env.CRON_SECRET)return NextResponse.json({error:"Planification indisponible"},{status:500});
  if(!verifyCronSecret(req.headers.get("authorization")))return NextResponse.json({error:"Non autorisé"},{status:401});
  try{
    const result=await collectNext();
    return cronJsonResponse({imported:result?.imported??0},{succeeded:result?.ok?1:0,failed:result&&!result.ok?1:0});
  }catch{return NextResponse.json({error:"Collecte indisponible"},{status:500})}
}
