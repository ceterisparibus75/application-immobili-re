const { test } = process.env.VITEST ? await import("vitest") : await import("node:test")
import a from 'node:assert/strict'
import {diagnostic} from './diagnostic.mjs'
import {base,t} from './exemples.mjs'
const lire=x=>diagnostic({...base,...x})
test('01 · source et périmètre',()=>{for(const k of ['active','dediee','titulaire','boite','dossier','fournisseur'])a.equal(lire({[k]:false}).admissible,false)})
test('02 · date de départ autorisée et marge',()=>{a.equal(lire({}).margeMs,100000);a.ok(lire({prochain:t}).admissible);a.ok(!lire({prochain:t+1}).admissible)})
test('03 · vérifier les deux soldes',()=>{for(const k of ['solde','reservation'])for(const n of [0,null,-1])a.ok(!lire({[k]:n}).admissible)})
test('04 · préserver strictement les deux minutes',()=>{for(const k of ['expiration','arret']){a.ok(!lire({[k]:t+120000}).admissible);a.ok(lire({[k]:t+120001}).admissible)}})
test('05 · bloquer un plafond atteint ou inconnu',()=>{for(const utilise of [500,501,null])a.ok(!lire({utilise}).admissible)})
test('06 · empêcher une reprise sans repère',()=>{a.ok(!lire({reprise:false}).admissible);a.throws(()=>lire({precedent:t}))})
test('07 · distinguer la session en base du statut Railway',()=>{a.equal(lire({sessions:0,precedentRailway:'running'}).reserves.length,1);a.equal(lire({sessions:1,precedentRailway:'running'}).reserves.length,2)})
test('08 · distinguer retard et saut confirmé',()=>{const observation=t+300000;a.equal(lire({observation}).reserves.length,1);a.equal(lire({observation,execution:'skipped'}).reserves.length,2)})
test('09 · écarter un ancien succès ou une reprise incomplète',()=>{const observation=t+6000,essai=t+1000;for(const z of [{},{essai},{essai,fin:t+2000,borne:false},{essai,fin:t+9000},{essai,fin:t+3000,complet:false}])a.ok(!lire({observation,...z}).succes)})
test('10 · confirmer le nouveau passage et distinguer un intervalle vide',()=>{const x=lire({observation:t+240000,essai:t+180000,fin:t+184000,vide:true});a.equal(x.retardMs,180000);a.equal(x.etat,'Terminé sans arrivage');a.ok(x.succes)})
