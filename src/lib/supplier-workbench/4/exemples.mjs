export const t=Date.parse('2027-01-05T09:00:00Z')
export const base={echeance:t,observation:t-600000,precedent:t-3400000,essai:t-3400000,fin:t-3398000,
 active:true,dediee:true,titulaire:true,boite:true,dossier:true,fournisseur:true,prochain:t-100000,
 solde:4,reservation:3,expiration:t+3600000,arret:t+3600000,utilise:40,plafond:500,reprise:true,
 sessions:0,precedentRailway:'completed',complet:true,borne:true}
export const cas=[
 ['Avant le départ',{}],
 ['Clôture non confirmée',{precedentRailway:'running'}],
 ['Créneau trop proche',{prochain:t+1000}],
 ['Réservation expirante',{expiration:t+120000}],
 ['Capacité épuisée',{utilise:500}],
 ['Passage absent',{observation:t+360000}],
 ['Passage sauté',{observation:t+360000,execution:'skipped'}],
 ['Lecture interrompue',{observation:t+240000,essai:t+180000,complet:false,borne:false}],
 ['Succès tardif',{observation:t+240000,essai:t+180000,fin:t+184000}],
 ['Intervalle vide',{observation:t+60000,essai:t+2000,fin:t+6000,vide:true}]
]
