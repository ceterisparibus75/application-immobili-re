const { test } = process.env.VITEST ? await import("vitest") : await import("node:test")
import a from 'node:assert/strict'
import {etat,analyser,filtrer} from './suivi.mjs'
import {r,p,jeux,scope} from './exemples.mjs'
const lire=(...l)=>analyser(scope,l)
test('01 · distinguer zéro, démarrage et absence de preuve',()=>{
 a.equal(etat({...r,phase:'initial'}).dernier,null)
 a.equal(etat({...r,messages:0}).statut,'Réussi sans message')
 a.equal(etat({...r,fin:8}).statut,'À vérifier')
 a.equal(etat({...r,fin:8}).dernier,null)
})
test('02 · conserver la dernière réussite après coupure',()=>{
 const s=etat({...r,phase:'erreur',debut:r.attendu,pages:3})
 a.equal(s.statut,'Interrompu'); a.equal(s.dernier,r.succes)
})
test('03 · montrer uniquement les pages confirmées',()=>{
 a.equal(etat({...r,phase:'cours',pages:2}).reprise,2)
 a.equal(etat({...r,phase:'cours'}).reprise,null)
})
test('04 · signaler une échéance dépassée',()=>{
 a.equal(etat({...r,maintenant:r.attendu+900001}).retard,true)
 a.equal(etat({...r,maintenant:r.attendu+900000}).retard,false)
})
test('05 · décompte par société sans tiers',()=>{
 const s=lire(...jeux,{...p,client:'Z',message:'14'})
 a.deepEqual(s.compte.map(x=>[x.factures,x.appels]),[[1,0],[1,1]])
 a.equal(s.provenances,9);a.equal(s.revue,4)
 a.throws(()=>lire(p,{...p,sha256:'f'.repeat(64)}))
})
test('06 · isoler les destinataires incertains',()=>{
 for(const cibles of [[],['Tiers'],scope.societes,[scope.societes[1]]]){
 const x=lire(p,{...p,cibles,message:'2'}).lignes[0]
 a.equal(x.societe,null);a.equal(x.numero,null);a.ok(x.motifs.includes('Destinataire incertain'))
 }
})
test('07 · indiquer les informations manquantes',()=>{
 for(const champ of ['montant','numero','fournisseur'])a.equal(lire({...p,[champ]:null}).revue,1)
 a.equal(lire({...p,type:'Inconnu'}).revue,1)
})
test('08 · copies et reprise de même source',()=>{
 const s=lire(...jeux,...jeux)
 a.equal(s.copies,2);a.equal(s.originaux,7);a.equal(s.lignes[0].preuves,3)
})
test('09 · formats distincts ou montant corrigé à comparer',()=>{
 const alt={...p,sha256:'1'.repeat(64),part:'2'}
 a.equal(lire(p,alt).revue,2)
 a.equal(lire(p,{...alt,montant:11000}).revue,2)
 a.equal(lire(p,{...alt,cibles:['Studio Brume']}).revue,0)
 a.equal(lire(p,{...alt,fournisseur:'autre'}).revue,0)
})
test('10 · filtrer par société, revue, type et copies',()=>{
 const s=lire(...jeux)
 a.equal(filtrer(s.lignes,'','revue').length,4)
 a.equal(filtrer(s.lignes,'Atelier Alba','revue').length,3)
 a.equal(filtrer(s.lignes,'Studio Brume','Appel').length,1)
 a.equal(filtrer(s.lignes,'','copies').length,1)
})
