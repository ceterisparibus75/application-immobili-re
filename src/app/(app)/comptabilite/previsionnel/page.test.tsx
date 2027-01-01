// @vitest-environment jsdom
import { clearView, reloadView, storeView, ForecastReturn, rememberForecast, resumeForecast } from "./loan-return";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { defaults } from "@/lib/treasury/model";
import { treasuryDashboard, saveTreasuryPlan, decideTreasuryArbitrage } from "@/actions/treasury";
import TreasuryPage from "./page";

const navigation = vi.hoisted(() => ({ push: vi.fn(), select: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: navigation.push }) }));
vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ societies: [{ id: "A" }, { id: "B" }], setActiveSociety: navigation.select }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-society-id": "a" }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyContext: async (id: string) => ({societyId:id,userId:"alice"}) }));
vi.mock("@/actions/treasury", () => ({
  treasuryDashboard: vi.fn(),
  saveTreasuryPlan: vi.fn(),
  decideTreasuryArbitrage: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("n’affiche aucun compte en cas de refus serveur", async () => {
  vi.mocked(treasuryDashboard).mockResolvedValue(null);
  render(await TreasuryPage({}));
  expect(screen.getByRole("alert").textContent).toContain("insuffisants");
  expect(screen.queryByLabelText("Compte")).toBeNull();
  expect(screen.queryByRole("link",{name:/Ouvrir la fiche/})).toBeNull();
});
it("limite le lecteur à la simulation locale et préserve le solde inconnu", async () => {
  vi.mocked(treasuryDashboard).mockResolvedValue({
    today: "2026-03-01",
    deals: [],
    entities: [
      {
        id: "a",
        name: "Fictive A",
        edit: false,
        checkedAt: "2026-03-01T07:45:00Z",
        accounts: [],
        rows: [],
        buildings: [],
        debt: 0,
        advances: 0,
        plan: defaults,
        version: 0,
        warnings: [],
      },
    ],
  });
  render(await TreasuryPage({}));
  expect(treasuryDashboard).toHaveBeenCalledWith("a");
  expect(screen.getByText(/Dernier contrôle automatique/).textContent).toContain("08:45");
  expect(screen.getByRole("link", { name: /Régler les alertes/ }).getAttribute("href")).toBe(
    "/notifications/preferences",
  );
  expect(screen.getAllByText("Inconnu").length).toBeGreaterThan(0);
  fireEvent.change(screen.getByLabelText("Société"), { target: { value: "a" } });
  fireEvent.change(screen.getByLabelText("Horizon"), { target: { value: "m" } });
  fireEvent.change(screen.getByLabelText("Scénario"), { target: { value: "s" } });
  expect(screen.getAllByRole("table")[0].querySelectorAll("tbody tr")).toHaveLength(12);
  fireEvent.click(screen.getByText(/Hypothèses, réserve/));
  expect(screen.getByText(/lecture seule/)).toBeTruthy();
  expect(screen.queryByText("Enregistrer les hypothèses")).toBeNull();
  expect(saveTreasuryPlan).not.toHaveBeenCalled();
});

it.each([true, false])("présente les commandes selon le double mandat (%s)", async (manage) => {
  const entities = ["a", "b"].map((id) => ({
    id,
    name: "Fictive " + id,
    edit: false,
    accounts: [
      { id, bank: "Test", name: id, booked: 1000, warning: false, gap: 0, sync: null, imported: null },
    ],
    rows: [],
    buildings: [],
    debt: 0,
    advances: 0,
    plan: defaults,
    version: 0,
    warnings: [],
  }));
  vi.mocked(treasuryDashboard).mockResolvedValue({
    today: "2026-03-01",
    entities: entities.map((e) => ({ ...e, accounts: e.accounts.map((a) => ({ ...a, booked: null })) })),
    deals: [
      {
        id: "test",
        sourceId: "b",
        targetId: "a",
        manage,
        state: "PROPOSED",
        scenario: "base",
        due: "2026-03-05",
        convention: "Convention fictive",
        amount: 1000,
        debit: null,
        credit: null,
        sourceAccount: null,
        targetAccount: null,
        decidedAt: undefined,
        checkedAt: undefined,
        completedAt: undefined,
      },
    ],
  });
  render(await TreasuryPage({}));
  if (!manage) {
    expect(screen.queryByText("Valider le suivi")).toBeNull();
    return;
  }
  vi.mocked(decideTreasuryArbitrage).mockResolvedValue({ error: "Simulation refusée" });
  fireEvent.click(screen.getByText("Examiner la proposition enregistrée"));
  fireEvent.click(screen.getByText("Valider le suivi"));
  expect(await screen.findByText("Simulation refusée")).toBeTruthy();
  expect(decideTreasuryArbitrage).toHaveBeenCalledWith(
    expect.objectContaining({ id: "test", sourceAccount: "b", targetAccount: "a", action: "APPROVE" }),
  );
});

it("rend visible une tension locale malgré l’excédent du groupe et recalcule le net par compte", async () => {
  const entities = ["A", "B"].map((id) => ({
    id,
    name: "Société " + id,
    edit: false,
    debt: 0,
    advances: 0,
    buildings: [],
    version: 0,
    warnings: [],
    accounts: [
      {
        id,
        bank: "Banque " + id,
        name: "Courant",
        booked: id === "A" ? null : 100000,
        reported: id === "A" ? 98000 : 100000,
        gap: id === "A" ? -2000 : 0,
        warning: false,
        historyComplete: true,
        sync: null,
        imported: null,
      },
    ],
    rows:
      id === "A"
        ? [
            {
              id: "due",
              kind: "charge" as const,
              day: "2026-03-01",
              label: "Échéance",
              amount: -2000,
              open: -2000,
            },
          ]
        : [],
    plan: {
      ...defaults,
      accounts: [{ id, blocked: 0, fixed: id === "A" ? 40000 : 0, netOfHolds: id === "A", default: true }],
      events:
        id === "A"
          ? [
              {
                id: "op",
                kind: "charge" as const,
                day: "2026-03-01",
                account: id,
                label: "Débit",
                amount: -2000,
                reserved: true,
                covers: "due",
                match: "ref",
                building: "",
                proof: "",
                fees: 0,
                pair: "",
              },
            ]
          : [],
    },
  }));
  vi.mocked(treasuryDashboard).mockResolvedValue({ today: "2026-03-01", deals: [], entities });
  render(await TreasuryPage({}));
  const balance = () => screen.getByText("Disponible initial").parentElement?.textContent?.replace(/\s/g, "");
  expect(balance()).toContain("1980,00");
  fireEvent.click(screen.getByText("Voir Société A"));
  expect(balance()).toContain("980,00");
  fireEvent.click(screen.getByText(/Hypothèses, réserve/));
  const basis = screen.getByLabelText(/Base du solde transmis/);
  fireEvent.change(basis, { target: { value: "booked" } });
  expect(balance()).toContain("Inconnu");
  fireEvent.change(basis, { target: { value: "net" } });
  expect(balance()).toContain("980,00");
  expect(screen.getByText("Fin de période").parentElement?.textContent).toContain("980,00");
  fireEvent.change(screen.getByLabelText(/Échéance déjà prévue/), { target: { value: "" } });
  expect(screen.getByText("Fin de période").parentElement?.textContent).toContain("960,00");
});

it("signale un creux avant la rentrée du loyer et avertit en cas de solde ancien", async () => {
  vi.mocked(treasuryDashboard).mockResolvedValue({
    today:"2026-01-01", deals:[], entities:[{
      id:"a", name:"SCI fictive", edit:false,
      accounts:[{id:"A",name:"Courant",bank:"Banque test",booked:100000,gap:0,sync:null,imported:null,warning:true}],
      rows:[
        { id:"travaux", day:"2026-01-02", kind:"works", label:"Plomberie", amount:-125000, open:-125000 },
        { id:"loyer", day:"2026-01-05", kind:"rent", label:"Loyer attendu", amount:80000, open:80000 },
      ],
      buildings:[],debt:0,advances:0,plan:defaults,version:0,warnings:[],
    }],
  });
  render(await TreasuryPage({}));
  expect(screen.getByText(/Prévision provisoire/).textContent).toContain("Banque test");
  expect(screen.getByText(/Premier solde négatif/).textContent).toContain("02/01/2026");
  expect(screen.getByText(/Solde de fin de journée/).textContent).toContain("-250,00");
  fireEvent.change(screen.getByLabelText("Horizon"),{target:{value:"m"}});
  expect(screen.getByText(/Solde de fin de journée/).textContent).toContain("12 mois");
  expect(saveTreasuryPlan).not.toHaveBeenCalled();
});

it("permet d’ouvrir le compte déficitaire même si la trésorerie groupe reste positive",async()=>{
  const entities=["A","B"].map(id=>({
    id,name:"SCI "+id,edit:false,scheduleIssues:id==="B"?[{loanId:"p-b",label:"Atelier",lender:"Banque B",message:"Période n° 2 manquante"}]:[],accounts:[{id,name:"Courant",bank:"Banque "+id,booked:100000,
      gap:0,imported:null,sync:null,warning:false}],
    rows:id==="A"?[{id:"toit",account:"A",kind:"works" as const,day:"2026-01-03",
      amount:-150000,open:-150000,label:"Toiture"}]:[],
    buildings:[],debt:0,advances:0,plan:defaults,version:0,warnings:[],
  }));
  vi.mocked(treasuryDashboard).mockResolvedValue({today:"2026-01-01",deals:[],entities});
  render(await TreasuryPage({}));
  expect(screen.queryByText(/Premier solde négatif/)).toBeNull();
  expect(screen.queryByText(/Comprendre le manque/)).toBeNull();
  expect(screen.getByText(/SCI B · Atelier/)).toBeTruthy();
  const target=screen.getByRole("button",{name:/SCI A.*Banque A.*minimum/});
  expect(target.textContent).toContain("-500,00");
  fireEvent.click(target);
  expect(screen.queryByText(/SCI B · Atelier/)).toBeNull();
  expect(screen.getByText(/Premier solde négatif/).textContent).toContain("03/01/2026");
  const summary=screen.getByText(/Comprendre le manque/);
  fireEvent.click(summary);
  const detail=summary.closest("details")!;
  expect(detail.open).toBe(true);
  expect(detail.textContent).toMatch(/avant les mouvements du jour · 1\s000,00/);
  expect(detail.textContent).toContain("Travaux · Toiture");
  expect(detail.textContent).toContain("Solde prévu en fin de journée · -500,00");
  expect(saveTreasuryPlan).not.toHaveBeenCalled();
});

it("ouvre chaque homonyme par son identifiant et respecte la société filtrée", async () => {
  const entities = ["A", "B"].map(id => ({
    id, name: "SCI " + id, edit: false, accounts: [], rows: [], buildings: [], debt: 0, advances: 0,
    plan: defaults, version: 0, warnings: [],
    scheduleIssues: [{
      loanId: "pret-" + id, label: "Atelier · Port", lender: "Banque " + id,
      message: id === "A" ? "Prêt sans échéancier" : "Période n° 1 en double",
    }],
  }));
  vi.mocked(treasuryDashboard).mockResolvedValue({today:"2026-01-01", deals:[], entities});
  render(await TreasuryPage({}));
  const links = screen.getAllByRole("link", { name: /Ouvrir la fiche/ });
  expect(links.map(a => a.getAttribute("href"))).toEqual(["/emprunts/pret-A?depuis=previsionnel", "/emprunts/pret-B?depuis=previsionnel"]);
  expect(links[0].textContent).toContain("Prêt sans échéancier");
  fireEvent.click(links[1]);
  expect(navigation.select).toHaveBeenCalledWith({id:"B"});
  expect(navigation.push).toHaveBeenCalledWith("/emprunts/pret-B?depuis=previsionnel");
  expect(navigation.select.mock.invocationCallOrder[0]).toBeLessThan(navigation.push.mock.invocationCallOrder[0]);
  fireEvent.change(screen.getByLabelText("Société"), { target: { value: "B" } });
  expect(screen.getByRole("link", { name: /Ouvrir la fiche/ }).getAttribute("href")).toBe("/emprunts/pret-B?depuis=previsionnel");
  expect(saveTreasuryPlan).not.toHaveBeenCalled();
});

const simulation = {
  userId:"alice",sourceId:"A",loanId:"pret-B",scope:{entity:"A",bank:"BRED",account:"ca",building:"im"},
  weekly:false,stress:true,deadlineFilter:"overdue",limit:80,
  drafts:[{id:"A",version:2,plan:{...defaults,stress:{...defaults.stress,delay:18}}}],
};
const fresh = {
  id:"A", name:"SCI A", version:2, plan:defaults, edit:false, rows:[], debt:0, advances:0, warnings:[],
  accounts:[{id:"ca",bank:"BRED",name:"Courant",booked:47000,warning:false,gap:0,sync:null,imported:null}],
  buildings:[{id:"im", name:"Immeuble"}],
};
it("reprend les filtres et hypothèses non enregistrées sans réutiliser les soldes",()=>{
  const key=rememberForecast(simulation);
  const view=resumeForecast([fresh],"alice","A",key)!;
  expect(view).toMatchObject({scope:simulation.scope,stress:true,weekly:false,limit:80,deadlineFilter:"overdue"});
  expect(view.entities[0].plan.stress.delay).toBe(18);
  expect(view.entities[0].accounts[0].booked).toBe(47000);
  expect(view.notice).toContain("non enregistrées");
  expect(saveTreasuryPlan).not.toHaveBeenCalled();
});
it("ignore une reprise périmée ou la mauvaise société et respecte une version plus récente",()=>{
  const key=rememberForecast(simulation);
  for (const [user,id,k] of [["alice","A","autre"],["bob","A",key],["alice","B",key]])
    expect(resumeForecast([fresh],user,id,k)).toBeNull();
  const view=resumeForecast([{...fresh,version:3,accounts:[],buildings:[]}],"alice","A",key)!;
  expect(view.scope).toEqual({entity:"A"});
  expect(view.entities[0].plan).toEqual(defaults);
  expect(view.notice).toContain("Plan modifié");
  expect(resumeForecast([],"alice","A",key)).toBeNull();
});
it("réserve le retour à la bonne fiche et resélectionne la société de départ",()=>{
  const key=rememberForecast(simulation);
  render(<><ForecastReturn userId="bob" loanId="pret-B"/><ForecastReturn userId="alice" loanId="autre"/>
    <ForecastReturn userId="alice" loanId="pret-B"/></>);
  fireEvent.click(screen.getByRole("link",{name:/Retour au prévisionnel/}));
  expect(navigation.select).toHaveBeenCalledWith({id:"A"});
  expect(navigation.push).toHaveBeenCalledWith("/comptabilite/previsionnel?reprise="+key);
});

it("relit le brouillon de l’onglet sans solde et contrôle le profil, la société et la version", () => {
  expect(storeView(simulation, "clé")).toBe(true);
  for (const [user,id,key] of [["bob","A","clé"],["alice","B","clé"],["alice","A","autre"]])
    expect(reloadView([fresh],user,id,key)).toBeNull();
  const view = reloadView([{...fresh, debt: 99}],"alice","A","clé")!;
  expect(view.entities[0].debt).toBe(99);
  expect(view.entities[0].plan.stress.delay).toBe(18);
  expect(view.scope).toEqual(simulation.scope);
  const recent = reloadView([{...fresh,version:3}],"alice","A","clé")!;
  expect(recent.entities[0].plan).toEqual(defaults);
  expect(recent.notice).toContain("Plan modifié");
  expect(reloadView([],"alice","A","clé")).toBeNull();
  clearView();
  expect(reloadView([fresh],"alice","A","clé")).toBeNull();
});

it("garde les filtres même si une hypothèse stockée est invalide", () => {
  storeView({...simulation,drafts:[{id:"A",version:2,plan:{...defaults,months:99}}]});
  const view = reloadView([fresh],"alice","A")!;
  expect(view.scope).toEqual(simulation.scope);
  expect(view.entities[0].plan).toEqual(defaults);
  expect(view.notice).toContain("invalide");
  clearView();
});

it("supporte un stockage refusé sans laisser de brouillon périmé", () => {
  storeView(simulation);
  const write = vi.spyOn(Object.getPrototypeOf(sessionStorage),"setItem").mockImplementation(() => { throw new Error("quota"); });
  try {
    expect(storeView(simulation)).toBe(false);
    expect(reloadView([fresh],"alice","A")).toBeNull();
  } finally { write.mockRestore(); }
});

it("retrouve le retour après rechargement du module et contrôle le prêt, le profil et le plan", async () => {
  const key = rememberForecast({...simulation, direction:"out", nature:"loan", search:"Lilas", deadlineFilter:"month"});
  vi.resetModules();
  const next = await import("./loan-return");
  expect(next.resumeForecast([fresh],"bob","A",key)).toBeNull();
  expect(next.resumeForecast([fresh],"alice","B",key)).toBeNull();
  expect(next.resumeForecast([fresh],"alice","A","autre")).toBeNull();
  expect(next.resumeForecast([fresh],"alice","A",key)).toMatchObject({
    direction:"out", nature:"loan", search:"Lilas", deadlineFilter:"month", stress:true,
  });
  expect(next.resumeForecast([{...fresh,version:4}],"alice","A",key)?.entities[0].plan).toEqual(defaults);
  render(<><next.ForecastReturn userId="bob" loanId="pret-B"/><next.ForecastReturn userId="alice" loanId="autre"/>
    <next.ForecastReturn userId="alice" loanId="pret-B"/></>);
  expect(screen.getByRole("link").getAttribute("href")).toContain(key);
  next.clearVisit();
  expect(next.resumeForecast([fresh],"alice","A",key)).toBeNull();
});
