// Observation pure, sans connexion ni action. Horaires Unix en millisecondes.
const entier=n=>Number.isSafeInteger(n)&&n>=0
const positif=n=>entier(n)&&n>0
export function diagnostic(s){
 const {echeance:t,observation:now,precedent:prev,essai,fin}=s
 if(![t,now,prev].every(positif)||prev>=t||prev>now)throw Error('Chronologie invalide')
 const blocages=[],reserves=[]
 if(!['active','dediee','titulaire','boite','dossier','fournisseur'].every(k=>s[k]===true))blocages.push('Source à vérifier')
 if(!positif(s.prochain)||s.prochain>t)blocages.push('Délai entre passages')
 if(!positif(s.solde)||!positif(s.reservation))blocages.push('Passages indisponibles')
 if(![s.expiration,s.arret].every(n=>positif(n)&&n>t+120000))blocages.push('Fenêtre insuffisante')
 if(!entier(s.utilise)||!positif(s.plafond)||s.utilise>=s.plafond)blocages.push('Capacité insuffisante')
 if(s.reprise!==true)blocages.push('Repère à vérifier')
 const admissible=blocages.length===0
 if(!entier(s.sessions))reserves.push('Sessions inconnues')
 else if(s.sessions>0)reserves.push('Session du lecteur ouverte')
 if(s.precedentRailway==='running')reserves.push('Fin Railway non confirmée')
 else if(s.precedentRailway!=='completed')reserves.push('Vérifier le passage précédent')
 const courant=positif(essai)&&essai>=t&&essai<=now
 const succes=courant&&positif(fin)&&fin>=essai&&fin<=now&&s.complet===true&&s.borne===true
 let etat=now<t?'À venir':courant?'Tentative observée':'Départ non observé'
 if(succes)etat=s.vide===true?'Terminé sans arrivage':'Terminé'
 else if(courant&&s.complet===false)etat='Reprise à contrôler'
 if(!courant&&now>=t+300000)reserves.push('Retard à examiner')
 if(saut(s,now,t,courant))reserves.push('Passage signalé comme sauté')
 if((positif(essai)&&essai>now)||(positif(fin)&&fin>now))reserves.push('Horodatage futur')
 return {etat,admissible,blocages,reserves,margeMs:positif(s.prochain)?t-s.prochain:null,
   retardMs:courant?essai-t:null,succes}
}
function saut(s,now,t,courant){return now>=t&&!courant&&s.execution==='skipped'}
