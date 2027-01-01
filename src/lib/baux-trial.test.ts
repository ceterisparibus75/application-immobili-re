// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { journalEnabled, splitStorageEnabled } from "./baux-trial";
import { historyAccess } from "@/actions/history-access";
import { splitTrial } from "@/actions/split-trial";

const access = vi.hoisted(() => vi.fn());
vi.mock("@/lib/action-society", () => ({
  getOptionalSocietyActionContext: access, requireSocietyActionContext: access,
}));
const active = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: active }) }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MYGESTIA_G04_JOURNAL", undefined);
  vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT", undefined);
  active.mockReturnValue({ value: "S" });
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("AUTH_URL", "http://localhost:34726");
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/fictif_baux?host=%2Fprivate%2Ftmp%2Ftest&port=56972");
});
afterEach(() => vi.unstubAllEnvs());

it.each([[false,false],[false,true],[true,false],[true,true]])("G04 %s V11 %s indépendants", async (g,v) => {
  if (g) vi.stubEnv("MYGESTIA_G04_JOURNAL","fictif");
  if (v) vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT","fictif");
  access.mockResolvedValue({});
  expect(journalEnabled()).toBe(g);
  expect(splitStorageEnabled()).toBe(v);
  expect(await historyAccess("S","journal")).toBe(g);
  expect(await historyAccess("S","versions")).toBe(v);
});
it("ignore les anciens paramètres et refuse la sauvegarde avant toute écriture", async () => {
  vi.stubEnv("MYGESTIA_SPLIT_TRIAL","fictif");
  vi.stubEnv("NEXT_PUBLIC_SPLIT_TRIAL","fictif");
  expect(journalEnabled()).toBe(false);
  expect(await splitTrial({societyId:"S",leaseId:"L",expense:"R",revision:0},{})).toHaveProperty("error");
  expect(access).not.toHaveBeenCalled();
});
it.each([["VERCEL","1"],["AUTH_URL","https://example.invalid"],["DATABASE_URL","postgresql://localhost/autre"]])("refuse un environnement non prévu (%s)", (key,value)=>{
  vi.stubEnv("MYGESTIA_G04_JOURNAL","fictif");
  vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT","fictif");
  vi.stubEnv(key,value);
  expect(journalEnabled() || splitStorageEnabled()).toBe(false);
});
it("ferme les panneaux au retrait du droit Documents", async ()=>{
  vi.stubEnv("MYGESTIA_G04_JOURNAL","fictif");
  vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT","fictif");
  access.mockImplementation(async (_,scope)=>scope.module==="documents"?null:{});
  expect(await historyAccess("S","journal")).toBe(false);
  expect(await historyAccess("S","versions")).toBe(false);
});
it.each(["Z", undefined])("ferme les historiques et bloque lecture et écriture si société active %s", async value => {
  vi.stubEnv("MYGESTIA_G04_JOURNAL","fictif");
  vi.stubEnv("MYGESTIA_V11_ENREGISTREMENT","fictif");
  active.mockReturnValue(value ? { value } : undefined);
  const scope = { societyId:"S", leaseId:"L", expense:"R", revision:1 };
  expect(await historyAccess("S","journal")).toBe(false);
  expect(await historyAccess("S","versions")).toBe(false);
  for (const data of [undefined, {}])
    expect(await splitTrial(scope, data)).toHaveProperty("error", expect.stringContaining("Société active"));
  expect(access).not.toHaveBeenCalled();
});
