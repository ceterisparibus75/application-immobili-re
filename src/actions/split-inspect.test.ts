// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ForbiddenError } from "@/lib/permissions";
import { inspectSplit, splitTrial } from "./split-trial";

const fx = vi.hoisted(() => ({ access:vi.fn(), read:vi.fn() }));
vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext:fx.access }));
vi.mock("@/lib/prisma", () => ({ prisma:{ $queryRaw:fx.read } }));
const scope = { societyId:"S",leaseId:"L",expense:"R",revision:0 };
const file = { clause:"C",effective:"2025-01-01",amendment:"A",amended:"2026-01-01",
  expense:"R",incurred:"2026-02-01",proof:"Pièce 17",first:"A",second:"B",weight:"35" };
const values = { total:"2400",excluded:"0",vacant:"0",disputed:"0",share:"80",provisions:"" };
const row = (expense:string, revision:number, total="2400", proof="Pièce 17") => ({
  expense:expense.toLowerCase(),revision,recorded:new Date("2026-04-01"),
  payload:{file:{...file,expense,proof},values:{...values,total}},
});
const active = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: active }) }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT","fictif");
  active.mockReturnValue({ value: "S" });
  vi.stubEnv("VERCEL","");
  vi.stubEnv("AUTH_URL","http://localhost:34726");
  vi.stubEnv("DATABASE_URL","postgresql://localhost/fictif_baux?host=%2Ftmp%2Ftest&port=56972");
});
afterEach(() => vi.unstubAllEnvs());

it("compare uniquement la version courante et explique les deux motifs de rapprochement", async () => {
  fx.read.mockResolvedValue([row("R",2),row("R",1,"3000"),row("X",1,"2400,00","P2"),
    row("Y",1,"2500","PIÈCE  17"),row("Z",1,"3000","P3")]);
  const result = await inspectSplit(scope);
  expect(result.versions.map(v=>v.revision)).toEqual([2,1]);
  expect(result.matches.map(m=>m.expense)).toEqual(["X","Y"]);
  expect(result.matches[0].different).toEqual(["référence","justificatif"]);
  expect(result.matches[1].different).toEqual(["référence","montant"]);
  expect(result.matches[1].same).toContain("justificatif");
  const [sql,...args]=fx.read.mock.calls[0];
  expect(sql.join(" ")).toContain("DISTINCT ON (expense)");
  expect(args.slice(0,2)).toEqual(["S","L"]);
  expect(fx.access.mock.calls.map(([,p])=>[p.module,p.permission])).toEqual([
    ["baux","read"],["charges","read"],["documents","read"]]);
});
it("compare avant enregistrement sans autre référence équivalente par le montant seul",async()=>{
  fx.read.mockResolvedValue([row("X",1,"2400","P2"),row("Y",1)]);
  const result=await inspectSplit(scope,{file:{...file,incurred:"2026-02-02"},values});
  expect(result.versions).toEqual([]);
  expect(result.matches.map(m=>m.expense)).toEqual(["Y"]);
  expect(result.matches[0].different).toEqual(["référence","date"]);
});
it("borne les résultats et poursuit au-delà de vingt révisions",async()=>{
  fx.read.mockResolvedValue([...Array.from({length:21},(_,i)=>row("R",21-i)),
    ...Array.from({length:201},(_,i)=>row("AUTRE"+i,1))]);
  const r=await inspectSplit(scope);
  expect(r.next).toBe(2);
  expect(r.limited).toBe(true);
  expect(r.matches).toHaveLength(200);
  expect(r.versions).toHaveLength(20);
});
it("refuse avant lecture après retrait des droits Documents",async()=>{
  fx.access.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new ForbiddenError());
  await expect(inspectSplit(scope)).resolves.toMatchObject({ denied:true, versions:[], matches:[] });
  expect(fx.read).not.toHaveBeenCalled();
});
it("reste fermé hors recette locale",async()=>{
  vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT","");
  await expect(inspectSplit(scope)).rejects.toThrow();
  expect(fx.read).not.toHaveBeenCalled();
});

it("exécute la sélection SQL en mémoire et exclut les autres dossiers et les versions remplacées", async()=>{
  const {PGlite}=await import("@electric-sql/pglite");
  const seed=await PGlite.create();
  await seed.exec("CREATE DATABASE fictif_baux");
  const loadDataDir=await seed.dumpDataDir();
  await seed.close();
  const db=await PGlite.create({database:"fictif_baux",loadDataDir});
  try {
    await db.exec(`CREATE TABLE "Lease"(id text,"societyId" text,"deletedAt" timestamp,"leaseType" text);
      INSERT INTO "Lease" VALUES ('L','S',null,'COMMERCIAL_369'),('M','S',null,'COMMERCIAL_369'),('L','B',null,'COMMERCIAL_369');
      CREATE TABLE "SplitTrial"(society text,lease text,expense text,revision integer,recorded timestamp default now(),payload jsonb);`);
    for(const [society,lease,r] of [
      ["S","L",row("R",1)],["S","L",row("R",2)],["S","L",row("X",1)],["S","L",row("X",2,"3000","autre")],
      ["S","L",row("Y",1)],["B","L",row("Z",1)],["S","M",row("W",1)],
    ] as const) {
      await db.query('INSERT INTO "SplitTrial"(society,lease,expense,revision,payload) VALUES ($1,$2,$3,$4,$5)',
        [society,lease,r.expense,r.revision,JSON.stringify(r.payload)]);
    }
    fx.read.mockImplementation(async (sql:TemplateStringsArray,...args:unknown[]) =>
      (await db.query(sql.reduce((q,s,i)=>q+(i ? "$"+i : "")+s,""),args)).rows);
    const r=await inspectSplit(scope);
    expect(r.matches.map(m=>m.expense)).toEqual(["Y"]);
    expect(r.versions.map(v=>v.revision)).toEqual([2,1]);
    expect((await inspectSplit(scope,undefined,2)).versions.map(v=>v.revision)).toEqual([1]);
    // À date égale, une correction de la 201e pièce ne doit pas évincer la 200e.
    await db.exec(`INSERT INTO "SplitTrial" (society,lease,expense,revision,recorded,payload)
      SELECT 'S','L','p'||lpad(i::text,3,'0'),CASE WHEN i=201 THEN 2 ELSE 1 END,
             timestamp '2099-01-01',jsonb_set(payload,'{file,expense}',to_jsonb('p'||i))
      FROM "SplitTrial" CROSS JOIN generate_series(1,201) i
      WHERE society='S' AND lease='L' AND expense='r' AND revision=2`);
    const tied = await inspectSplit(scope);
    expect(tied.limited).toBe(true);
    expect(tied.matches).toHaveLength(200);
    expect(tied.matches.at(-1)?.expense).toBe("p200");
    expect(tied.matches.some(m=>m.expense==="p201")).toBe(false);
    const later=await inspectSplit(scope,undefined,undefined,200);
    expect(later.matches[0]?.expense).toBe("p201");
    expect(later.limited).toBe(false);
    await expect(inspectSplit(scope,undefined,undefined,-200)).rejects.toThrow();
  } finally { await db.close(); }
});
it("refuse la comparaison après changement de société", async () => {
  active.mockReturnValue({ value: "Z" });
  expect(await inspectSplit(scope)).toMatchObject({ denied:true, versions:[], matches:[] });
  expect(fx.read).not.toHaveBeenCalled();
});

it("signale le retrait de l’écriture sans erreur serveur", async () => {
  fx.access.mockResolvedValueOnce({userId:"m"}).mockResolvedValueOnce({}).mockRejectedValueOnce(new ForbiddenError());
  expect(await splitTrial(scope, {file, values})).toHaveProperty("error", expect.stringContaining("Accès refusé"));
  expect(fx.read).not.toHaveBeenCalled();
});
