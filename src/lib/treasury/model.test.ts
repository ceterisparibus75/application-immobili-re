import { watchCompany, risks, optionsFor } from "./watch";
import { describe, expect, it } from "vitest";
import { calculate, defaults, month, prepare, windows, type Entity, type Plan } from "./model";
import { toCents } from "@/lib/money-cents";

function company(id = "A"): Entity {
  return {
    id,
    name: "Fictive " + id,
    accounts: [
      {
        id,
        bank: "Banque test",
        name: "Compte",
        booked: 100000,
        gap: 0,
        imported: null,
        sync: null,
        warning: false,
      },
    ],
    plan: structuredClone(defaults),
    rows: [],
    buildings: [],
    version: 0,
    edit: true,
    debt: 0,
    advances: 0,
    warnings: [],
  };
}
function event(id: string, amount: number, account = "A"): Plan["events"][number] {
  return {
    id,
    amount,
    account,
    label: "Fictif",
    day: "2026-01-03",
    kind: "exceptional",
    fees: 0,
    match: id,
    pair: "",
    proof: "",
    building: "",
    reserved: false,
  };
}
const today = "2026-01-01";
const forecast = (e: Entity) => calculate([e], today, {}, false, true);
describe("Prévisionnel de trésorerie", () => {
  it("écarte le retrait demandé, apure au crédit net et distingue la distribution", () => {
    const e = company();
    e.plan.events = [
      { ...event("ordre", 1000000), fees: 20000, kind: "withdrawal", proof: "test" },
      { ...event("coupon", 4000), kind: "distribution", day: "2026-01-22" },
    ];
    expect(forecast(e).projection[0].income).toBe(0);
    e.rows = [
      {
        id: "tx1",
        external: "ordre",
        amount: 980000,
        account: "A",
        day: "2026-01-15",
        actual: true,
        label: "test",
        kind: "other",
      },
      {
        id: "tx2",
        external: "coupon",
        amount: 4000,
        account: "A",
        day: "2026-01-22",
        actual: true,
        label: "test",
        kind: "other",
      },
    ];
    e.accounts[0].booked = 1084000;
    const r = calculate([e], "2026-01-28", {}, false, true);
    expect(r.future).toEqual([]);
    expect(r.details.filter((x) => x.actual).map((x) => [x.kind, x.amount])).toEqual([
      ["withdrawal", 980000],
      ["distribution", 4000],
    ]);
    expect(r.details.find((x) => x.id === "ordre")).toMatchObject({
      settled: true,
      open: 0,
      gross: 1000000,
      fees: 20000,
    });
    expect(r.comparison.slice(-2).map((p) => p.actual)).toEqual([980000, 4000]);
    expect(r.projection[0].balance).toBe(1084000);
  });
  it("1000 comptabilisés ou 980 disponibles donnent 945 et deux débits distincts", () => {
    const e = company();
    e.plan.events = [event("a", -2000), event("b", -3500)];
    expect(forecast(e).projection[0].balance).toBe(94500);
    e.plan.events[0].reserved = true;
    const r = forecast(e);
    expect(r.initial).toBe(98000);
    expect(r.projection[0].balance).toBe(94500);
    e.rows = e.plan.events.map((x) => ({ ...x, day: today, actual: true }));
    e.accounts[0].booked = 94500;
    expect(forecast(e).future).toHaveLength(0);
    expect(forecast(e).initial).toBe(94500);
    expect(prepare(e, today).filter((x) => x.actual)).toHaveLength(2);
  });
  it("ignore les ressemblances et les montants incompatibles", () => {
    const e = company();
    e.plan.events = [event("one", -2000)];
    e.rows = [
      { ...event("other", -2000), day: today, actual: true },
      { ...event("one", -2100), day: today, actual: true },
    ];
    expect(forecast(e).future).toHaveLength(1);
    expect(forecast(e).details.some((r) => r.conflict)).toBe(true);
  });
  it("élimine seulement deux contreparties explicites opposées en groupe", () => {
    const a = company(),
      b = company("B");
    a.plan.events = [{ ...event("out", -1200), kind: "transfer", pair: "abc" }];
    b.plan.events = [{ ...event("in", 1200, "B"), kind: "transfer", pair: "abc" }];
    expect(calculate([a, b], today, {}, false, true).future).toHaveLength(0);
    expect(calculate([a, b], today, { entity: "A" }, false, true).future[0].amount).toBe(-1200);
    b.plan.events[0].pair = "";
    expect(calculate([a, b], today, {}, false, true).future).toHaveLength(2);
  });
  it("propage le solde inconnu et maintient les flux affectables", () => {
    const e = company("B");
    e.accounts[0].booked = null;
    expect(calculate([company(), e], today, {}, false, true).projection[1].balance).toBeNull();
    e.accounts = [];
    expect(forecast(e).initial).toBeNull();
  });
  it("applique vacance et retard, exclut les impayés incertains", () => {
    const e = company();
    e.rows = [
      { id: "a", label: "loyer", amount: 20000, open: 20000, kind: "rent", day: today },
      { id: "b", label: "retard", amount: 17000, open: 1200, kind: "arrears", day: "2025-12-01" },
    ];
    expect(forecast(e).projection[0].income).toBe(21200);
    const stress = calculate([e], today, {}, true, true);
    expect(stress.projection[0].income).toBe(0);
    expect(stress.projection[4].income).toBe(18000);
  });
  it("alerte au centime et recalcule la réserve à chaque échéance", () => {
    const e = company();
    e.plan.accounts = [{ id: "A", fixed: 10000, blocked: 0, default: true }];
    e.rows = [
      {
        id: "d",
        label: "Dette",
        day: "2026-02-01",
        kind: "principal",
        mandatory: true,
        amount: -10000,
        open: -10000,
      },
    ];
    e.plan.events = [event("x", -60001)];
    const r = forecast(e);
    expect(r.reserve).toBe(40000);
    expect(r.alerts[0]).toEqual({ day: "2026-01-03", gap: 1, cause: "Fictif" });
    expect(r.projection.at(-1)?.reserve).toBe(30000);
    expect(toCents(-10.125)).toBe(-1013);
  });
  it("limite la marge à son point bas même si elle remonte avant la fin de semaine", () => {
    const e = company();
    e.plan.events = [event("out", -90000), { ...event("in", 90000), day: "2026-01-04" }];
    expect(forecast(e).minimumSurplus).toBe(10000);
    expect(forecast(e).projection[0].balance).toBe(100000);
  });
  it("produit 13 semaines et 12 mois contigus, années bissextiles comprises", () => {
    expect(month("2024-01-31", 1)).toBe("2024-02-29");
    expect(windows(today, true)).toHaveLength(13);
    const periods = windows("2024-01-31", false);
    expect(periods).toHaveLength(12);
    expect(periods[1].end).toBe("2024-03-31");
  });
});

describe("Suivi des réserves", () => {
  it("signale un risque uniquement dégradé et plafonne l’avance à la marge dégradée du prêteur", () => {
    const a = company(),
      b = company("B");
    for (const e of [a, b]) {
      e.plan.convention = "Convention";
      e.plan.ceiling = 50000;
    }
    a.plan.stress.shock = 150000;
    b.plan.stress.shock = 99001;
    const target = watchCompany(a, today);
    expect(risks(target).map((r) => r.scenario)).toEqual(["stress"]);
    const choices = () => optionsFor(target, [target, watchCompany(b, today)], "stress");
    expect(choices()[0].amount).toBe(999);
    b.plan.ceiling = 800;
    expect(choices()[0].amount).toBe(800);
    b.accounts[0].warning = true;
    expect(choices()).toEqual([]);
    b.accounts[0].warning = false;
    b.plan.convention = "Autre";
    expect(choices()).toEqual([]);
    b.plan.convention = "Convention";
    b.accounts[0].booked = null;
    expect(choices()).toEqual([]);
  });
  it("détecte le compte en tension même lorsque la société reste excédentaire", () => {
    const a = company();
    a.accounts.push(...company("B").accounts);
    a.plan.events = [event("debit", -105000)];
    const w = watchCompany(a, today);
    expect(w.base.first).toBeUndefined();
    expect(risks(w)[0]).toMatchObject({ scope: "Compte Compte", gap: 5000, day: "2026-01-03" });
    expect(optionsFor(w, [w], "base")).toEqual([]);
  });
});

describe("Disponible par compte", () => {
  it("rapproche le net explicite au centime et refuse un écart inexpliqué", () => {
    const e = company();
    Object.assign(e.accounts[0], { booked: null, reported: 98000, gap: -2000, historyComplete: true });
    e.plan.events = [{ ...event("ref", -2000), reserved: true }, event("autre", -3500)];
    expect(forecast(e).initial).toBeNull();
    e.plan.accounts = [{ id: "A", default: true, netOfHolds: true, blocked: 0, fixed: 0 }];
    expect(forecast(e).accounts[0]).toMatchObject({
      available: 98000,
      booked: 100000,
      gap: 0,
      reserved: 2000,
      holdCount: 1,
    });
    expect(forecast(e).projection[0].balance).toBe(94500);
    expect(calculate([e], today, {}, true, false).projection[0].balance).toBe(94500);
    e.accounts[0].gap = -1999;
    expect(forecast(e).initial).toBeNull();
    expect(watchCompany(e, today).base.uncertain).toBe(true);
    e.accounts[0].gap = -2000;
    e.accounts[0].historyComplete = false;
    expect(forecast(e).initial).toBeNull();
  });
  it("distingue blocages et réservations sur plusieurs comptes et sociétés", () => {
    const a = company(),
      b = company("B");
    a.accounts.push({ ...a.accounts[0], id: "second", bank: "Autre", booked: 19000 });
    a.plan.accounts = [{ id: "A", blocked: 500, default: true, fixed: 0 }];
    a.plan.events = [
      { ...event("x", -2000), reserved: true },
      { ...event("y", -3500, "second"), match: "x", reserved: true },
    ];
    b.plan.events = [event("x", -2000, "B")];
    expect(forecast(a).initial).toBe(113000);
    expect(calculate([a, b], today, { bank: "Autre" }, false, true).initial).toBe(15500);
    expect(calculate([a, b], today, { entity: "A", account: "A" }, false, true).initial).toBe(97500);
    expect(calculate([a, b], today, {}, false, true).projection[0].balance).toBe(211000);
    a.accounts.pop();
    expect(forecast(a).initial).toBeNull();
    expect(calculate([a, b], today, { entity: "B" }, false, true).initial).toBe(100000);
  });
  it("rattache une réservation à une seule échéance puis libère la retenue au règlement", () => {
    const a = company();
    const due = {
      id: "facture",
      kind: "charge" as const,
      day: today,
      amount: -2000,
      open: -2000,
      label: "Fournisseur",
      mandatory: true,
    };
    a.rows = [due, { ...due, id: "autre" }];
    a.plan.events = [{ ...event("op", -2000), reserved: true, covers: "facture" }];
    const r = forecast(a);
    expect(r.future.map((f) => f.id)).toEqual(["autre"]);
    expect(r.reserve).toBe(2000);
    expect(r.projection[0].balance).toBe(96000);
    a.rows[0] = { ...due, linked: "d", open: 0, account: "A" };
    a.rows.push({
      ...due,
      actual: true,
      id: "d",
      external: "op",
      linked: "facture",
      account: "A",
      open: undefined,
    });
    a.accounts[0].booked = 98000;
    const paid = forecast(a);
    expect(paid.accounts[0].reserved).toBe(0);
    expect(paid.projection[0].balance).toBe(96000);
    expect(paid.details.find((x) => x.id === "op")?.settled).toBe(true);
  });
  it("refuse deux alias d’un débit même si les flux changent d’ordre", () => {
    const a = company();
    a.rows = [{ ...event("tx", -2000), external: "alias", actual: true, day: today }];
    a.plan.events = [event("tx", -2000), { ...event("alias", -2000), reserved: true }];
    for (let i = 0; i < 2; i++) {
      const r = forecast(a);
      expect(r.initial).toBeNull();
      expect(r.details.filter((x) => x.conflict)).toHaveLength(2);
      expect(r.future).toHaveLength(0);
      a.plan.events.reverse();
    }
  });
});

describe("Contrôle des échéances et écarts", () => {
  it("calcule le retard une seule fois depuis la date d’origine et conserve les montants ouverts", () => {
    const e = company();
    e.rows = [
      {
        id: "rent",
        kind: "rent",
        day: "2025-11-01",
        amount: 60000,
        open: 30000,
        label: "Loyer",
        linked: "facture",
      },
      { id: "done", kind: "charge", day: today, amount: -100, open: 0, label: "Payé" },
    ];
    e.plan.events = [
      { ...event("hold", -1500), reserved: true },
      event("future", -300),
      { ...event("later", -500), day: "2026-04-02" },
    ];
    const r = calculate([e], today, {}, true, true);
    expect(r.future[0].day).toBe(today);
    expect(r.deadlines.map((d) => [d.id, d.status, d.remaining])).toEqual([
      ["rent", "En retard", 30000],
      ["hold", "Sous 7 jours", -1500],
      ["future", "Sous 7 jours", -300],
    ]);
    expect(r.projection[0].income).toBe(30000);
    expect(r.projection[0].expense).toBe(300);
    expect(calculate([e], today, {}, false, false).deadlines).toHaveLength(4);
  });
  it("compare les périodes échues au plan figé, sans inventer de passé ni confondre entrée et sortie", () => {
    const e = company();
    e.rows = [
      {
        id: "paid",
        actual: true,
        amount: 9000,
        day: "2025-12-31",
        account: "A",
        kind: "rent",
        label: "Crédit",
      },
      { id: "later", actual: true, amount: -3000, day: today, account: "A", kind: "charge", label: "Débit" },
    ];
    expect(forecast(e).yesterday.gap).toBeNull();
    e.history = {
      "2025-12-31/2026-01-01": {
        accounts: ["A"],
        unreliable: [],
        unassigned: false,
        reference: "2025-12-30",
        base: [{ amount: 10000, day: "2025-12-31", account: "A" }],
        stress: [],
      },
    };
    expect(forecast(e).yesterday).toMatchObject({
      plannedReceipts: 10000,
      paid: 0,
      receipts: 9000,
      gap: -1000,
    });
    expect(calculate([e], today, {}, true, false).yesterday.gap).toBe(9000);
    expect(calculate([e, company("B")], today, {}, false, false).yesterday.gap).toBeNull();
    expect(calculate([e, company("B")], today, { account: "A" }, false, false).yesterday.gap).toBe(-1000);
    e.accounts[0].booked = null;
    expect(forecast(e).yesterday.gap).toBeNull();
  });
  it("ne neutralise les transferts identifiés que dans le comparatif de groupe", () => {
    const entities = ["A", "B"].map((id, i) => {
      const e = company(id);
      e.history = {
        "2025-12-31/2026-01-01": {
          accounts: [id],
          unreliable: [],
          unassigned: false,
          reference: "2025-12-30",
          base: [{ amount: i ? 10000 : -10000, day: "2025-12-31", account: id, pair: "t" }],
          stress: [],
        },
      };
      return e;
    });
    expect(calculate(entities, today, {}, false, true).yesterday.plannedReceipts).toBe(0);
    expect(calculate(entities, today, { entity: "B" }, false, true).yesterday.plannedReceipts).toBe(10000);
  });
});

describe("Décisions quotidiennes de trésorerie", () => {
  function semaine() {
    const e = company();
    e.rows = [
      { id: "travaux", day: "2026-01-02", kind: "works", label: "Plomberie", amount: -125000, open: -125000 },
      { id: "loyer", day: "2026-01-05", kind: "rent", label: "Loyer attendu", amount: 80000, open: 80000, linked: "bail" },
    ];
    return e;
  }
  it.each([true, false])("repère le découvert avant le loyer malgré une clôture positive, semaines %s", weekly => {
    const r = calculate([semaine()], today, {}, false, weekly);
    expect(r.projection[0].balance).toBe(55000);
    expect(r.cash.firstNegative).toEqual({day: "2026-01-02", balance: -25000});
    expect(r.cash.low).toEqual(r.cash.firstNegative);
  });
  it("distingue la première alerte du besoin maximal si le loyer est décalé", () => {
    const e = semaine();
    e.rows.push({id:"assurance",day:"2026-01-06",kind:"insurance",label:"Assurance",amount:-2000,open:-2000});
    const r = calculate([e], today, {}, true, true);
    expect(r.cash.low).toEqual({day:"2026-01-06",balance:-27000});
    expect(r.cash.firstNegative?.balance).toBe(-25000);
    expect(forecast(e).cash.low?.balance).toBe(-25000);
  });
  it("ne donne pas de point bas si le solde de départ manque", () => {
    const e = semaine();
    e.accounts[0].booked=null;
    expect(forecast(e).cash).toEqual({low:null,firstNegative:null});
  });
  it("ne déduit ni le capital réglé ni une seconde fois une réservation", () => {
    const e = company();
    e.rows=[{id:"capital",day:today,kind:"principal",label:"Capital réglé",amount:-90000,open:0},
      {id:"reste",day:today,kind:"insurance",label:"Assurance",amount:-2000,open:-2000}];
    e.plan.events=[{...event("artisan",-50000),reserved:true}];
    expect(forecast(e).cash.low?.balance).toBe(48000);
  });
});
