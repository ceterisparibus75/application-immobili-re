import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifier} from './sonde-http.mjs';
function mock(status,code,names){
 return async(u,o)=>{
   assert.equal(new URL(u).pathname,'/rest/v1/PortalDocumentGrant');assert.equal(new URL(u).searchParams.get('limit'),'0');
   assert.equal(o.headers['Accept-Profile'],'extensions');
   assert.equal(o.redirect,'error');
   return {status,json:async()=>({code,message:'schemas: '+names})};
 };
}
test('seuls les deux schémas attendus',async()=>assert.match(await verifier(mock(406,'PGRST106','public, graphql_public'),'test'),/PGRST106/));
for(const [status,code,names] of [[200,'',''],[401,'',''],[406,'PGRST106','public, graphql_public, extensions'],[406,'PGRST106','public'],[406,'autre','public, graphql_public'],[503,'','']]){
 test('alerte '+status+' '+code+' '+names,()=>assert.rejects(verifier(mock(status,code,names),'test')));
}
test('alerte réseau',()=>assert.rejects(verifier(async()=>{throw Error()},'test')));
test('format hébergé avec indication des schémas',async()=>assert.match(await verifier(async()=>({status:406,json:async()=>({code:'PGRST106',message:'Invalid schema: extensions',hint:'Only the following schemas are exposed: public, graphql_public'})}),'test'),/PGRST106/));
