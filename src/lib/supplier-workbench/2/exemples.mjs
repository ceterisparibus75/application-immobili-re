export const scope={client:'DEMO',societe:'Alba'}
const base={...scope,devise:'EUR',fournisseur:'F',cents:10000}
export const piece=(id,extra={})=>({...base,id,ref:'F-'+id,version:'v2',nature:'facture',preuves:[{type:'original',piece:id,version:'v2',trace:'demo'}],candidats:['d'+id],...extra})
export const debit=(i,extra={})=>({...base,id:'d'+i,ref:'F-'+i,sens:'debit',...extra})
export const pieces=[piece('1',{preuves:[]}),piece('2',{rectificative:true}),piece('3',{nature:'appel',classe:true}),piece('4'),piece('4b',{ref:'F-4',candidats:['d4']}),piece('5',{mois:['2026-03','2026-04']}),piece('6'),piece('7',{candidats:['d7','d7b']}),piece('8'),piece('9',{litige:true}),piece('10')]
export const banque=['1','2','3','4','5','6','7','8','9','10'].map(i=>debit(i,{affecte:i==='6',cents:i==='8'?6000:10000})).concat(debit('7',{id:'d7b'}))
