// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { inspectWorkflow } from "@/actions/workflow-review";
import { reviewVersion } from "@/lib/workflow-review-live";
import Page from "@/app/(app)/workflows/page";
import { WorkflowReview } from "@/app/(app)/workflows/_components/workflow-review";
import type { InspectAction } from "@/app/(app)/workflows/_components/workflow-review-live";

const session=vi.hoisted(()=>({user:"alice",society:"Atlas",db:null as unknown}));
vi.mock("@/lib/prisma",()=>({get prisma(){return session.db}}));
vi.mock("@/lib/auth",()=>({auth:async()=>session.user?{user:{id:session.user}}:null}));
vi.mock("@/lib/auth-session",()=>({getFullSession:async()=>session.user?{user:{id:session.user}}:null}));
vi.mock("next/headers",()=>({cookies:async()=>({get:(name:string)=>name==="active-society-id"?{value:session.society}:undefined})}));
vi.mock("@/app/(app)/workflows/_components/workflow-actions",()=>({WorkflowActions:()=>null}));
vi.mock("@/app/(app)/workflows/_components/workflow-create-dialog",()=>({WorkflowCreateDialog:()=>null}));
vi.mock("@/app/(app)/workflows/_components/workflows-empty-state",()=>({WorkflowsEmptyState:()=>null}));

let pg:PgliteDatabase;
const start="2026-03-20T08:00:00.000Z";
const journal=(societyId:string)=>({
  version:2,attempts:2,firstStartedAt:start,context:{societyId,entityId:"privé"},
  plan:[{id:"mail",type:"send_email",config:{body:"privé"}}],
  results:[{stepId:"mail",status:"uncertain",startedAt:start,error:"privé"}],
});
beforeAll(async()=>{
  pg=await createPgliteDatabase();
  session.db=pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  for(const id of ["alice","bob","reader"])
    await pg.prisma.user.create({data:{id,email:id+"@example.test",name:id,passwordHash:"fixture"}});
  for(const id of ["Atlas","Boréal"]){
    await pg.prisma.society.create({data:{id,name:id,ownerId:id==="Atlas"?"alice":"bob",
      addressLine1:"Rue Exemple",city:"Lyon",postalCode:"69001",legalForm:"SAS",taxRegime:"IS",vatRegime:"TVA"}});
    await pg.prisma.workflow.create({data:{id,societyId:id,name:"Exemple",trigger:{type:"manual"},steps:[],
      runs:{create:{id:"privé-"+id,status:"FAILED",createdAt:new Date(start),startedAt:new Date(start),
        completedAt:new Date("2026-03-20T09:00:00.000Z"),stepResults:journal(id)}}}});
  }
  for(const userId of ["bob","reader"]) await pg.prisma.userSociety.create({
    data:{userId,societyId:"Atlas",role:userId==="reader"?"LECTURE":"ADMIN_SOCIETE"},
  });
},60000);
afterAll(async()=>{await pg?.close()});

function panel(tree:unknown):InspectAction|undefined {
  if(Array.isArray(tree)) return tree.map(panel).find(Boolean);
  if(!tree || typeof tree!=="object") return;
  const node=tree as {type?:unknown;props?:{children?:unknown;inspectAction?:InspectAction}};
  if(node.type===WorkflowReview)return node.props?.inspectAction;
  return panel(node.props?.children);
}
async function at(user:string,society:string){
  session.user=user;
  session.society=society;
  return panel(await Page());
}

it("page et action liées au même compte et à la même société, sans modifier le journal",async()=>{
  const before=await pg.prisma.workflowRun.findMany({orderBy:{id:"asc"}});
  const alice=(await at("alice","Atlas"))!;
  const response=await alice("review");
  expect(response).toMatchObject({society:"Atlas",channel:"Courriel",position:1});
  expect(JSON.stringify(response)).not.toContain("privé");
  const bob=(await at("bob","Atlas"))!;
  expect(await alice("review")).toBeNull();
  expect(await bob("silence")).toMatchObject({society:"Atlas"});
  const other=(await at("bob","Boréal"))!;
  expect(await bob("retry")).toBeNull();
  expect(await other("retry")).toMatchObject({society:"Boréal"});
  expect(await at("reader","Atlas")).toBeUndefined();
  expect(await alice("silence")).toBeNull();
  session.user="";
  expect(await bob("review")).toBeNull();
  expect(await pg.prisma.workflowRun.findMany({orderBy:{id:"asc"}})).toEqual(before);
  expect(await pg.prisma.notification.count()).toBe(0);
});

it("un retrait du droit après affichage suspend la réponse",async()=>{
  const read=(await at("bob","Atlas"))!;
  const where={userId:"bob",societyId:"Atlas"};
  await pg.prisma.userSociety.updateMany({where,data:{role:"LECTURE"}});
  try { expect(await read("review")).toBeNull(); }
  finally {await pg.prisma.userSociety.updateMany({where,data:{role:"ADMIN_SOCIETE"}})}
});

it("détecte une exécution active même ancienne, un conflit de date et une exécution plus récente",async()=>{
  const read=(await at("alice","Atlas"))!;
  for(const [status,date] of [["RUNNING","2026-01-01"],["FAILED",start],["COMPLETED","2026-05-01"]] as const){
    const row=await pg.prisma.workflowRun.create({data:{status,workflowId:"Atlas",createdAt:new Date(date)}});
    try {expect(await read("review")).toBeNull()}
    finally {await pg.prisma.workflowRun.delete({where:{id:row.id}})}
  }
});

it("une modification invisible du contenu invalide la proposition, une entrée arbitraire est refusée",async()=>{
  const read=(await at("alice","Atlas"))!;
  const wf=await pg.prisma.workflow.findUniqueOrThrow({where:{id:"Atlas"},include:{runs:true}});
  const version=reviewVersion("alice","Atlas",wf.id,wf.updatedAt,wf.runs[0]);
  expect(await inspectWorkflow("Atlas",version,"unknown" as never)).toBeNull();
  expect(await inspectWorkflow("Boréal",version,"review")).toBeNull();
  const changed=journal("Atlas");
  changed.plan[0].config.body="autre";
  const where={id:wf.runs[0].id};
  await pg.prisma.workflowRun.update({where,data:{stepResults:changed}});
  try {expect(await read("review")).toBeNull()}
  finally {await pg.prisma.workflowRun.update({where,data:{stepResults:journal("Atlas")}})}
});
