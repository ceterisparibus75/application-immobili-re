const { test } = process.env.VITEST ? await import("vitest") : await import("node:test")
import a from 'node:assert/strict'
import {suivi} from './suivi.mjs'
import {d,r,date,scope,demandes,reponses} from './exemples.mjs'
const lire=(...rs)=>suivi(scope,[d],rs,date(8))[0]
test('01 · cloisonner client, société et fil',()=>{
 for(const z of [{client:'tiers'},{societe:'autre'},{fil:'tiers'}])a.deepEqual(lire({...r,...z}),lire())
 a.throws(()=>suivi(scope,[d,d],[r],date(8)))
})
test('02 · ne pas attribuer une réponse incertaine',()=>{
 for(const z of [{ref:'autre'},{fournisseur:'autre'}])a.equal(lire({...r,...z}).humaines,0)
})
test('03 · isoler les messages hors période',()=>{
 for(const j of [1,9])a.ok(lire({...r,date:date(j)}).motifs.includes('Chronologie à vérifier'))
})
test('04 · dédupliquer les copies sans écraser un conflit',()=>{
 a.deepEqual(lire(r,r),lire(r));a.throws(()=>lire(r,{...r,pieces:[]}))
})
test('05 · distinguer accusé, rejet et réponse',()=>{
 a.equal(lire({...r,type:'automatique'}).statut,'Accusé automatique')
 a.deepEqual(lire({...r,type:'rejet'}).motifs,['Échec de distribution'])
 a.equal(lire({...r,pieces:[]}).statut,'Réponse sans justificatif')
})
test('06 · suivre les pièces manquantes sur réponses successives',()=>{
 a.deepEqual(lire(r).manquants,['paiement'])
 const x=lire(r,{...r,id:'suivant',pieces:[{type:'paiement',trace:'pdf2'}]})
 a.equal(x.statut,'Justificatifs à contrôler');a.equal(x.humaines,2)
})
test('07 · exclure les anciennes versions',()=>{
 a.deepEqual(lire({...r,version:'1'}).manquants,d.attendus)
})
test('08 · ne pas compter une même preuve sous deux rubriques',()=>{
 a.deepEqual(lire({...r,pieces:[...r.pieces,{type:'paiement',trace:'pdf1'}]}).manquants,d.attendus)
})
test('09 · conserver contestation et paiement déclaré sans preuve',()=>{
 const x=lire({...r,declarePaye:true,contestation:true})
 a.equal(x.motifs.length,2);a.equal(x.priorite,0)
})
test('10 · trier sans modifier, ni envoi ni clôture',()=>{
 const avant=JSON.stringify([demandes,reponses])
 const v=suivi(scope,demandes,reponses,date(8))
 a.equal(v.length,10);a.ok(v.every((x,i)=>!i||x.priorite>=v[i-1].priorite))
 a.equal(lire().priorite,1);a.equal(suivi(scope,[d],[],date(3))[0].priorite,3)
 a.equal(avant,JSON.stringify([demandes,reponses]))
})
