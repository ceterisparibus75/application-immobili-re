export const euro=(n:number)=> (n/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
export const cents=(n:number)=>Math.round(n*100);
export function money(text:string) {
  const clean=text.trim().replace(",",".");
  return /^-?\d{1,10}(\.\d{1,2})?$/.test(clean)?cents(Number(clean)):null;
}
export function net(n:number,r:number,c:number,due:number){
  return {amount:n+r-c,delta:n+r-c-due,ok:c>=0 && n+r-c===due};
}
const day=(s:string)=>Date.parse(s+"T00:00:00Z")/86400000;
const print=(d:number)=>new Date(d*86400000).toISOString().slice(0,10);
export function portion(from:string,to:string,year:number,value:number) {
  const first=day(from),last=day(to),days=last-first+1;
  if(!Number.isFinite(days)||days<=0)return null;
  const before=Math.max(0,Math.min(days,day(year+"-01-01")-first));
  const until=Math.max(0,Math.min(days,day((year+1)+"-01-01")-first));
  // Différence entre cumuls arrondis pour ne jamais distribuer deux fois un centime.
  const share=Math.round(value*until/days)-Math.round(value*before/days);
  return {days,covered:until-before,share,rounding:share-Math.round(value*(until-before)/days)};
}
export type Range={start:string,end:string};
export function calendar(year:number,start:string,end:string,holders:Range[]){
  const a=day(year+"-01-01"),b=day(year+"-12-31"),left=Math.max(a,day(start)),right=Math.min(b,day(end));
  const segments:{kind:string,start:string,end:string,count:number}[]=[];
  const ranges=holders.map(h=>({start:day(h.start),end:day(h.end)}));
  for(let i=a;i<=b;i++){
    const count=ranges.filter(h=>h.start<=i&&h.end>=i).length;
    const kind=i<left||i>right?"Hors bail":!holders.length?"Historique non renseigné":count===0?"Sans titulaire":count>1?"Chevauchement":"Couvert";
    const prev=segments.at(-1);
    if(prev?.kind===kind){prev.end=print(i);prev.count++;}
    else segments.push({start:print(i),end:print(i),kind,count:1});
  }
  return segments;
}
export function settlement(total:number,paid:number,credit:number,grouped:boolean){
  const balance=total-paid-credit;
  return {balance,label:[grouped?"Groupé":"Individuel",balance<0?"excédent":balance===0?"soldé":paid>0?"partiel":"à justifier"].join(" · ")};
}
export function proposedSlot(name:string,kind?:string){
  if(kind==="STATEMENT"||/décompte|decompte/i.test(name))return "Annuel";
  const quarter=name.match(/(?:^|[^a-z0-9])(?:T|Q)\s*([1-4])\b/i)?.[1];
  return quarter?"T"+quarter:kind==="CALL"?"Trimestre à préciser":"Autre";
}
export const slots=["T1","T2","T3","T4","Annuel"];
export function missing(filled:string[]){return slots.filter(s=>!filled.includes(s));}
export function taxRisk(label:string,items:string[]){
  const pattern=/\b(?:teom|tf|taxes?|fonci[eè]re)\b/i;
  return pattern.test(label)&&items.some(t=>pattern.test(t));
}
export function changes(previous:Record<string,string>,now:Record<string,string>){
  return Array.from(new Set([...Object.keys(previous),...Object.keys(now)])).flatMap(id=>
    previous[id]===now[id]?[]:[{id,status:!previous[id]?"Ajout":!now[id]?"Retrait":"Modification"}]);
}
export function linkDecision(doc:{leaseId:string|null,tenantId:string|null,lotId:string|null,buildingId:string|null},target:{id:string,tenantId:string,lots:{id:string,buildingId:string}[]},lotId:string){
  const lot=target.lots.find(l=>l.id===lotId);
  if(!lot||doc.buildingId&&doc.buildingId!==lot.buildingId||doc.lotId&&doc.lotId!==lotId||doc.leaseId&&doc.leaseId!==target.id||doc.tenantId&&doc.tenantId!==target.tenantId)return "Incompatible";
  if(!doc.leaseId&&doc.tenantId!==target.tenantId)return "Visibilité à examiner";
  return doc.lotId===lotId&&doc.leaseId===target.id?"Déjà lié":"Confirmer";
}
export function checkDraft(rows:{slot:string,valid:boolean,proof:boolean}[]){
  const absent=missing(rows.map(r=>r.slot));
  if(absent.length)return "Pièces manquantes · "+absent.join(", ");
  if(rows.some(r=>!r.proof))return "Justificatif inaccessible";
  if(rows.some(r=>!r.valid))return "Données à confirmer";
  return "";
}

export function unitKey(value:string){
  return value.trim().normalize("NFC").toLocaleUpperCase("fr-FR");
}
type Copro={totalTantiemes:number,lots:{lotNumber:string,tantiemes:number}[]};
export function unitReview(copro:Copro|null,numbers:string[]){
  const matches=new Map<string,number[]>();
  const local=new Map<string,number>();
  for(const entry of copro?.lots??[]){
    const k=unitKey(entry.lotNumber);
    if(!matches.has(k))matches.set(k,[]);
    matches.get(k)!.push(entry.tantiemes);
  }
  for(const n of numbers)local.set(unitKey(n),(local.get(unitKey(n))||0)+1);
  const total=copro?.totalTantiemes??null;
  const sum=copro?.lots.reduce((a,b)=>a+b.tantiemes,0)??null;
  return {total,sum,lookup:(number:string)=>{
    const key=unitKey(number);
    const found=matches.get(key)??[];
    const ambiguous=found.length>1||(local.get(key)??0)>1;
    const value=found[0];
    const reason=ambiguous?"Correspondance ambiguë":!key||!found.length?"Lot non rapproché":
      !total||total<0||value<0||value>total?"Clé incohérente":"";
    return {reason,units:reason?null:value};
  }};
}
export function compareUnits(text:string,value:number|null,total:number|null){
  if(!text)return "";
  const n=Number(text);
  if(!/^\d+$/.test(text)||!Number.isSafeInteger(n)||total===null||total<=0||n>total)
    return "Entier attendu entre 0 et "+(total??"le total");
  return value===null?"Rapprochement à confirmer":"Écart en unités · "+(n-value);
}

export async function verifyParts(ids:string[],verify:(chunk:string[])=>Promise<Record<string,string>|null>){
  const unique=[...new Set(ids)];
  const all:Record<string,string>=Object.create(null);
  for(let offset=0;offset<unique.length;offset+=100){
    const part=await verify(unique.slice(offset,offset+100));
    if(!part)return null;
    Object.assign(all,part);
  }
  return all;
}

type Edition={id:string,versionNumber:number,versionOf:string|null};
export function families(files:Edition[]){
  const byId=new Map(files.map(f=>[f.id,f]));
  const current=new Map<string,Edition>();
  const conflicts=new Set<string>();
  for(const f of files){
    const root=f.versionOf??f.id;
    const original=byId.get(root);
    if(!original||original.versionOf!==null)continue;
    const prev=current.get(root);
    if(!prev||prev.versionNumber<f.versionNumber){
      current.set(root,f);conflicts.delete(root);
    }else if(prev.versionNumber===f.versionNumber)conflicts.add(root);
  }
  return (f:Edition)=>{
    const root=f.versionOf??f.id;
    return conflicts.has(root)?undefined:current.get(root)?.id;
  };
}
