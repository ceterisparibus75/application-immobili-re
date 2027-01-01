// Entrées déjà autorisées par le serveur. Cette projection ne confère aucun accès.
export function etat(r) {
 const valide=x=>Number.isSafeInteger(x)&&x>0
 const complet=r.fin===r.borne && Number.isSafeInteger(r.fin) && r.fin>=0
 const statut=r.phase==='initial'?'Initialisé':r.phase==='erreur'?'Interrompu':
   r.phase==='cours'?'En cours':r.phase==='termine'&&complet&&valide(r.succes)&&
   r.succes>=r.debut&&Number.isSafeInteger(r.messages)&&r.messages>=0?
   (r.messages===0?'Réussi sans message':'Réussi'):'À vérifier'
 return {statut,dernier:valide(r.succes)&&r.phase!=='initial'&&
   (statut.startsWith('Réussi')||r.succes<r.debut)?r.succes:null,
   reprise:['Interrompu','En cours'].includes(statut)&&Number.isSafeInteger(r.pages)&&r.pages>=0?r.pages:null,
   retard:valide(r.attendu)&&valide(r.maintenant)&&r.maintenant>r.attendu+15*60000&&
   !(valide(r.succes)&&r.succes>=r.attendu&&statut.startsWith('Réussi'))}
}
const cle=(...v)=>JSON.stringify(v)
const ok=x=>typeof x==='string'&&x.trim()!==''
export function analyser(scope,entrees) {
 const {client,societes}=scope
 if(!ok(client)||!Array.isArray(societes)||!societes.length||!societes.every(ok)||new Set(societes).size!==societes.length)throw Error('Périmètre incomplet')
 const sources=new Map(), groupes=new Map(), ref=new Map()
 for(const p of entrees){
   if(p.client!==client)continue
   if(![p.boite,p.message,p.part,p.sha256].every(ok)||!/^[a-f0-9]{64}$/.test(p.sha256))throw Error('Provenance incomplète')
   const key=cle(p.boite,p.message,p.part)
   const sig=cle(p.sha256,p.cibles,p.type,p.fournisseur,p.numero,p.montant)
   if(sources.has(key)&&sources.get(key)!==sig)throw Error('Source contradictoire')
   if(sources.has(key))continue
   sources.set(key,sig)
   const cible=Array.isArray(p.cibles)&&p.cibles.length===1&&societes.includes(p.cibles[0])?p.cibles[0]:null
   const x=groupes.get(p.sha256)??{societe:cible,type:p.type,numero:p.numero,preuves:0,motifs:new Set()}
   x.preuves++
   if(!cible||cible!==x.societe){x.societe=null;x.motifs.add('Destinataire incertain')}
   if(!['Facture','Appel'].includes(p.type))x.motifs.add('Document à identifier')
   if(!ok(p.fournisseur)||!ok(p.numero)||!Number.isSafeInteger(p.montant)||p.montant<=0)x.motifs.add('Données incomplètes')
   const identite=cle(p.type,p.numero,p.fournisseur,p.montant)
   if(x.identite&&x.identite!==identite)x.motifs.add('Lectures contradictoires')
   x.identite=identite
   groupes.set(p.sha256,x)
 }
 for(const x of groupes.values()){
   if(!x.societe||x.motifs.size)continue
   const [,numero,fournisseur]=JSON.parse(x.identite)
   const k=cle(x.societe,x.type,fournisseur,numero.trim().toUpperCase())
   if(ref.has(k)){
     const autre=ref.get(k)
     const motif=x.identite===autre.identite?'Doublon possible':'Référence à comparer'
     autre.motifs.add(motif);x.motifs.add(motif)
   }else ref.set(k,x)
 }
 const lignes=[...groupes.values()].map(({societe,type,numero,preuves,motifs})=>({
   societe,type,numero:societe?numero:null,preuves,motifs:[...motifs]
 }))
 const compte=societes.map(s=>({societe:s,factures:0,appels:0}))
 for(const l of lignes)if(!l.motifs.length)compte.find(c=>c.societe===l.societe)[l.type==='Facture'?'factures':'appels']++
 return {lignes,compte,provenances:sources.size,originaux:lignes.length,copies:sources.size-lignes.length,revue:lignes.filter(x=>x.motifs.length).length}
}
export function filtrer(lignes,societe,mode){
 return lignes.filter(x=>(!societe||x.societe===societe)&&(!mode||(mode==='revue'?x.motifs.length>0:mode==='copies'?x.preuves>1:x.type===mode)))
}
