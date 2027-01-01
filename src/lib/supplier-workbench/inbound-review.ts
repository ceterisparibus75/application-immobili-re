export type InboundRow = {
  name:string;state:string;attempts:number;review?:boolean;received?:string;
  timing?:ReturnType<typeof retryWindow>;anchor?:string;
};
type Policy={max:number;grace:number;stale:number;delay:(attempts:number)=>number};
type FileState={status:string;attempts:number;senderReviewRequired:boolean;createdAt:Date;lastAttemptAt:Date|null};
// Projection sur le serveur, avec les mêmes constantes que la tâche. Aucune relance.
export function retryWindow(file:FileState,now:Date,policy:Policy) {
  const count=file.attempts;
  if(file.senderReviewRequired)return {kind:"sender"} as const;
  if(!Number.isSafeInteger(count)||count<0||!Number.isSafeInteger(policy.max)||policy.max<1)
    return {kind:"unknown"} as const;
  if(count>=policy.max)return {kind:"limit"} as const;
  const start=file.createdAt.getTime(), last=file.lastAttemptAt?.getTime(), current=now.getTime();
  if(!Number.isFinite(start)||!Number.isFinite(current)||start>current||
    (last!==undefined&&(!Number.isFinite(last)||last>current||last<start)))return {kind:"unknown"} as const;
  const left=policy.max-count;
  if(file.status==="PROCESSING"){
    if(last===undefined)return {kind:"unknown"} as const;
    return {kind:current-last>=policy.stale?"stale":"busy",left} as const;
  }
  if(file.status==="RECEIVED")return {kind:current-(last??start)>=policy.grace?"waiting":"grace",left} as const;
  if(file.status!=="ERROR")return {kind:"unknown"} as const;
  const after=last===undefined?current:last+policy.delay(count);
  if(!Number.isSafeInteger(after))return {kind:"unknown"} as const;
  return {kind:after<=current?"due":"later",left,minutes:Math.ceil((after-current)/60000)} as const;
}
export const inboxChoices=["Expéditeur à examiner","En erreur","Essais épuisés","Traitement prolongé",
  "Délai écoulé","Horaire à vérifier","Noms répétés"];
const names=(s:string)=>s.trim().normalize("NFC").toLowerCase();
export function inboxReview(files:InboundRow[]){
  const counts=new Map<string,number>();
  for(const f of files){const n=names(f.name);if(n)counts.set(n,(counts.get(n)??0)+1);}
  return files.map(f=>{
    const t=f.timing;
    const tags:string[]=[], notes:string[]=[];
    const error=f.state==="ERROR";
    if(error){tags.push(inboxChoices[1]);notes.push("En erreur · "+f.attempts+(f.attempts===1?" tentative":" tentatives"));}
    if(f.received)notes.push("Reçue le "+f.received);
    if(f.review||t?.kind==="sender"){
      tags.push(inboxChoices[0]);notes.push("Examen administrateur requis avant reprise");
    }else{
      if(t&&"left" in t)notes.push("Essais disponibles au maximum · "+t.left);
      switch(t?.kind){
        case "limit":tags.push(inboxChoices[2]);notes.push("Limite automatique atteinte, vérifier le dernier résultat");break;
        case "grace":notes.push("Réception récente, délai initial en cours");break;
        case "busy":notes.push("Traitement en cours");break;
        case "stale":tags.push(inboxChoices[3]);notes.push("Traitement prolongé, vérifier avant toute reprise");break;
        case "waiting":case "due":tags.push(inboxChoices[4]);notes.push("Délai écoulé, passage à confirmer");break;
        case "later":notes.push("Délai minimal restant à l’ouverture · "+t.minutes+" min");break;
        default:tags.push(inboxChoices[5]);notes.push("Horaire à vérifier");
      }
    }
    if((counts.get(names(f.name))??0)>1){tags.push(inboxChoices[6]);notes.push("Nom répété sur la page, comparer les originaux");}
    const href=f.anchor&&/^piece-recue-\d+$/.test(f.anchor)?"#"+f.anchor:undefined;
    return {title:f.name,detail:notes.join(" · "),tags,href,action:"Repérer dans la liste",
      incident:error||!!f.review||tags.some(x=>[inboxChoices[0],inboxChoices[2],inboxChoices[3],inboxChoices[5]].includes(x)),
      priority:tags.includes(inboxChoices[0])?0:tags.includes(inboxChoices[2])?1:error?2:tags.includes(inboxChoices[3])?3:4};
  });
}
export function inboxHref(listHref:string,page:number){
  const [path,query]=listHref.split("?");
  if(path!=="/banque/factures-fournisseurs"||!Number.isSafeInteger(page)||page<1||page>10000)
    throw Error("Page de réception invalide");
  const params=new URLSearchParams(query);
  params.set("inboxPage",String(page));
  return path+"?"+params.toString()+"#pieces-non-importees";
}
