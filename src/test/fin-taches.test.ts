// @vitest-environment node
import { beforeAll, afterAll, vi, it, expect } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { assignWorkItem, setWorkItemState } from "@/actions/work-items";
import { watchedAssignmentKeys, workQueueSnapshot } from "@/lib/work-queue";
import Page from "@/app/(app)/a-traiter/page";
import { WorkItemRow } from "@/app/(app)/a-traiter/_components/work-item-row";
import { WorkExecution } from "@/app/(app)/a-traiter/_components/work-execution";
const state = vi.hoisted(() => ({ user: "alice", db: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: state.user } }) }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: state.user } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-society-id": "s" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/webhooks/delivery", () => ({ emitWebhookEvent: vi.fn() }));
let pg: PgliteDatabase;
const assign = (itemKey: string, assigneeId: string | null, expectedAssignmentId: string | null = null) =>
  assignWorkItem("s", { itemKey, assigneeId, expectedAssignmentId });
const page = (action?: string, volet = "assignees") =>
  Page({ searchParams: Promise.resolve({ volet, action }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function nodes(tree: any, type: any): any[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((x) => nodes(x, type));
  return tree.type === type ? [tree.props] : nodes(tree.props?.children, type);
}
beforeAll(async () => {
  pg = await createPgliteDatabase();
  const db = (state.db = pg.prisma);
  await pg.db.exec("SET session_replication_role = origin");
  for (const id of ["alice", "bob", "reader", "withoutDashboard", "other"])
    await db.user.create({ data: { id, email: id + "@example.test", name: id, passwordHash: "fixture" } });
  const address = { addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001" };
  await db.society.create({
    data: {
      id: "s",
      ownerId: "alice",
      name: "Test",
      ...address,
      legalForm: "SAS",
      taxRegime: "IS",
      vatRegime: "TVA",
    },
  });
  for (const userId of ["bob", "reader", "withoutDashboard"])
    await db.userSociety.create({
      data: {
        societyId: "s",
        userId,
        role: userId === "reader" ? "LECTURE" : "GESTIONNAIRE",
        ...(userId === "withoutDashboard" ? { modulePermissions: { baux: ["read", "write"] } } : {}),
      },
    });
  for (const id of ["atlas","boreal"]) await db.building.create({
    data:{id,societyId:"s",name:id,...address,country:"France",buildingType:"BUREAU"},
  });
  const day = new Date();
  day.setUTCHours(12,0,0,0);
  for(let i=1;i<=13;i++) await db.diagnostic.create({data:{
    id:"diag-"+i,buildingId:i===13?"atlas":"boreal",type:"DPE",performedAt:day,
    expiresAt:new Date(+day + (i===13?90:i)*86400000),
  }});
},60000);
afterAll(async()=>{await pg?.close()});

it("L07 et L06 · 13 lignes, masquage, nouvelle attribution et notification simulée par occurrence",async()=>{
  const keys=Array.from({length:13},(_,i)=>"diagnostic_expiring:diag-"+(i+1));
  const target=keys[12];
  for(const key of keys) expect((await assign(key,"bob")).success).toBe(true);
  // Maquette locale de la boîte de Bob, sans écriture de notification.
  const notices=new Map<string,{key:string,read:boolean}>();
  async function observe(){
    const rows=await pg.prisma.workItemState.findMany({where:{societyId:"s",userId:"bob",status:"ASSIGNED"}});
    for(const row of rows) if(!notices.has(row.id)) notices.set(row.id,{key:row.itemKey,read:false});
  }
  state.user="bob";
  const first=nodes(await page(),WorkItemRow).find(r=>r.item.itemKey===target).item.assignmentId;
  await observe();
  expect(notices.size).toBe(13);
  notices.get(first)!.read=true;
  expect((await setWorkItemState("s",{itemKey:target,action:"ignore",reason:"Revue fictive"})).success).toBe(true);
  expect(await watchedAssignmentKeys("s","bob")).toHaveLength(12);
  expect(nodes(await page(target),WorkExecution)).toHaveLength(0);
  state.user="alice";
  expect((await assign(target,"bob",first)).success).toBe(true);
  expect((await assign(target,"bob",first)).success).toBe(false);
  state.user="bob";
  const after=await page(target);
  const rows=nodes(after,WorkItemRow).filter(r=>r.item.itemKey===target);
  expect(rows).toHaveLength(1);
  const row=rows[0];
  expect(row.item.href).toBe("/patrimoine/immeubles/atlas");
  expect(row.actionHref).toContain(encodeURIComponent(target));
  const execution=nodes(after,WorkExecution);
  expect(execution).toHaveLength(1);
  const form=await WorkExecution(execution[0]);
  expect(form?.props).toMatchObject({buildingId:"atlas",renewal:{type:"DPE",itemKey:target}});
  expect((await watchedAssignmentKeys("s","bob")).sort()).toEqual([...keys].sort());
  expect((await workQueueSnapshot("s","bob")).keys.sort()).toEqual([...keys].sort());
  await observe();await observe();
  expect(notices.size).toBe(14);
  expect(notices.get(first)?.read).toBe(true);
  expect(notices.get(row.item.assignmentId)).toEqual({key:target,read:false});
  expect(await pg.prisma.workItemState.count({where:{itemKey:target,status:"ARCHIVED_IGNORED"}})).toBe(1);
  console.log("13 → 12 → 13, Atlas DPE J+90, 14 avis simulés dont 1 lu, rejeu périmé refusé");
});
