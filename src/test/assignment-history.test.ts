// @vitest-environment node
import Link from "next/link";
import { beforeAll, beforeEach, afterAll, vi, it, expect } from "vitest";
import { createPgliteDatabase, connectPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { assignWorkItem, setWorkItemState } from "@/actions/work-items";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeAssignmentRead } from "@/actions/assignment-history";
import { deleteNotification, createNotification } from "@/actions/notifications";
import Queue from "@/app/(app)/a-traiter/page";
import { WorkExecution } from "@/app/(app)/a-traiter/_components/work-execution";
import History from "@/app/(app)/notifications/affectations/page";
const dir = mkdtempSync(join(tmpdir(), "assignment-history-"));
const state = vi.hoisted(() => ({ user: "alice", society: "s", db: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: state.user } }) }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: state.user } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-society-id": state.society }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/webhooks/delivery", () => ({ emitWebhookEvent: vi.fn() }));
let pg: PgliteDatabase;
const assign = (itemKey: string, assigneeId: string | null, expectedAssignmentId: string | null = null) =>
  assignWorkItem("s", { itemKey, assigneeId, expectedAssignmentId });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function nodes(tree: any, type: any): any[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((x) => nodes(x, type));
  return tree.type === type ? [tree.props] : nodes(tree.props?.children, type);
}
beforeAll(async () => {
  pg = await createPgliteDatabase(dir);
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
  await db.society.create({ data: {
    id: "s2", ownerId: "bob", name: "Seconde", ...address, legalForm: "SAS", taxRegime: "IS", vatRegime: "TVA",
  } });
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
afterAll(async()=>{await pg?.close(); rmSync(dir, {recursive:true, force:true})});

const key = (n: number) => "diagnostic_expiring:diag-" + n;
const current = (n: number) => pg.prisma.workItemState.findFirstOrThrow({
  where: { societyId: "s", itemKey: key(n), status: "ASSIGNED" },
});
const execution = async (affectation: string, priorite?: string) => nodes(await Queue({
  searchParams: Promise.resolve({volet:"assignees",affectation,priorite}),
}),WorkExecution);
const history = (avant?: string, filtre?: string) => History({ searchParams: Promise.resolve({ avant, filtre }) });

beforeEach(async () => {
  state.user="alice";
  state.society="s";
  await pg.prisma.notification.deleteMany();
  await pg.prisma.workItemState.deleteMany();
  await pg.prisma.user.update({where:{id:"bob"},data:{notificationPreferences:{}}});
});

it("13 attributions, lecture isolée et persistance après arrêt complet", async () => {
  for (let i=1;i<=13;i++) expect(await assign(key(i),"bob")).toMatchObject({success:true});
  const first = await current(1);
  const id = "assignment_" + first.id;
  expect(await pg.prisma.notification.count()).toBe(13);
  expect(await execution(first.id)).toHaveLength(0);
  expect(await changeAssignmentRead("s",id,true)).toBe(false);
  state.user="bob";
  expect(await changeAssignmentRead("s",id,true)).toBe(true);
  expect(await changeAssignmentRead("s",id,true)).toBe(false);
  await deleteNotification("s",id);
  await pg.close();
  pg=await connectPgliteDatabase(new PGlite(dir,{extensions:{pg_trgm}}));
  state.db=pg.prisma;
  expect(await pg.prisma.notification.findUnique({where:{id}})).toMatchObject({
    userId:"bob", societyId:"s", isRead:true, readAt:expect.any(Date), link:"/a-traiter?volet=assignees&affectation="+first.id,
  });
  expect((await execution(first.id))[0].item.itemKey).toBe(key(1));
  expect((await execution(first.id, "info"))[0].item.itemKey).toBe(key(1));
  expect((await current(1)).id).toBe(first.id);
  expect(nodes(await history(undefined,"non-lus"),"li")).toHaveLength(12);
  state.society="s2";
  expect(nodes(await history(),"li")).toHaveLength(0);
  expect(await changeAssignmentRead("s",id,false)).toBe(false);
  expect(await changeAssignmentRead("s2",id,false)).toBe(false);
  state.society="s";
  expect(await changeAssignmentRead("s",id,false)).toBe(true);
  expect(nodes(await history(),"li")).toHaveLength(13);
},60000);

it("réaffectation, rejeu périmé, traitement, retrait et transfert",async()=>{
  for (let i=1;i<=3;i++) expect((await assign(key(i),"bob")).success).toBe(true);
  const first=await current(1);
  expect((await assign(key(1),"bob",first.id)).success).toBe(true);
  expect((await assign(key(1),"bob",first.id)).success).toBe(false);
  expect(await pg.prisma.notification.count()).toBe(4);
  state.user="bob";
  expect(await execution(first.id)).toHaveLength(0);
  expect(await changeAssignmentRead("s","assignment_"+first.id,false)).toBe(false);
  expect((await setWorkItemState("s",{itemKey:key(1),action:"done"})).success).toBe(true);
  state.user="alice";
  expect((await assign(key(2),"alice",(await current(2)).id)).success).toBe(true);
  expect((await assign(key(3),null,(await current(3)).id)).success).toBe(true);
  expect(await pg.prisma.notification.count({where:{userId:"bob",link:null,isRead:true}})).toBe(4);
  expect(nodes(await history(),"li")).toHaveLength(1);
});

it("refus de droits, préférence désactivée, création hors circuit et annulation atomique",async()=>{
  expect((await assign(key(4),"bob")).success).toBe(true);
  const before=await current(4);
  for(const user of ["withoutDashboard","other","reader"])
    expect((await assign(key(4),user,before.id)).success).toBe(false);
  await expect(createNotification({type:"WORK_ITEM_ASSIGNED",userId:"bob",societyId:"s",title:"x",message:"x"})).rejects.toThrow();
  await pg.db.exec('ALTER TABLE "Notification" ADD CONSTRAINT fixture_failure CHECK ("link" IS NULL) NOT VALID');
  try {
    expect((await assign(key(4),"bob",before.id)).success).toBe(false);
    expect((await current(4)).id).toBe(before.id);
    expect(await pg.prisma.notification.findUnique({where:{id:"assignment_"+before.id}}))
      .toMatchObject({isRead:false,link:expect.any(String)});
  } finally {await pg.db.exec('ALTER TABLE "Notification" DROP CONSTRAINT fixture_failure')}
  await pg.prisma.user.update({where:{id:"bob"},data:{notificationPreferences:{WORK_ITEM_ASSIGNED:{inApp:false}}}});
  expect((await assign(key(4),"bob",before.id)).success).toBe(true);
  expect(await pg.prisma.notification.count()).toBe(1);
});

it("historique au-delà de 100 avis, dates égales, aucun chevauchement",async()=>{
  state.user="bob";
  state.society="s2";
  await pg.prisma.notification.createMany({data:Array.from({length:101},(_,i)=>({
    id:"fixture-"+i,createdAt:new Date("2025-01-01"),userId:"bob",societyId:"s2",
    type:"WORK_ITEM_ASSIGNED" as const,title:"Test",message:"Test",link:"/a-traiter?volet=assignees",
  }))});
  const seen=new Set<string>();
  let cursor;
  for(const size of [25,25,25,25,1]){
    const rows=nodes(await history(cursor),"li");
    expect(rows).toHaveLength(size);
    for(const row of rows){
      cursor=row.children[1].props.id;
      seen.add(cursor as string);
    }
  }
  expect(seen.size).toBe(101);
});

it("propose l’historique dans Mes tâches assignées même si la file est vide", async () => {
  const links = async (volet?: string) => nodes(await Queue({
    searchParams: Promise.resolve({ volet }),
  }), Link).filter(item => item.href === "/notifications/affectations");
  expect(await links("assignees")).toHaveLength(1);
  expect(await links()).toHaveLength(0);
});

it.each(["non-lus", "passees"])("parcourt %s dans les deux sens, sans fuite ni doublon", async filtre => {
  state.user = "bob";
  state.society = "s2";
  const data = (id: string, past: boolean) => ({
    id, userId: "bob", societyId: "s2", createdAt: new Date("2025-01-01"),
    type: "WORK_ITEM_ASSIGNED" as const, title: id, message: "Fictif",
    isRead: past, link: past ? null : "/a-traiter?volet=assignees",
  });
  const past = filtre === "passees";
  const ids = Array.from({ length: 51 }, (_, n) => "avis-" + (150 - n));
  await pg.prisma.notification.createMany({ data: [
    ...ids.map(id => data(id, past)), data("zzz-inverse", !past),
    { ...data("zzz-autre", past), societyId: "s" },
    { ...data("zzz-tiers", past), userId: "alice" },
  ] });
  type Page = Awaited<ReturnType<typeof History>>;
  const titles = (page: Page) => nodes(page, "li").map(row => nodes(row.children, "p")[0].children[0]);
  const href = (page: Page, label: string) => nodes(page, Link).find(l => l.children === label)?.href;
  const follow = (page: Page, label: string) => {
    const params = new URL(href(page, label), "https://example.test").searchParams;
    expect(params.get("filtre")).toBe(filtre);
    return History({ searchParams: Promise.resolve(Object.fromEntries(params)) });
  };
  const first = await history(undefined, filtre);
  expect(titles(first)).toEqual(ids.slice(0, 25));
  expect(href(first, "Avis plus récents")).toBeUndefined();
  expect(nodes(first, Link).filter(l => l.children === "Vérifier cette tâche")).toHaveLength(past ? 0 : 25);
  for (const apres of ["zzz-autre", "zzz-tiers", "inconnu"]) {
    expect(titles(await History({ searchParams: Promise.resolve({ apres, filtre }) }))).toEqual(titles(first));
  }
  const middle = await follow(first, "Avis plus anciens");
  expect(titles(middle)).toEqual(ids.slice(25, 50));
  const last = await follow(middle, "Avis plus anciens");
  expect(titles(last)).toEqual(ids.slice(50));
  expect(href(last, "Avis plus anciens")).toBeUndefined();
  if (!past) expect(await changeAssignmentRead("s2", ids[50], true)).toBe(true);
  const back = await follow(last, "Avis plus récents");
  expect(titles(back)).toEqual(titles(middle));
  expect(titles(await follow(back, "Avis plus récents"))).toEqual(titles(first));
});

it("filtre les avis lus et avec lien sur la journée parisienne du passage à l’heure d’été", async () => {
  state.user = "bob";
  state.society = "s2";
  const dates = ["2026-03-28T22:59:59Z", "2026-03-28T23:00:00Z", "2026-03-29T21:59:59Z", "2026-03-29T22:00:00Z"];
  await pg.prisma.notification.createMany({ data: dates.map((date, n) => ({
    id: "paris-" + n, userId: "bob", societyId: "s2", createdAt: new Date(date),
    type: "WORK_ITEM_ASSIGNED" as const, title: "Avis " + n, message: "Fictif",
    isRead: n !== 2, link: n === 1 ? null : "/a-traiter?volet=assignees",
  })) });
  const forDay = (filtre: string, du = "2026-03-29") => History({
    searchParams: Promise.resolve({ du, au: "2026-03-29", filtre }),
  });
  const titles = async (filtre: string) => nodes(await forDay(filtre), "li")
    .map(row => nodes(row.children, "p")[0].children[0]);
  expect(await titles("lus")).toEqual(["Avis 1"]);
  expect(await titles("liens")).toEqual(["Avis 2"]);
  expect(await titles("")).toEqual(["Avis 2", "Avis 1"]);
  expect(nodes(await forDay(""), "p").find(p => p.role === "status").children[0]).toContain("2 avis, dont 1 non lu");
  expect(nodes(await forDay("", "2026-03-30"), "li")).toHaveLength(0);
  expect(nodes(await forDay("", "2026-02-31"), "li")).toHaveLength(0);
});

it("conserve période, taille et filtre des avis à la page suivante", async () => {
  state.user = "bob";
  state.society = "s2";
  await pg.prisma.notification.createMany({ data: Array.from({ length: 11 }, (_, n) => ({
    id: "page-" + n, userId: "bob", societyId: "s2", createdAt: new Date("2026-10-25T22:50:00Z"),
    type: "WORK_ITEM_ASSIGNED" as const, title: "Test", message: "Fictif", isRead: true,
  })) });
  const params = { du: "2026-10-25", au: "2026-10-25", taille: "10", filtre: "lus" };
  const page = await History({ searchParams: Promise.resolve(params) });
  expect(nodes(page, "li")).toHaveLength(10);
  const next = nodes(page, Link).find(l => l.children === "Avis plus anciens").href;
  const query = Object.fromEntries(new URL(next, "https://example.test").searchParams);
  expect(query).toMatchObject(params);
  const last = await History({ searchParams: Promise.resolve(query) });
  expect(nodes(last, "li")).toHaveLength(1);
  expect(nodes(last, Link).find(l => l.children === "Revenir au début").href).toBe(
    "/notifications/affectations?du=2026-10-25&au=2026-10-25&taille=10&filtre=lus");
});
