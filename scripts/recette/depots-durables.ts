import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prisma as db } from "../../src/lib/prisma";
import { reservePA, finishPA } from "../../src/lib/pa-attempt";

async function run() {
  assert.match(process.env.DATABASE_URL ?? "", /^postgresql:\/\/commun_test@localhost:57757\/postgres\?host=\/private\/tmp\/pg-portalnav\.[a-zA-Z0-9]+$/);
  const marker = readFileSync(process.env.PGHOST + "/recette", "utf8");
  assert.equal(marker, "depots-fictifs");
  assert.deepEqual(await db.$queryRaw`SELECT current_setting('listen_addresses') AS listen`, [{listen:""}]);
  const attempt = (id:string,channel:"PA"|"CHORUS"="PA",society="A",number=id) =>
    reservePA(society,id,number,"agent",channel);
  if (process.argv[2] === "apres") {
    assert.equal(await db.auditLog.count(),0);
    for(const id of ["lost","sent","refused","old","cancel","race","legacy"]) {
      for (const channel of ["PA","CHORUS"] as const) assert.equal(await attempt(id,channel),null);
    }
    assert.equal(await db.auditLog.count(),0);
    console.log("Après redémarrage, 14 reprises refusées et zéro tentative ajoutée.");
    return;
  }
  assert.equal(await db.invoice.count(),0);
  await db.user.create({data:{id:"agent",email:"agent@example.invalid",passwordHash:"fictif"}});
  for (const id of ["A","B"]) {
    await db.society.create({data:{id,ownerId:"agent",name:"Exemple "+id,addressLine1:"Rue fictive",postalCode:"69001",city:"Lyon",legalForm:"SAS",taxRegime:"IS",vatRegime:"TVA"}});
    await db.tenant.create({data:{id,societyId:id,email:id+"@example.invalid",entityType:"PERSONNE_PHYSIQUE",firstName:"Test",lastName:"Fictif"}});
  }
  for(const id of ["lost","sent","refused","old","cancel","race","legacy","second","rollback"]) {
    const societyId=id==="second"?"B":"A", invoiceNumber=id==="second"?"lost":id;
    await db.invoice.create({data:{id,societyId,tenantId:societyId,invoiceNumber,status:id==="cancel"?"ANNULEE":"VALIDEE",invoiceType:"APPEL_LOYER",totalHT:100,totalVAT:20,totalTTC:120,issueDate:new Date(),dueDate:new Date()}});
    if (id!=="old" && id!=="legacy") await db.depositReservation.create({data:{invoiceId:id,societyId,invoiceNumber,state:"READY"}});
  }
  assert.equal(await attempt("old"),null);
  assert.equal(await attempt("cancel"),null);
  assert.equal(await attempt("lost","PA","B"),null);
  assert.equal(await attempt("lost","PA","A","autre"),null);
  await assert.rejects(db.depositReservation.create({data:{invoiceId:"duplicate",societyId:"A",invoiceNumber:"lost",state:"READY"}}),{code:"P2002"});
  const [a,b]=await Promise.all([attempt("race"),attempt("race","CHORUS")]);
  assert.equal(Number(!!a)+Number(!!b),1);
  assert(await attempt("lost"));
  assert(await attempt("second","CHORUS","B","lost"));
  const sent=await attempt("sent"); assert(sent);
  await assert.rejects(finishPA({...sent,channel:"CHORUS"},{flowId:"unexpected"}));
  await assert.rejects(finishPA({...sent,attempt:7},{flowId:"late"}));
  await finishPA(sent,{flowId:"TEST"});
  await assert.rejects(finishPA(sent,{refusalBy:"agent"}));
  assert.equal((await db.invoice.findUniqueOrThrow({where:{id:"sent"}})).einvoiceXmlUrl,"TEST");
  const refused=await attempt("refused"); assert(refused);
  await finishPA(refused,{refusalBy:"agent"});
  await assert.rejects(finishPA(refused,{flowId:"late"}));
  assert.equal(await attempt("refused"),null);
  await db.$executeRaw`ALTER TABLE "AuditLog" ADD CONSTRAINT fixture_failure CHECK ("entityId" <> 'rollback')`;
  await assert.rejects(attempt("rollback"));
  assert.equal((await db.depositReservation.findUniqueOrThrow({where:{invoiceId:"rollback"}})).state,"READY");
  assert.equal(await db.auditLog.count({where:{entityId:"rollback"}}),0);
  console.log("Concurrence, isolation, refus, tardivité, absence de preuve et annulation atomique conformes.");
  const now=new Date("2028-01-01T00:00:00Z");
  const source=readFileSync("src/app/api/cron/data-retention-cleanup/route.ts","utf8");
  const fragment=source.slice(source.indexOf("const oneYearAgo ="),source.indexOf("// 2. GdprRequest"));
  assert.match(fragment,/prisma.auditLog.deleteMany/);
  const purge = new Function("prisma","now","YEAR_MS","return (async()=>{"+fragment+"return auditDeleted})()");
  const day=86400000;
  await db.auditLog.updateMany({data:{createdAt:new Date(now.getTime()-365*day)}});
  const count=await db.auditLog.count();assert.equal(count,6);
  assert.equal(await purge(db,now,365*day),0);
  assert.equal(await attempt("lost"),null);
  assert.equal(await purge(db,new Date(now.getTime()+day),365*day),count);
  assert.equal(await attempt("lost","CHORUS"),null);
  assert.equal(await db.auditLog.count(),0);
  console.log("J+365, six traces conservées. J+366, six purgées. Changement de canal bloqué.");
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
