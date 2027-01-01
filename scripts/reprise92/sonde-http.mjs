// DECISION-PROPRIETAIRE-20270101-SURVEILLANCE. Exécution externe uniquement.
import {pathToFileURL} from 'node:url';
export async function verifier(fetcher,key){
  if (!key) throw Error('Configuration absente');
  const r=await fetcher('https://ffuhhujwysopwtynddgw.supabase.co/rest/v1/PortalDocumentGrant?select=id&limit=0',{
    method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),
    headers:{apikey:key,'Accept-Profile':'extensions',Accept:'application/json'}
  });
  if(r.status!==406) throw Error('Exposition à vérifier');
  const evidence=await r.json();
  if(evidence.code!=='PGRST106')throw Error('Refus non confirmé');
  const names=(evidence.hint ?? evidence.message)?.split(':').at(-1)?.split(',').map(x=>x.trim()).sort();
  if(names?.join(',')!=='graphql_public,public')throw Error('Périmètre modifié');
  return '406 PGRST106 graphql_public public';
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(await verifier(fetch,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY));}
  catch{console.error('::error::ALERTE MyGestia — exposition des schémas non conforme ou sonde indisponible');process.exitCode=1;}
}
