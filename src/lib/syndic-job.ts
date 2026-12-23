import {comparePowimo} from "./syndic-powimo";
import {randomUUID} from "node:crypto";
import {prisma} from "./prisma";
import {decrypt} from "./encryption";
import {collectPdf} from "./syndic-collect";
import {directAccount} from "./syndic-automatic";
import {browse,Pause} from "./syndic-browser";

type RequestRun={societyId:string;buildingId:string;revision:string;userId:string;mode:"test"|"manual"};

export async function collectNext(){
  const job=await claimCollection();
  return job?job.execute():null;
}

export async function claimCollection(request?:RequestRun){
  const now=new Date();
  const enabled={account:directAccount,secret:{not:null},portalUrl:{not:null}};
  const filter=request?{societyId:request.societyId,buildingId:request.buildingId,revision:request.revision,
    building:{societyId:request.societyId,society:{isDemo:false}}}:
    {nextAt:{lte:now},resume:{not:"paused"},building:{society:{isDemo:false}}};
  const found=await prisma.syndicSource.findFirst({where:{...enabled,...filter},orderBy:[{nextAt:"asc"},{buildingId:"asc"}]});
  if(!found?.secret||!found.portalUrl)return null;
  const source={...found,secret:found.secret,portalUrl:found.portalUrl};
  const {societyId,buildingId,portalUrl,revision,secret}=source;
  const active=["running","reading","testing"].includes(source.resume);
  if(active&&source.nextAt>now)return null;
  const target={societyId,buildingId,portalUrl,revision};
  const lease=new Date(now.getTime()+360000);
  const scope={...target,account:directAccount,building:{societyId,society:{isDemo:false}}};
  const mode=request?.mode??"scheduled";
  const test=mode==="test";
  const runId=randomUUID();
  const snapshot={...scope,nextAt:source.nextAt,resume:source.resume,checkedAt:source.checkedAt};
  if(!request&&["running","testing"].includes(source.resume)){
    // Le journal conserve le passage initial, sans simuler une seconde connexion.
    await prisma.syndicSource.updateMany({where:snapshot,data:{resume:"paused",checkedAt:now,
      message:"Suspendue · Connexion interrompue. Vérifiez le portail avant de relancer."}});
    return null;
  }
  const claimed=await prisma.$transaction(async tx=>{
    const lock=await tx.syndicSource.updateMany({where:snapshot,
      data:{nextAt:lease,resume:test?"testing":"running",message:test?"Test en cours":"Collecte en cours"}});
    if(!lock.count)return false;
    await tx.auditLog.create({data:{id:runId,societyId,userId:request?.userId,entity:"SyndicRun",entityId:buildingId,
      action:"CREATE",details:{mode,label:source.label,revision,lease:lease.toISOString()}}});
    return true;
  });
  if(!claimed)return null;
  const where={...scope,nextAt:lease};
  let comparison="";
  let imported=0,duplicates=0;
  const warnings:Record<string,number>={};
  async function finish(ok:boolean,message:string,more=false){
    if(comparison)message=comparison+" "+message;
    return prisma.$transaction(async tx=>{
      const paused=test&&source.resume==="paused";
      const data=!ok?{checkedAt:new Date(),resume:"paused",message:"Suspendue · "+message}:
        test?{checkedAt:new Date(),resume:paused?"paused":"",nextAt:source.nextAt,
          message:message+(paused?" · Collecte suspendue, lancez une synchronisation pour reprendre.":"")}:
        {checkedAt:new Date(),message,resume:"",...(more?{}:{page:1,position:0}),
          nextAt:new Date(Date.now()+(more?300000:86400000))};
      const saved=await tx.syndicSource.updateMany({where,data});
      const success=!!saved.count&&ok;
      await tx.auditLog.create({data:{societyId,entity:"SyndicRunResult",entityId:runId,action:"UPDATE",
        details:{buildingId,ok:success,message:saved.count?data.message:"Accès modifié pendant le passage.",duplicates,warnings}}});
      return {ok:success,imported};
    });
  }
  async function execute(){
    let phase="Lecture de l’accès enregistré impossible. Vérifiez la configuration.";
    try{
      const access=JSON.parse(decrypt(secret));
      if(Object.entries(target).some(([k,v])=>access[k]!==v))throw new Pause("Accès à renouveler.");
      if(portalUrl==="https://sqhndf.monespaceclient.immo/"&&mode!=="scheduled"){
        comparison=await comparePowimo(societyId,buildingId,access.login).catch(()=>"Lecture des appels indisponible.");
      }
      phase="Le navigateur de collecte n’a pas pu ouvrir le portail.";
      const result=await browse(access,source.page,source.position,async()=>{
        if(!await prisma.syndicSource.count({where}))throw Error();
      },async(name,bytes,text)=>{
        phase="Dépôt du PDF dans la GED impossible.";
        if(test)throw Error();
        if(await collectPdf({...target,nextAt:lease,runId},name,new Blob([new Uint8Array(bytes)]),text)==="imported")imported++;
        else duplicates++;
      },async(page,position)=>{
        phase="Enregistrement de la progression interrompu.";
        const saved=await prisma.syndicSource.updateMany({where,data:{page,position,resume:"reading"}});
        if(!saved.count)throw Error();
        phase="Lecture de la liste de documents interrompue.";
      },test,reason=>{warnings[reason]=(warnings[reason]??0)+1});
      if(test)return finish(true,"Connexion réussie · Menu Documents détecté");
      if(Object.keys(warnings).some(key=>key.startsWith("Téléchargement impossible"))){
        await prisma.syndicSource.updateMany({where,data:{page:source.page,position:source.position}});
        return finish(false,"Téléchargement incomplet. Les originaux déjà archivés seront conservés à la reprise.");
      }
      const warning=result.skipped?" · "+result.skipped+" PDF non lus ou sans référence confirmée":"";
      const message=(result.more?"Suite programmée":result.seen?"Passage terminé":"Aucune nouvelle ligne de charges reconnue")+
        " · "+imported+" ajout(s) · "+duplicates+" doublon(s)"+warning;
      return finish(true,message,result.more);
    }catch(error){
      return finish(false,error instanceof Pause?error.message:phase);
    }
  }
  return {runId,execute};
}
