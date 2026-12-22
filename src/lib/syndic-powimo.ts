import {prisma} from "./prisma";
import {downloadDocumentFile,readPdfText} from "./document-fulltext";
import {isSocietyDocumentPath} from "./storage-paths";

function identifiers(texts:string[]){
  const values=texts.map(text=>/identifiant\s+extranet\s*:\s*([\w.-]{5,64})(?=\s|$)/i.exec(text)?.[1]);
  return values;
}

export function confirmedNoticeLogin(texts:string[]){
  const [a,b]=identifiers(texts);
  const dates=texts.map(t=>t.match(/\b\d{2}\/\d{2}\/\d{4}\b/)?.[0]);
  const refs=new Set(texts.flatMap(t=>t.match(/\bS\.\d{4}\.\d{5}\b/g)??[]));
  return dates.every(Boolean)&&dates[0]!==dates[1]&&refs.size===1&&texts.every(t=>/appels? de provisions/i.test(t)&&/\bS\.\d{4}\.\d{5}\b/.test(t))&&texts.length===2&&texts[0]!==texts[1]&&a&&a===b&&texts.every(t=>t.match(/identifiant\s+extranet/gi)?.length===1)?a:null;
}

export function checkNotices(texts:string[],login:string){
  const values=identifiers(texts);
  if(values.length!==2||!values[0]||!values[1])return "Comparaison des deux appels indisponible.";
  if(values[0]!==values[1])return "Identifiants différents entre les deux appels.";
  return values[0]===login.trim()?"Identifiant conforme aux deux appels.":
    "Identifiant différent des deux appels. Vérifiez si vous utilisez un alias.";
}

export async function powimoNotices(societyId:string,buildingId:string){
  const rows=await prisma.charge.findMany({where:{societyId,buildingId,

    OR:["provision","appel de fonds"].map(contains=>({description:{contains,mode:"insensitive" as const}}))},
    select:{invoiceUrl:true,extraInvoiceUrls:true},orderBy:[{date:"desc"},{id:"desc"}],take:30});
  const texts:string[]=[];
  let scanned=0;
  for(const path of new Set(rows.flatMap(r=>[r.invoiceUrl,...r.extraInvoiceUrls]))){
    if(texts.length===2||scanned>=4)break;
    if(!isSocietyDocumentPath(path,societyId,"supplier-invoices"))continue;
    scanned++;
    const file=await downloadDocumentFile(path,6000);
    if(file.ok&&file.buffer.length<=20*1024*1024&&file.buffer.toString("ascii",0,5)==="%PDF-")
    {
      const text=await readPdfText(file.buffer,{timeoutMs:8000});
      if(/squarehabitat-ndf|citya-ndf|square habitat nord de france|citya nord de france/i.test(text)
        &&/identifiant\s+extranet/i.test(text)&&!texts.includes(text))texts.push(text);
    }
  }
  return texts;
}

export async function comparePowimo(societyId:string,buildingId:string,login:string){
  return checkNotices(await powimoNotices(societyId,buildingId),login);
}
