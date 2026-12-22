import portals from "./syndic-portals.json";
export {portals};

export function resolvePortal(id:string,input:string){
  const found=portals.find(p=>p.id===id);
  if(!found)return null;
  if(found.url)return found;
  try{
    const url=new URL(input.trim());
    if(url.protocol!=="https:" || url.port || url.username || url.password || url.search || url.hash ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) || /\.(local|internal|localhost|test)$/.test(url.hostname) ||
      !/^\/[a-zA-Z0-9_./-]*$/.test(url.pathname))return null;
    return {...found,url:url.href};
  }catch{return null}
}

export function suggestPortal(label:string){
  if(/square habitat nord|citya nord/i.test(label))return "ndf";
  if(/syndic one/i.test(label))return "one";
  return portals.find(p=>p.url && label.toLowerCase().includes(p.name.split(" · ")[0]!.toLowerCase()) && !["ndf","one","eseis","viva","devaux"].includes(p.id))?.id??"";
}

export function classify(name:string,tags:string[]){
  const text=name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[_-]/g," ");
  // Un nom Foncia encode la période comptable et non la date de publication.
  const annual=/^(bilan charges|situation compte|rgdd n) (20\d\d)0101 (?:\2)1231\.pdf$/.exec(text);
  if(annual)return {kind:annual[1]==="bilan charges"?"STATEMENT":"PROOF",fiscalYear:Number(annual[2])};
  const settlement=/^apurement de charges (20\d\d)\.pdf$/.exec(text);
  if(settlement)return {kind:"STATEMENT",fiscalYear:Number(settlement[1])};
  const call=/appels?\s+(?:de\s+)?(?:fonds|provisions?|charges)/.test(text);
  const statement=!call && !/decompte (de )?gestion/.test(text) && /decompte|regularisation|repartition (des )?charges|rg cc/.test(text);
  const years=new Set(tags.map(t=>/^exercice[ -](20\d\d)$/i.exec(t)?.[1]).filter(Boolean));
  if(!call)for(const m of text.matchAll(/(?:exercice|decompte(?: annuel)?(?: (?:de |des )?charges)?|regularisation(?: des charges)?|rg cc)\s*(20\d\d)(?!\d)/g))years.add(m[1]);
  const allYears=new Set(text.match(/20\d\d/g));
  const fiscalYear=!call && years.size===1 && [...allYears].every(y=>years.has(y))?Number([...years][0]):null;
  return {kind:call?"CALL":statement?"STATEMENT":"PROOF",fiscalYear};
}
