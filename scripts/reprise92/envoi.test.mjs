// @vitest-environment node
// Profils par SET LOCAL ROLE sur le banc embarqué. Aucun transport externe.
import {it,expect,vi} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {connectPgliteDatabase} from '@/test/pglite-database';
import {archivePdf} from '@/lib/pdf-archive';
import {readInvoiceOriginal} from '@/lib/invoice-original';

let prisma;
const files=new Map();
vi.mock('@/lib/env',()=>({env:{SUPABASE_STORAGE_BUCKET:'documents'}}));
vi.mock('@/lib/society-storage',()=>({downloadSocietyStorageFile:async path=>({buffer:files.get(path)})}));
vi.mock('@/lib/pdf-evidence-db',()=>({
  withPdfWriter:(s,i,fn)=>scoped('w',s,i,fn),
  withPdfEvidence:(s,i,fn)=>scoped('r',s,i,fn)
}));
function scoped(kind,s,id,fn){
  return prisma.$transaction(async tx=>{
    const role='pdf_'+kind+'_'+createHash('md5').update(s).digest('hex').slice(0,24);
    await tx.$executeRawUnsafe('SET LOCAL ROLE '+role);
    await tx.$queryRawUnsafe("SELECT set_config('app.current_society_id',$1,true)",s);
    const ok=await tx.invoice.findFirst({where:{id,societyId:s},select:{id:true}});
    if(!ok){if(kind==='w')throw Error('périmètre');return null;}
    return fn(tx);
  });
}
it('facture, envoi simulé, quittance et séparation des originaux après interruption',async()=>{
 const db=new PGlite({extensions:{pg_trgm}});
 const migrations=readdirSync('prisma/migrations').filter(x=>/^\d{14}_/.test(x)).sort();
 expect(migrations).toHaveLength(92);
 for(const m of migrations)await db.exec(readFileSync('prisma/migrations/'+m+'/migration.sql','utf8'));
 const bench=await connectPgliteDatabase(db);
 prisma=bench.prisma;
 try{
 await db.exec('CREATE ROLE mygestia_pra_reader LOGIN;CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;');
 for(const t of ['Invoice','AuditLog','EmailDeliveryProof','Document'])await db.exec('ALTER TABLE public."'+t+'" ENABLE ROW LEVEL SECURITY');
 for(const s of ['A','B']){
   await prisma.society.create({data:{id:s,name:'Test '+s,legalForm:'SCI',addressLine1:'Test',city:'Test',postalCode:'00000',taxRegime:'IS',vatRegime:'FRANCHISE'}});
   await prisma.tenant.create({data:{id:'T'+s,societyId:s,entityType:'PERSONNE_PHYSIQUE',firstName:'Test',lastName:s,email:s+'@example.invalid'}});
 }
 await db.exec(execFileSync('sh',['scripts/reprise92/installer.sh']).toString());
 let calls=0;
 const storage={storage:{from:()=>({upload:async(p,b)=>{
    calls++;expect(files.has(p)).toBe(false);files.set(p,b);
    if(calls===3)throw Error('accusé perdu');
    return {error:null};
 }})}};
 const sent=[];
 for(const s of ['A','B']){
 for(const n of [1,2,3]){
  const id=s+n, invoiceType=n===1?'APPEL_LOYER':'QUITTANCE';
  const inv=await prisma.invoice.create({data:{id,societyId:s,tenantId:'T'+s,invoiceNumber:'TEST-'+n,invoiceType,status:n===1?'VALIDEE':'PAYE',issueDate:new Date('2027-01-01Z'),dueDate:new Date('2027-01-10Z'),totalHT:100,totalVAT:0,totalTTC:100}});
  const pdf=await PDFDocument.create();pdf.addPage().drawText(invoiceType+' '+id);
  const bytes=Buffer.from(await pdf.save());
  const run=()=>archivePdf(storage,'documents',inv,bytes,'Test.pdf',n===1?'envoi':'generation');
  if(n===3 && s==='A'){
   await expect(run()).rejects.toThrow();
   await expect(run()).rejects.toThrow();
   expect(calls).toBe(3);continue;
  }
  const result=await run();
  if(n===1){
   const sentAt=new Date();
   const mail={to:s+'@example.invalid',attachment:Buffer.from(result.bytes)};
   sent.push(mail);
   expect(mail.attachment.equals(bytes)).toBe(true);
   await prisma.emailDeliveryProof.create({data:{societyId:s,entityType:'INVOICE',entityId:id,invoiceId:id,tenantId:'T'+s,recipientEmail:mail.to,subject:'Simulation',sentAt,attachmentStoragePath:result.path,attachmentSha256:result.sha256,evidence:{invoiceNumber:inv.invoiceNumber,invoiceType,route:'/api/invoices/[id]/send-email',pdfReservationId:result.reservationId,wasAlreadySent:false}}});
   await prisma.invoice.update({where:{id},data:{sentAt,status:'ENVOYEE',fileUrl:result.path}});
  }
  const current=await prisma.invoice.findUniqueOrThrow({where:{id}});
  expect(Buffer.from(await readInvoiceOriginal(current)).equals(bytes)).toBe(true);
  const other=s==='A'?'B':'A';
  expect(await readInvoiceOriginal({...current,societyId:other})).toBeNull();
  await expect(archivePdf(storage,'documents',{...current,societyId:other},bytes,'Test.pdf','generation')).rejects.toThrow('périmètre');
 }
 }
 expect(sent).toHaveLength(2);expect(calls).toBe(6);
 expect((await db.query('SELECT (SELECT count(*) FROM lct_private.pdf_closed) c,(SELECT count(*) FROM lct_private.pdf_pending) p')).rows).toEqual([{c:5,p:1}]);
 }finally{await bench.close();}
});
