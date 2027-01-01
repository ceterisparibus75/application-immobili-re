export const scope={client:'DEMO',societes:['Atelier Alba','Studio Brume']}
export const p={client:'DEMO',boite:'A',message:'1',part:'1',sha256:'a'.repeat(64),type:'Facture',numero:'FA-001',fournisseur:'F',montant:10000,cibles:['Atelier Alba']}
export const jeux=[p,{...p,boite:'B'}, {...p,boite:'C'},p,
 ...[{type:'Appel',numero:'CH-01',cibles:['Studio Brume']},{numero:'FA-002',cibles:['Studio Brume']},{numero:'FA-003',cibles:[]},{numero:'FA-004'},{numero:'FA-004'},{numero:'FA-005',montant:null}].map((e,i)=>({...p,...e,message:String(i+2),sha256:'bcdef0'[i].repeat(64)}))]
export const r={phase:'termine',debut:Date.UTC(2026,11,30,7),succes:Date.UTC(2026,11,30,7,2),messages:9,fin:9,borne:9,attendu:Date.UTC(2026,11,30,8),maintenant:Date.UTC(2026,11,30,7,5)}
