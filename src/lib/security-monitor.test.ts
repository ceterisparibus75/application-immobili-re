import { expect, it } from "vitest";
import { detectSignals, type Signal } from "./security-monitor";

const since = new Date(5000000);
const e = (data: Partial<Signal> = {}): Signal => ({
  at: new Date(+since + 500), org: "o", actor: "a", entity: "User", role: null, target: null,
  action: "UPDATE", event: null, bank: false, ...data,
});
const grant = e({ at: since, role: "ADMIN_SOCIETE", target: "a" });
it("corrèle uniquement le bon compte et la bonne société", () => {
  expect(detectSignals([grant, e({ bank: true })], since)).toContain("sensitive");
  for (const data of [{ org: "autre" }, { actor: "tiers" }, { at: new Date(+since + 1900000) }])
    expect(detectSignals([grant, e({ ...data, bank: true })], since)).not.toContain("sensitive");
});
it("détecte un export après échecs et MFA", () => {
  const failed = Array.from({ length: 5 }, () => e({ event: "LOGIN_FAILED" }));
  expect(detectSignals([...failed, e({ event: "TWO_FACTOR_LOGIN" }), e({ action: "EXPORT" })], since)).toContain("export");
});
it("regroupe les alertes et ne renvoie pas les anciens événements", () => {
  const rows = Array.from({ length: 25 }, () => e({ action: "EXPORT", entity: "StorageObject" }));
  expect([...detectSignals(rows, since)]).toEqual(["volume"]);
  expect(detectSignals(rows, new Date(+since + 600)).size).toBe(0);
});
it("signale ajouts de mandataires, intégrations, verrouillages", () => {
  const results = detectSignals([e({entity:"TenantMandataire"}), e({entity:"Webhook"}), e({event:"ACCOUNT_LOCKED"})], since);
  expect([...results]).toEqual(["delegate", "integration", "locked"]);
});
it("signale un changement de rapport",()=>{
 expect(detectSignals([e({entity:"ReportSchedule"})],since).has("report")).toBe(true);
});
