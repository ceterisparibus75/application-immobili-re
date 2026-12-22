import portals from "./syndic-portals.json";

export const directAccount="direct-v1";
export function allowedOrigins(portal:string){
  if(!portal || !portals.some(p=>p.url===portal))return [];
  const origin=new URL(portal).origin;
  if(origin==="https://sqhndf.monespaceclient.immo")return [origin,"https://auth.monespaceclient.immo"];
  return origin==="https://myfoncia.com"?[origin,"https://my-foncia.fonciamillenium.net","https://login.my-foncia.fonciamillenium.net"]:[origin];
}

export function acceptsUrl(url:string,origins:string[]){
  try{
    const u=new URL(url);
    return u.protocol==="https:"&&!u.username&&!u.password&&origins.includes(u.origin);
  }catch{return false}
}

const fonciaApi=[
  "https://customer-portal-gateway.prod.fonciamillenium.net",
  "https://ms-gateway-customer-portal.prod.fonciamillenium.net",
];
export function allowsPortalApi(portal:string,url:string,type:string){
  return portal==="https://myfoncia.com/"&&(type==="fetch"||type==="xhr")&&acceptsUrl(url,fonciaApi);
}

export function normalize(value:string){
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
}

export function matchesReference(text:string,reference:string){
  const key=normalize(reference);
  return key.replaceAll(" ","").length>=6 && /\d/.test(key) && (" "+normalize(text)+" ").includes(" "+key+" ");
}

export function relevant(label:string){
  return /\b(rgdd|decomptes?|repartitions?|regularisations?|justificatifs?|factures?|charges|depenses|appels? de fonds|appels? de provisions)\b/.test(normalize(label));
}
