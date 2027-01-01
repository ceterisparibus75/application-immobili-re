// Projection documentaire en lecture seule. Les montants sont en centimes EUR.
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0
const positif=n=>Number.isSafeInteger(n)&&n>0
export function revue(scope,pieces,mouvements){
 const {client,societe}=scope
 if(!id(client)||!id(societe))throw Error('Périmètre requis')
 const local=x=>x.client===client&&x.societe===societe
 const index=rows=>{
  const m=new Map()
  for(const x of rows.filter(local)){
   if(!id(x.id)||m.has(x.id)||x.devise!=='EUR'||!positif(x.cents))throw Error('Contrôler le périmètre, la devise et les identifiants')
   m.set(x.id,x)
  }
  return m
 }
 const P=index(pieces),M=index(mouvements),liens=new Map(),orig=new Map()
 for(const p of P.values()){
   if(!id(p.fournisseur)||!id(p.ref)||!id(p.version)||!Array.isArray(p.candidats)||!Array.isArray(p.preuves))throw Error('Pièce incomplète')
   for(const k of new Set(p.candidats)){
     if(!liens.has(k))liens.set(k,new Set())
     liens.get(k).add(p.id)
   }
   const key=JSON.stringify([p.fournisseur,p.ref,p.version,p.nature])
   if(!orig.has(key))orig.set(key,new Set())
   orig.get(key).add(p.id)
 }
 const tot=ns=>ns.reduce((s,n)=>{if(!Number.isSafeInteger(s+n))throw Error('Somme hors limite');return s+n},0)
 return [...P.values()].map(p=>{
   const motifs=[]
   const preuve=type=>p.preuves.some(e=>e.type===type&&e.piece===p.id&&e.version===p.version&&id(e.trace))
   if(!preuve('original'))motifs.push('Original à retrouver')
   if(p.rectificative&&!preuve('remise'))motifs.push('Remise de la version actuelle à prouver')
   if(p.nature==='appel'&&p.classe)motifs.push('Déjà classé chez le syndic')
   if(orig.get(JSON.stringify([p.fournisseur,p.ref,p.version,p.nature])).size>1)motifs.push('Même pièce dans plusieurs dossiers')
   if(p.mois){
     const rows=p.ventilation??[]
     if(!Array.isArray(p.mois)||!p.mois.length||new Set(p.mois).size!==p.mois.length||
       !Array.isArray(rows)||p.mois.length!==rows.length||rows.some(l=>!positif(l.cents))||
       !p.mois.every(m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m)&&rows.filter(l=>l.mois===m).length===1)||
       tot(rows.map(l=>l.cents))!==p.cents)motifs.push('Ventilation mensuelle à justifier')
   }
   const ids=[...new Set(p.candidats)]
   let amb=false
   const eligibles=[]
   for(const k of ids){
     const m=M.get(k)
     if(!m||m.fournisseur!==p.fournisseur||m.ref!==p.ref||m.sens!=='debit'||m.affecte){
       motifs.push('Débit indisponible ou à identifier');amb=true;continue
     }
     if(liens.get(k).size>1){motifs.push('Débit partagé entre pièces');amb=true;continue}
     eligibles.push(m.cents)
   }
   const somme=tot(eligibles)
   if(eligibles.filter(n=>n===p.cents).length>1)motifs.push('Double débit possible')
   if(somme>p.cents)motifs.push('Excédent à expliquer')
   if(!ids.length)motifs.push('Aucun débit documenté')
   if(p.litige)motifs.push('Contestation ouverte')
   const ecart=amb||!eligibles.length?null:p.cents-somme
   if(ecart>0)motifs.push('Paiement partiel possible')
   return {id:p.id,ref:p.ref,cents:p.cents,ecart,motifs:[...new Set(motifs)],statut:'Revue humaine'}
 })
}
