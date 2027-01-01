import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
test('surveillance isolée, refus persistants et retour normal sans transport',async()=>{
 const db=new PGlite();
 try{
 const sql=readFileSync(new URL('./surveillance.sql',import.meta.url),'utf8');
 // Pas d'extension réseau sur le moteur embarqué. Simuler uniquement sa présence.
 const guard=sql.slice(sql.indexOf('CREATE TABLE'),sql.indexOf('DO $patch$'))
   .replace("NOT EXISTS(SELECT FROM pg_extension WHERE extname='http' AND extnamespace='extensions'::regnamespace)","false");
 await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;
 CREATE SCHEMA mygestia_monitor; CREATE SCHEMA graphql_public;
 CREATE TABLE mygestia_monitor.health(checked_at timestamptz,status_code int,accepted_at timestamptz);
 INSERT INTO mygestia_monitor.health VALUES(NULL,200,now());`+guard);
 const ok=async()=> (await db.query('select mygestia_monitor.http_permitted() as ok')).rows[0].ok;
 assert.equal(await ok(),true);
 for(const role of ['anon','authenticated']){
  await db.exec('GRANT USAGE ON SCHEMA mygestia_monitor TO '+role);
  assert.equal(await ok(),false);
  await db.exec('REVOKE USAGE ON SCHEMA mygestia_monitor FROM '+role);
 }
 for(const ns of ['public','graphql_public']){
  await db.exec('CREATE FUNCTION '+ns+'.fictif() returns void language plpgsql as $$ BEGIN PERFORM extensions."http_get" /* témoin */ (NULL); END $$;');
  assert.equal(await ok(),false);
  await db.exec('DROP FUNCTION '+ns+'.fictif()');
 }
 assert.equal(await ok(),true);
 assert.deepEqual((await db.query('select reason,occurrences from mygestia_monitor.guard_refusal order by reason')).rows,[{reason:'HTTP',occurrences:2},{reason:'USAGE',occurrences:2}]);
 assert.equal((await db.query('select status_code=0 and accepted_at is null as ok from mygestia_monitor.health')).rows[0].ok,true);
 }finally{await db.close()}
});
