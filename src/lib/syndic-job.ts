import {prisma} from "./prisma";
import {decrypt} from "./encryption";
import {collectPdf} from "./syndic-collect";
import {directAccount} from "./syndic-automatic";
import {browse,Pause} from "./syndic-browser";

export async function collectNext(){
  const now=new Date();
  const due={account:directAccount,secret:{not:null},portalUrl:{not:null},nextAt:{lte:now},resume:{not:"paused"},building:{society:{isDemo:false}}};
  const source=await prisma.syndicSource.findFirst({where:due,orderBy:[{nextAt:"asc"},{buildingId:"asc"}]});
  if(!source?.secret||!source.portalUrl)return null;
  const {societyId,buildingId,portalUrl,revision}=source;
  const target={societyId,buildingId,portalUrl,revision};
  const lease=new Date(now.getTime()+360000);
  const scope={...target,account:directAccount,building:{societyId,society:{isDemo:false}}};
  const claimed=await prisma.syndicSource.updateMany({where:{...due,...scope,nextAt:source.nextAt},
    data:{nextAt:lease,resume:"running",message:"Collecte en cours"}});
  if(!claimed.count)return null;
  const where={...scope,nextAt:lease};
  let imported=0;
  try{
    if(source.resume==="running")throw new Pause("Passage interrompu pendant la connexion. Vérifiez le portail avant de réactiver.");
    const access=JSON.parse(decrypt(source.secret));
    if(Object.entries(target).some(([k,v])=>access[k]!==v))throw new Pause("Accès à renouveler.");
    const result=await browse(access,source.page,source.position,async()=>{
      if(!await prisma.syndicSource.count({where}))throw Error();
    },async(name,bytes,text)=>{
      if(await collectPdf({...target,nextAt:lease},name,new Blob([new Uint8Array(bytes)]),text)==="imported")imported++;
    },async(page,position)=>{
      const saved=await prisma.syndicSource.updateMany({where,data:{page,position,resume:"reading"}});
      if(!saved.count)throw Error();
    });
    const warning=result.skipped?" · "+result.skipped+" PDF non lus ou sans référence confirmée":"";
    const message=(result.more?"Suite programmée":result.seen?"Passage terminé":"Aucune nouvelle ligne de charges reconnue")+
      " · "+imported+" ajout(s)"+warning;
    await prisma.syndicSource.updateMany({where,data:{checkedAt:new Date(),message,resume:"",
      ...(result.more?{}:{page:1,position:0}),nextAt:new Date(Date.now()+(result.more?300000:86400000))}});
    return {ok:true,imported};
  }catch(error){
    const reason=error instanceof Pause?error.message:"Accès ou lecture impossible. Vérifiez le portail avant de relancer.";
    await prisma.syndicSource.updateMany({where,data:{checkedAt:new Date(),resume:"paused",message:"Suspendue · "+reason}});
    return {ok:false,imported};
  }
}
