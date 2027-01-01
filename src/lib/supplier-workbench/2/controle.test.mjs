const { test } = process.env.VITEST ? await import("vitest") : await import("node:test")
import a from 'node:assert/strict'
import {revue} from './revue.mjs'
import {scope,piece,debit,pieces,banque} from './exemples.mjs'
const p=piece('1'),d=debit('1')
const lire=(x={},ms=[d])=>revue(scope,[{...p,...x}],ms)[0]
test('01 · distinguer annexe et original',()=>{
 a.deepEqual(lire({preuves:[{...p.preuves[0],type:'annexe'}]}).motifs,['Original à retrouver'])
 a.deepEqual(lire().motifs,[])
})
test('02 · deuxième correction, seule la preuve courante compte',()=>{
 const version=v=>lire({rectificative:true,preuves:[...p.preuves,{...p.preuves[0],type:'remise',version:v}]})
 a.equal(version('v1').motifs.length,1);a.equal(version('v2').motifs.length,0)
})
test('03 · appel déjà classé et débit partiel',()=>{
 const x=lire({nature:'appel',classe:true},[{...d,cents:2500}])
 a.equal(x.ecart,7500);a.equal(x.motifs.length,2)
})
test('04 · identité métier répétée dans deux dossiers',()=>{
 const x=revue(scope,[p,{...p,id:'autre',candidats:[]}],[d])
 a.ok(x.every(i=>i.motifs.includes('Même pièce dans plusieurs dossiers')))
})
test('05 · ventilation, mois manquant ou répété et total',()=>{
 const mois=['2026-03','2026-04'],ventilation=mois.map(mois=>({mois,cents:5000}))
 a.deepEqual(lire({mois,ventilation}).motifs,[])
 for(const v of [[],[ventilation[0],ventilation[0]],[ventilation[0],{...ventilation[1],cents:4999}]])a.equal(lire({mois,ventilation:v}).motifs.length,1)
})
test('06 · empêcher de compter un débit déjà utilisé, un crédit ou un tiers',()=>{
 for(const z of [{affecte:true},{sens:'credit'},{ref:'autre'},{societe:'autre'},{client:'tiers'},{fournisseur:'autre'}])a.equal(lire({},[{...d,...z}]).ecart,null)
 a.throws(()=>lire({},[d,d]));a.throws(()=>lire({},[{...d,devise:'USD'}]))
})
test('07 · isoler le débit partagé',()=>{
 const x=revue(scope,[p,{...p,id:'autre'}],[d])
 a.ok(x.every(i=>i.ecart===null&&i.motifs.includes('Débit partagé entre pièces')))
})
test('08 · deux débits distincts, même référence, ou deux liens identiques',()=>{
 a.equal(lire({candidats:['d1','d1']}).ecart,0)
 const x=lire({candidats:['d1','d2']},[d,{...d,id:'d2'}])
 a.equal(x.ecart,-10000);a.ok(x.motifs.includes('Double débit possible'))
})
test('09 · partiel, total ou aucune preuve',()=>{
 a.equal(lire({},[{...d,cents:7273}]).ecart,2727);a.equal(lire().ecart,0)
 a.equal(lire({candidats:[]}).ecart,null)
})
test('10 · conserver le litige même à écart nul, aucune écriture',()=>{
 const avant=JSON.stringify([pieces,banque]),x=revue(scope,pieces,banque)
 a.ok(x.every(i=>i.statut==='Revue humaine'));a.equal(x.find(i=>i.id==='9').ecart,0)
 a.deepEqual(x.find(i=>i.id==='9').motifs,['Contestation ouverte'])
 a.equal(JSON.stringify([pieces,banque]),avant)
})
