import { expect,it,vi } from "vitest";
import { render,screen } from "@testing-library/react";
import { SyncHealthBanner } from "./sync-health-banner";
vi.mock("./renew-consent-button",()=>({RenewConsentButton:()=> <button>Renouveler</button>}));
it("montre les deux dates sans suggérer un renouvellement pour un simple retard",()=>{
  render(<SyncHealthBanner alerts={[{
    accountName:"Courant",bankAccountId:"A",connectionId:"test",bankName:"Banque fictive",provider:"POWENS",
    kind:"stale",severity:"warning",message:"Import incomplet",detail:null,
    lastSyncAt:new Date("2026-12-28T08:00:00Z"),lastSyncAttemptAt:new Date("2027-01-01T10:00:00Z"),expiresAt:null
  }]}/>);
  const text=screen.getByText(/Dernière réussite/).textContent;
  expect(text).toContain("28/12/2026");
  expect(text).toContain("01/01/2027");
  expect(screen.queryByRole("button",{name:"Renouveler"})).toBeNull();
});
