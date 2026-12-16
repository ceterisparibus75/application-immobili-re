import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { RentSimulator } from "@/components/revisions/rent-simulator";
import { loadLeaseRevisionProposal } from "@/lib/rent-revision-loader";
import { isL145_39Exceeded } from "@/lib/revision-letter";
import { getLeaseRentSimulation } from "./rent-simulation";

// Audit du 16/12/2026 (A440 à A443) : scénarios de l'audit au résultat inversé.
// Moteur de révision, action et composant réels ; Prisma simulé ; au 16/12/2026.

const id = "clh3x2z4k0001qh8g7z1y2v3t";
const societyId = "society-1";
const now = new Date("2026-12-16T10:00:00Z");
const d = (year: number) => new Date(year, 0, 1);

function setLease(extra: Record<string, unknown> = {}) {
  const lease = {
    id, societyId, status: "EN_COURS", leaseType: "COMMERCIAL_369", indexationRegime: "ECHELLE_MOBILE",
    startDate: d(2026), entryDate: null, indexType: "POURCENTAGE_FIXE", revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE", currentRentHT: 1000, baseRentHT: 1000, fixedAnnualIndexationRate: 3,
    fixedRateMode: "PAR_REVISION", lot: { dpeClass: "B", building: { postalCode: "69003", diagnostics: [] } },
    rentRevisions: [], amendments: [], ...extra,
  };
  db.lease.findFirst.mockResolvedValue(lease as never);
}

async function simulate(years: number) {
  const result = await getLeaseRentSimulation(societyId, { leaseId: id, years });
  expect(result.success, result.error).toBe(true);
  return result.data!;
}

const proposal = async () => (await loadLeaseRevisionProposal(db, societyId, id, { now }))!.proposal;

beforeEach(() => {
  mockAuthSession("LECTURE", societyId);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  db.inseeIndex.findMany.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("A440 — gel DPE et proposition en attente", () => {
  const habitationF = {
    indexationRegime: "LOI_1989", leaseType: "HABITATION", indexType: "IRL", baseIndexQuarter: "T2 2026",
    baseIndexValue: 100, lot: { dpeClass: "F", building: { diagnostics: [] } },
  };

  it("logement classé F : la proposition en attente ne lève plus le gel de la projection", async () => {
    setLease(habitationF);
    expect((await proposal()).blockReason?.code).toBe("DPE_FREEZE");
    const a = await simulate(3);
    expect(a.frozen).toBe(true);
    expect(a.frozenPendingProposal).toBe(false);
    expect(a.result.finalRentHT).toBe(1000);

    setLease({
      ...habitationF,
      rentRevisions: [{ id: "p", status: "PROPOSEE", previousRentHT: 1000, newRentHT: 1020, scheduledDate: d(2027), effectiveDate: d(2027) }],
    });
    expect((await proposal()).blockReason?.code).toBe("PENDING_EXISTS");
    const b = await simulate(3);
    expect(b.frozen).toBe(true);
    expect(b.frozenPendingProposal).toBe(true);
    expect(b.startRentHT).toBe(1000); // et non 1 020 € (hausse proposée)
    expect(b.result.steps.every((s) => s.rentAfter === 1000)).toBe(true); // et non 1 040,40 € puis 1 061,21 €
    expect(b.result.finalRentHT).toBe(1000);

    render(createElement(RentSimulator, { societyId, leaseId: id, initial: b }));
    expect(document.body.textContent).toContain("Proposition de révision à réexaminer");
    expect(document.body.textContent).toContain("loyer gelé, aucune hausse projetée");
  });

  it("témoin : logement classé D avec proposition en attente, la proposition reste le point de départ", async () => {
    setLease({
      ...habitationF,
      lot: { dpeClass: "D", building: { diagnostics: [] } },
      rentRevisions: [{ id: "p", status: "PROPOSEE", previousRentHT: 1000, newRentHT: 1020, scheduledDate: d(2027), effectiveDate: d(2027) }],
    });
    const r = await simulate(3);
    expect(r.frozen).toBe(false);
    expect(r.frozenPendingProposal).toBe(false);
    expect(r.startRentHT).toBe(1020);
  });
});

describe("A440 (relecture adverse) — gel DPE : hausse seulement, date de validation, contrat en cours", () => {
  const ymd = (y: number, m: number, day: number) => new Date(y, m - 1, day);
  const habitationF = {
    indexationRegime: "LOI_1989", leaseType: "HABITATION", indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 3,
    startDate: ymd(2024, 1, 1), endDate: ymd(2027, 1, 1), durationMonths: 36,
    society: { naturalPersonLessor: false },
    lot: { dpeClass: "F", building: { postalCode: "69003", diagnostics: [] } },
  };

  it("proposition à la BAISSE sur un logement F : pas de « hausse en attente », elle reste le point de départ", async () => {
    setLease({
      ...habitationF,
      rentRevisions: [{ id: "p", status: "PROPOSEE", previousRentHT: 1000, newRentHT: 980, scheduledDate: d(2027), effectiveDate: d(2027) }],
    });
    const r = await simulate(3);
    expect(r.frozenPendingProposal).toBe(false);
    expect(r.startRentHT).toBe(980);
    render(createElement(RentSimulator, { societyId, leaseId: id, initial: r }));
    expect(document.body.textContent).not.toContain("une hausse est en attente");
  });

  it("gel évalué à la date d'effet de la validation (aujourd'hui), pas à l'échéance", async () => {
    // Bail vide de 9 ans du 01/12/2017 : reconduit le 01/12/2026 → gel à partir de cette date.
    // Échéance du 15/11/2026 non notifiée : la validation la daterait du 16/12/2026.
    setLease({
      ...habitationF,
      startDate: ymd(2017, 12, 1), endDate: ymd(2026, 12, 1), durationMonths: 108,
      rentRevisions: [
        { id: "p", status: "PROPOSEE", previousRentHT: 1000, newRentHT: 1030, scheduledDate: ymd(2026, 11, 15), effectiveDate: ymd(2026, 11, 15), notifiedAt: null },
      ],
    });
    const r = await simulate(3);
    expect(r.frozenPendingProposal).toBe(true);
    expect(r.startRentHT).toBe(1000);
  });

  it("contrat conclu en 2021 pour 6 ans, pas encore reconduit : pas de gel aujourd'hui, gel projeté à la reconduction", async () => {
    setLease({ ...habitationF, startDate: ymd(2021, 3, 1), endDate: ymd(2027, 3, 1), durationMonths: 72 });
    expect((await proposal()).blockReason?.code).not.toBe("DPE_FREEZE");
    const r = await simulate(3);
    expect(r.frozen).toBe(false);
    expect(new Date(r.freezeFrom!).getTime()).toBe(ymd(2027, 3, 1).getTime());
    // Échéance du 01/03/2026 due et non préparée : effet aujourd'hui, avant la reconduction →
    // hausse ; échéances à partir du 01/03/2027 : gelées (et non +3 % chaque année).
    const later = r.result.steps.filter((s) => new Date(s.date).getTime() >= ymd(2027, 3, 1).getTime());
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((s) => s.variationPct === 0)).toBe(true);
    const earlier = r.result.steps.filter((s) => new Date(s.date).getTime() < ymd(2027, 3, 1).getTime());
    expect(earlier.every((s) => s.variationPct > 0)).toBe(true);
    render(createElement(RentSimulator, { societyId, leaseId: id, initial: r }));
    expect(document.body.textContent).toContain("sera gelé à partir du 01/03/2027");
  });

  it("outre-mer (La Réunion) : contrat conclu le 01/01/2023, avant le 02/07/2024 → pas de gel ; en métropole → gel", async () => {
    const lease = { ...habitationF, startDate: ymd(2023, 1, 1), endDate: ymd(2029, 1, 1), durationMonths: 72 };
    setLease({ ...lease, lot: { dpeClass: "F", building: { postalCode: "97400", diagnostics: [] } } });
    expect((await proposal()).blockReason?.code).not.toBe("DPE_FREEZE");
    setLease(lease);
    expect((await proposal()).blockReason?.code).toBe("DPE_FREEZE");
    expect((await proposal()).blockReason?.message).toContain("art. 17-1, III, loi du 6 juillet 1989");
  });

  it("meublé (art. 25-9) reconduit le 01/10/2022 : gel", async () => {
    setLease({ ...habitationF, leaseType: "MEUBLE", startDate: ymd(2021, 10, 1), endDate: ymd(2022, 10, 1), durationMonths: 12 });
    expect((await proposal()).blockReason?.code).toBe("DPE_FREEZE");
  });

  it("premier calcul sans simulation affichée : la saisie illisible ne parle pas d'une simulation précédente", async () => {
    setLease();
    render(createElement(RentSimulator, { societyId, leaseId: id, initial: null }));
    fireEvent.change(document.querySelector("#sim-variation") as HTMLInputElement, { target: { value: "quatre" } });
    fireEvent.click(screen.getByText("Simuler"));
    await waitFor(() => expect(document.querySelector("p.text-destructive")).not.toBeNull());
    const message = document.querySelector("p.text-destructive")?.textContent ?? "";
    expect(message).toContain("est illisible");
    expect(message).not.toContain("reste celle de la dernière hypothèse calculée");
    expect(message).toContain("Aucune simulation n'a encore été calculée");
  });
});

describe("A443 — seuil L. 145-39 : même règle pour le moteur, le courrier et le simulateur", () => {
  it("fixation 1 000,03 €, loyer 1 250,04 € : les trois déclenchent l'alerte", async () => {
    setLease({ baseRentHT: 1000.03, currentRentHT: 1225.53, fixedAnnualIndexationRate: 2 });
    const p = await proposal();
    const r = await simulate(1);
    expect(p.newRentHT).toBe(1250.04);
    expect(p.alerts.some((a) => a.code === "L145_39_THRESHOLD")).toBe(true);
    expect(r.result.finalRentHT).toBe(p.newRentHT);
    expect(r.result.l145_39).not.toBeNull(); // le simulateur ne se tait plus
    expect(r.result.l145_39?.rentHT).toBe(1250.04);
    expect(r.result.l145_39?.lastFixationRentHT).toBe(1000.03);
    expect(isL145_39Exceeded("ECHELLE_MOBILE", 1250.04, 1000.03)).toBe(true);
  });

  it("loyer exactement à +25 % : aucune alerte nulle part (dépassement strict)", async () => {
    setLease({ baseRentHT: 1000, currentRentHT: 1225.49, fixedAnnualIndexationRate: 2 });
    const p = await proposal();
    const r = await simulate(1);
    expect(p.newRentHT).toBe(1250);
    expect(p.alerts.some((a) => a.code === "L145_39_THRESHOLD")).toBe(false);
    expect(r.result.l145_39).toBeNull();
  });
});

describe("A441 — taux fixe par révision ou par an", () => {
  it("taux par révision tous les 24 mois : plus jamais « par an », équivalent annuel indiqué", async () => {
    setLease({ startDate: d(2025), revisionFrequency: 24 });
    const a = await simulate(2);
    expect(a.result.finalRentHT).toBe(1030);
    expect(a.fixedRateMode).toBe("PAR_REVISION");
    expect(a.annualizedVariationPct).toBe(1.49);
    render(createElement(RentSimulator, { societyId, leaseId: id, initial: a }));
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("+3,00 % par an");
    expect(text).toContain("+3,00 % par révision (révision tous les 24 mois, soit +1,49 % par an en équivalent annuel)");
    expect(text).toContain("Taux fixe appliqué à chaque révision (%)");
    cleanup();

    setLease({ startDate: d(2025), revisionFrequency: 24, fixedRateMode: "PAR_AN" });
    const b = await simulate(2);
    expect(b.result.finalRentHT).toBe(1060.9);
    expect(b.fixedRateMode).toBe("PAR_AN");
    render(createElement(RentSimulator, { societyId, leaseId: id, initial: b }));
    expect(document.body.textContent).toContain("+3,00 % par an, capitalisé entre deux révisions (révision tous les 24 mois)");
    expect(document.body.textContent).toContain("Taux fixe annuel, capitalisé (%)");
  });
});

describe("A442 — saisies au format français", () => {
  const button = () => screen.getByText("Simuler").closest("button") as HTMLButtonElement;

  it("« 4,5 % » et « 1 500,00 » sont lus et appliqués", async () => {
    setLease();
    const initial = await simulate(1);
    render(createElement(RentSimulator, { societyId, leaseId: id, initial }));
    fireEvent.change(document.querySelector("#sim-variation") as HTMLInputElement, { target: { value: "4,5 %" } });
    fireEvent.change(document.querySelector("#sim-target") as HTMLInputElement, { target: { value: "1 500,00" } });
    fireEvent.click(screen.getByText("Simuler"));
    await waitFor(() => expect(document.body.textContent).toContain("+4,50 % par révision"));
    expect(document.body.textContent).toContain("valeur saisie");
    expect(document.body.textContent).toContain("année 1 :");
    expect(document.querySelector("p.text-destructive")).toBeNull();
  });

  it("saisie illisible : message précis, aucun calcul avec la valeur par défaut", async () => {
    setLease();
    const initial = await simulate(1);
    render(createElement(RentSimulator, { societyId, leaseId: id, initial }));
    db.lease.findFirst.mockClear();
    fireEvent.change(document.querySelector("#sim-variation") as HTMLInputElement, { target: { value: "quatre" } });
    fireEvent.change(document.querySelector("#sim-target") as HTMLInputElement, { target: { value: "1 500,00" } });
    fireEvent.click(screen.getByText("Simuler"));
    await waitFor(() => expect(document.querySelector("p.text-destructive")).not.toBeNull());
    const message = document.querySelector("p.text-destructive")?.textContent ?? "";
    expect(message).toContain("La variation saisie « quatre » est illisible");
    expect(message).toContain("reste celle de la dernière hypothèse calculée");
    expect(db.lease.findFirst).not.toHaveBeenCalled(); // aucun calcul relancé
    expect(button().disabled).toBe(false);
  });
});
