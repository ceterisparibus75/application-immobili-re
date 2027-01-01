export const scope={client:'DEMO',societe:'Atlas'}
export const date=j=>new Date(Date.UTC(2026,11,j,10)).toISOString()
export const d={...scope,fil:'fil1',fournisseur:'F',ref:'FA-01',version:'2',envoi:date(2),revue:date(6),attendus:['facture','paiement']}
export const r={...scope,fil:d.fil,fournisseur:'F',ref:d.ref,version:'2',id:'message1',date:date(4),type:'humaine',pieces:[{type:'facture',trace:'pdf1'}]}
export const liste=[null,{type:'automatique'},{type:'rejet'},{pieces:[]},{},{version:'1'},{declarePaye:true},{contestation:true},{pieces:[...r.pieces,{type:'paiement',trace:'pdf2'}]},{fournisseur:'Inconnu'}]
export const demandes=liste.map((_,i)=>({...d,fil:'d'+i,ref:'FA-'+(101+i),revue:date(6+i)}))
export const reponses=liste.flatMap((x,i)=>x?[{...r,id:'m'+i,fil:demandes[i].fil,ref:demandes[i].ref,...x}]:[])
