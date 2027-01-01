const id=s=>typeof s==='string'&&s.trim()===s&&s.length>0
const instant=s=>id(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s
export function suivi(scope,demandes,reponses,maintenant){
 if(!id(scope.client)||!id(scope.societe)||!instant(maintenant))throw Error('Contexte requis')
 const local=x=>x.client===scope.client&&x.societe===scope.societe
 const dossiers=demandes.filter(local)
 const fils=new Set(),messages=new Map()
 for(const d of dossiers){
  if(![d.fil,d.fournisseur,d.ref,d.version].every(id)||fils.has(d.fil)||!instant(d.envoi)||d.envoi>maintenant||
    !instant(d.revue)||d.revue<d.envoi||!Array.isArray(d.attendus)||!d.attendus.length||
    !d.attendus.every(id)||new Set(d.attendus).size!==d.attendus.length)throw Error('Demande ambiguë')
  fils.add(d.fil)
 }
 for(const r of reponses.filter(local)){
  if(!fils.has(r.fil))continue
  if(!id(r.id)||!instant(r.date)||!Array.isArray(r.pieces))throw Error('Réponse incomplète')
  const avant=messages.get(r.id)
  if(avant&&JSON.stringify(avant)!==JSON.stringify(r))throw Error('Identifiant contradictoire')
  messages.set(r.id,r)
 }
 return dossiers.map(d=>{
  const motifs=new Set(),recus=new Set(),originaux=new Map()
  let humaines=0,auto=0,incertain=false
  for(const r of messages.values()){
   if(r.fil!==d.fil)continue
   if(r.date<d.envoi||r.date>maintenant){motifs.add('Chronologie à vérifier');continue}
   if(r.fournisseur!==d.fournisseur||r.ref!==d.ref){motifs.add('Correspondance incertaine');incertain=true;continue}
   if(r.type==='automatique'){auto++;continue}
   if(r.type==='rejet'){motifs.add('Échec de distribution');continue}
   if(r.type!=='humaine'){motifs.add('Nature de réponse inconnue');continue}
   humaines++
   if(r.version!==d.version){motifs.add('Ancienne version');continue}
   if(r.contestation)motifs.add('Contestation')
   if(r.declarePaye&&!r.pieces.some(p=>p.type==='paiement'&&id(p.trace)))motifs.add('Règlement déclaré sans preuve')
   for(const p of r.pieces){
    if(!id(p.trace)||!d.attendus.includes(p.type)){motifs.add('Annexe à identifier');continue}
    if(!originaux.has(p.trace))originaux.set(p.trace,new Set())
    originaux.get(p.trace).add(p.type)
   }
  }
  for(const types of originaux.values()){
   if(types.size!==1){motifs.add('Même justificatif sous plusieurs rubriques');continue}
   recus.add([...types][0])
  }
  const manquants=d.attendus.filter(t=>!recus.has(t))
  const statut=motifs.size?'À examiner':!manquants.length?'Justificatifs à contrôler':recus.size?'Réponse partielle':humaines?'Réponse sans justificatif':auto?'Accusé automatique':'En attente'
  return {ref:d.ref,statut,humaines,auto,manquants,motifs:[...motifs],revue:d.revue,priorite:incertain||motifs.size>0?0:maintenant>=d.revue?1:humaines?2:3}
 }).sort((a,b)=>a.priorite-b.priorite||a.revue.localeCompare(b.revue)||a.ref.localeCompare(b.ref))
}
