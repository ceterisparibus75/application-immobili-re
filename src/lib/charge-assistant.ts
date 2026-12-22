import { parisDaysBetween } from "./paris-date";

export function annualTarget(year:number, override?:string|null) {
  return override || (year+1)+"-09-30";
}

export function reminderStage(day:string,now:Date) {
  const days=parisDaysBetween(now,new Date(day+"T12:00:00Z"));
  return days<0?"En retard":days===0?"Aujourd’hui":days<=7?"Sous 7 jours":days<=30?"Sous 30 jours":null;
}

export function clauseExcerpts(text:string|null) {
  const source=(text??"").replace(/\s+/g," ");
  const passages:string[]=[];
  const match=/charges? (?:locatives?|récupérables?|de copropriété)|taxe foncière|impôts et taxes|provisions? (?:sur|pour)|régularisation|répartition des charges|grosses réparations|article 606|charges et conditions|ordures ménagères|charges communes|charges,? impôts/gi;
  for(let m=match.exec(source);m && passages.length<6;m=match.exec(source)){
    passages.push(source.slice(Math.max(0,m.index-90),m.index+290));
    match.lastIndex=m.index+290;
  }
  return passages;
}

export function statementCandidate(text:string,year:number) {
  const normalized=text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return new RegExp("(^|[^0-9])"+year).test(normalized) &&
    (/decompte|rg[_ -]cc|arrete des comptes/.test(normalized) ||
      (/regularisation|repartition (des )?charges/.test(normalized) && !/appel (de )?(fonds|provisions)/.test(normalized)));
}

export function bankCoverage(payments:{amount:number;reconciliations:{amount:number;isValidated:boolean}[]}[]){
  const cents=(x:number)=>Math.round(x*100);
  const sum=payments.reduce((n,p)=>n+cents(p.amount),0);
  const validated=payments.map(p=>p.reconciliations.reduce((n,r)=>n+(r.isValidated?cents(r.amount):0),0));
  return {paid:sum/100,bank:validated.reduce((a,b)=>a+b,0)/100,
    complete:payments.length>0 && payments.every((p,i)=>cents(p.amount)>0 && cents(p.amount)===validated[i])};
}
