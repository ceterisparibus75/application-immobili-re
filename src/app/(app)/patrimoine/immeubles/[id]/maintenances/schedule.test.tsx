import { afterEach, expect, it, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { day, occurrences, schedule, type Job } from "./schedule";
import { MaintenanceBoard } from "./maintenance-board";
import MaintenancePage from "./page";
import { requirePageSocietyContext } from "@/lib/active-society";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-society-id": "A" }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyContext: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw Error("absent"); } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const today = "2028-01-31";
const sample: Job = {
  id: "1", title: "Chaudière", created: "2028-01-01", planned: "2028-01-05", done: null,
  provider: { id: "p", name: "Atelier" },
};

it("sépare jours passés, échéance du jour, dates absentes et réalisations", () => {
  const x = schedule([sample, { ...sample, planned: null }, { ...sample, planned: today },
    { ...sample, done: today }, { ...sample, planned: "2028-02-02" }], today);
  expect(x.late).toEqual([sample]);
  expect(x.today).toHaveLength(1);
  expect(x.undated).toHaveLength(1);
  expect(x.pending.map(j => j.planned)).toEqual(["2028-01-05", today, "2028-02-02", null]);
});

it("calcule en jours civils de Paris même lors du changement d’heure", () => {
  expect(day(new Date("2027-03-28T22:30:00Z"))).toBe("2027-03-29");
  expect(schedule([{ ...sample, planned: "2027-03-27", done: "2027-03-29" }], today).providers[0].delay).toBe(2);
});

it("sépare les homonymes, le délai de saisie et le retard sans compenser les avances", () => {
  const x = schedule([{ ...sample, done: "2028-01-08" }, { ...sample, done: "2028-01-02" },
    { ...sample, done: "2028-02-01" }, { ...sample, provider: { id: "b", name: "Atelier" } },
    { ...sample, provider: null }], today);
  expect(x.providers).toHaveLength(2);
  expect(x.providers[0]).toMatchObject({ timed: 2, duration: 4, delay: 1.5, measured: 2 });
  expect(x.providers[1]).toMatchObject({ duration: null, delay: null });
});

it("retient les réalisations rétroactives dans l’historique sans inventer de délai", () => {
  const result = schedule([{ ...sample, done: "2027-12-01", planned: null }], today).providers[0];
  expect(result.history).toHaveLength(1);
  expect(result.duration).toBeNull();
  expect(result.delay).toBeNull();
});

it("revient au 31 après février et ne perd pas le 29 février", () => {
  expect(occurrences(today, 1, today).slice(0, 3)).toEqual(["2028-02-29", "2028-03-31", "2028-04-30"]);
  expect(occurrences("2024-02-29", 12, today)).toEqual(["2027-02-28", "2028-02-29"]);
  expect(occurrences(today, 24, today)).toEqual(["2030-01-31"]);
  expect(occurrences(today, 0, today)).toEqual([]);
});

it("garde la dernière échéance passée et celle du jour sur un cycle ancien", () => {
  expect(occurrences("2000-01-31", 3, today)).toEqual(["2027-10-31", today, "2028-04-30", "2028-07-31", "2028-10-31"]);
});

it("filtre les interventions et affiche des propositions réversibles avec les expirations", () => {
  render(<MaintenanceBoard jobs={[sample, { ...sample, id: "2", title: "Toiture", done: today }]}
    checks={[{ id: "c", title: "DPE", date: today }]} today={today} canRead={false} />);
  fireEvent.click(screen.getByText("En retard · 1"));
  expect(screen.getByText("Chaudière")).toBeVisible();
  expect(screen.getByText(/Expiration du diagnostic/)).toBeVisible();
  fireEvent.click(screen.getByText("Choisir les contrôles périodiques"));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
  expect(screen.getByText("29/02/2028")).toBeVisible();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "0" } });
  expect(screen.queryByText("29/02/2028")).toBeNull();
});

const params = Promise.resolve({ id: "bat" });
const access = () => vi.mocked(requirePageSocietyContext).mockResolvedValue({ societyId: "A", userId: "u" } as never);
it("refuse avant toute lecture sans accès au patrimoine", async () => {
  vi.mocked(requirePageSocietyContext).mockRejectedValueOnce(Error("refus"));
  await expect(MaintenancePage({ params })).rejects.toThrow("refus");
  expect(prismaMock.building.findFirst).not.toHaveBeenCalled();
});

it("filtre par société et immeuble sans limiter aux dix derniers", async () => {
  access();
  prismaMock.building.findFirst.mockResolvedValue(null);
  await expect(MaintenancePage({ params })).rejects.toThrow("absent");
  const query = prismaMock.building.findFirst.mock.calls[0][0];
  expect(query?.where).toEqual({ id: "bat", societyId: "A" });
  expect(query?.select?.maintenances).not.toHaveProperty("take");
});

it("masque les coordonnées et identifiants sans lecture des contacts", async () => {
  access();
  vi.mocked(getOptionalSocietyActionContext).mockResolvedValue(null);
  prismaMock.building.findFirst.mockResolvedValue({ name: "Test", lots: [], diagnostics: [], maintenances: [
    { id: "1", title: "Fuite", createdAt: new Date(), completedAt: null, scheduledAt: null, contactId: "privé" },
  ] } as never);
  const page = await MaintenancePage({ params });
  const board = page.props.children.find((child: { type: unknown }) => child.type === MaintenanceBoard);
  expect(board.props.canRead).toBe(false);
  expect(board.props.jobs[0].provider).toBeNull();
  expect(JSON.stringify(board.props)).not.toContain("privé");
  expect(prismaMock.contact.findMany).not.toHaveBeenCalled();
});

it("limite l’historique aux prestataires de la société rattachés à cet immeuble", async () => {
  access();
  vi.mocked(getOptionalSocietyActionContext).mockResolvedValue({ userId: "u", societyId: "A" });
  prismaMock.building.findFirst.mockResolvedValue({ name: "Test", lots: [], diagnostics: [], maintenances: [
    { id: "1", title: "Fuite", createdAt: new Date(), completedAt: null, scheduledAt: null, contactId: "p" },
  ] } as never);
  prismaMock.contact.findMany.mockResolvedValue([{ id: "p", name: "Durand", company: "Atelier" }] as never);
  const page = await MaintenancePage({ params });
  expect(prismaMock.contact.findMany).toHaveBeenCalledWith({
    where: { societyId: "A", contactType: "PRESTATAIRE", maintenances: { some: { buildingId: "bat" } } },
    select: { id: true, name: true, company: true },
  });
  const board = page.props.children.find((child: { type: unknown }) => child.type === MaintenanceBoard);
  expect(board.props.jobs[0].provider).toEqual({ id: "p", name: "Atelier · Durand" });
});

it("prépare un contrôle sans historique et interdit une dernière réalisation future", () => {
  render(<MaintenanceBoard jobs={[]} checks={[]} today={today} canRead={false} />);
  fireEvent.click(screen.getByText("Choisir les contrôles périodiques"));
  fireEvent.change(screen.getByLabelText("Contrôle à simuler"), { target: { value: "Ventilation" } });
  fireEvent.change(screen.getByLabelText("Dernière réalisation"), { target: { value: "2028-02-01" } });
  expect(screen.getByText("Simuler un contrôle")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Dernière réalisation"), { target: { value: "2027-05-12" } });
  fireEvent.click(screen.getByText("Simuler un contrôle"));
  expect(screen.getByText("12/05/2028")).toBeVisible();
  fireEvent.click(screen.getByText("Effacer toutes les simulations de contrôle"));
  expect(screen.queryByText("12/05/2028")).toBeNull();
});

it("isole un lot introuvable des travaux communs et ne transmet pas sa référence", async () => {
  access();
  vi.mocked(getOptionalSocietyActionContext).mockResolvedValue(null);
  const fields = { title: "Test", createdAt: new Date(), completedAt: null, scheduledAt: null, cost: 0, isPaid: false };
  prismaMock.building.findFirst.mockResolvedValue({
    name: "Bâtiment A", lots: [{ id: "local", number: "12" }], diagnostics: [],
    maintenances: [
      { ...fields, id: "1", lotId: "local" },
      { ...fields, id: "2", lotId: "autre-bâtiment" },
      { ...fields, id: "3", lotId: null },
    ],
  } as never);
  const page = await MaintenancePage({ params });
  const board = page.props.children.find((child: { type: unknown }) => child.type === MaintenanceBoard);
  expect(board.props.jobs.map((j: { lot: unknown }) => j.lot)).toEqual([
    { id: "local", number: "12" }, { id: "unknown", number: "Lot non retrouvé" }, null,
  ]);
  expect(JSON.stringify(board.props)).not.toContain("autre-bâtiment");
});

it("couvre sept dates inclusives avec le 29 février", () => {
  const dates = ["2028-02-26", "2028-02-27", "2028-02-29", "2028-03-04", "2028-03-05", null];
  const jobs = dates.map((planned, id) => ({ ...sample, id: String(id), planned }));
  expect(schedule(jobs, "2028-02-27").week.map(j => j.planned)).toEqual(dates.slice(1, 4));
});

it("isole les retards de sept jours révolus sur les interventions à faire", () => {
  const due = { ...sample, planned: "2028-01-24" };
  const jobs = [due, { ...due, planned: "2028-01-25" }, { ...due, done: today }];
  expect(schedule(jobs, today).overdueWeek).toEqual([due]);
});

it("ordonne les demandes anciennes sans date et écarte les saisies futures", () => {
  const jobs = ["2028-01-24", "2028-01-25", "2027-12-29", "2028-02-01"]
    .map((created, id) => ({ ...sample, id: String(id), planned: null, created }));
  expect(schedule(jobs, today).stale.map(j => j.id)).toEqual(["2", "0"]);
});

it("bascule entre les trois horizons sans modifier les interventions", () => {
  render(<MaintenanceBoard jobs={[sample, { ...sample, id: "2", title: "Sol", planned: null },
    { ...sample, id: "3", title: "Porte", planned: today }]} checks={[]} today={today} canRead />);
  const board = within(screen.getByText("Sur 7 jours · 1").closest("section")!);
  fireEvent.click(board.getByText("Sur 7 jours · 1"));
  expect(board.getByText("Porte")).toBeVisible();
  fireEvent.click(board.getByText("Retard de 7 jours ou plus · 1"));
  expect(board.getByText("En retard de 26 j")).toBeVisible();
  fireEvent.click(board.getByText("Sans date depuis 7 jours ou plus · 1"));
  expect(board.getByText("À planifier · saisie du 01/01/2028")).toBeVisible();
});

it("calcule la médiane sur les seuls délais mesurables, sans écraser la moyenne", () => {
  const jobs = ["2028-01-02", "2028-01-05", "2028-01-06", "2028-01-31", "2028-02-01", "2027-12-01"]
    .map((done, id) => ({ ...sample, id: String(id), done }));
  expect(schedule(jobs, today).providers[0]).toMatchObject({ median: 4.5, duration: 10, timed: 4 });
  expect(schedule(jobs.slice(0, 3), today).providers[0].median).toBe(4);
  expect(schedule([sample], today).providers[0].median).toBeNull();
});

it("compte les avances et les réalisations ponctuelles sans les dates manquantes", () => {
  const jobs = [{ ...sample, done: sample.planned }, { ...sample, done: "2028-01-04" },
    { ...sample, done: "2028-01-06" }, { ...sample, planned: null, done: today }, sample];
  expect(schedule(jobs, today).providers[0]).toMatchObject({ onTime: 2, measured: 3 });
});

it("choisit le prochain passage dès aujourd’hui et sépare les retards", () => {
  const jobs = [{ ...sample, planned: "2028-02-02" }, { ...sample, planned: null },
    sample, { ...sample, planned: today }, { ...sample, done: today }];
  const provider = schedule(jobs, today).providers[0];
  expect(provider.next?.planned).toBe(today);
  expect(provider.overdue).toEqual([sample]);
  expect(schedule([sample], today).providers[0].next).toBeNull();
});

it("limite le suivi des prestataires aux interventions en retard sans toucher l’échéancier", () => {
  render(<MaintenanceBoard jobs={[sample, { ...sample, id: "2", title: "Sol", planned: today },
    { ...sample, id: "3", provider: { id: "q", name: "Toiture" }, planned: today },
    { ...sample, id: "4", done: sample.planned }]} today={today} checks={[]} canRead />);
  const section = within(screen.getByText("Prestataires de l’immeuble").closest("section")!);
  fireEvent.click(section.getByText("Atelier", { selector: "summary strong" }).closest("summary")!);
  expect(section.getByText(/Délai médian/)).toHaveTextContent("4 j");
  expect(section.getByText(/À la date prévue ou en avance/)).toHaveTextContent("100 %");
  fireEvent.click(section.getByRole("checkbox"));
  expect(section.queryByText("Toiture")).toBeNull();
  expect(section.queryByText("Sol")).toBeNull();
  expect(section.getByText(/Retards en cours/)).toHaveTextContent("05/01/2028");
  expect(screen.getByText("À réaliser · 3")).toBeVisible();
});

function preventive() {
  const checks = ["2028-01-30", today, "2028-02-06", "2028-02-07", "2028-02-29", "2028-03-01"]
    .map((date, index) => ({ id: String(index), date, title: "Test" + index }));
  render(<MaintenanceBoard jobs={[]} checks={checks} today={today} canRead={false} />);
}
function simulate(title: string) {
  fireEvent.change(screen.getByLabelText("Contrôle à simuler"), { target: { value: title } });
  fireEvent.change(screen.getByLabelText("Dernière réalisation"), { target: { value: "2027-01-31" } });
  fireEvent.click(screen.getByText("Simuler un contrôle"));
}
it("filtre la semaine de J à J+6 et les dates passées", () => {
  preventive();
  fireEvent.click(screen.getByText("Sur 7 jours"));
  expect(screen.getAllByText(/Expiration du diagnostic/)).toHaveLength(2);
  expect(screen.getByText(/Test2/)).toBeTruthy();
  fireEvent.click(screen.getByText("Dates passées"));
  expect(screen.getAllByText(/Expiration du diagnostic/)).toHaveLength(1);
  expect(screen.getByText(/Test0/)).toBeTruthy();
});
it("inclut le 29 février à J+29", () => {
  preventive();
  fireEvent.click(screen.getByText("Sur 30 jours"));
  expect(screen.getByText(/Test4/)).toBeTruthy();
  expect(screen.queryByText(/Test5/)).toBeNull();
});
it("conserve le décompte du jour quand une source est masquée", () => {
  preventive();
  simulate("Pompe");
  fireEvent.click(screen.getByLabelText(/Dates à plusieurs/));
  expect(screen.getAllByText("2 échéances ce jour")).toHaveLength(2);
  fireEvent.click(screen.getByText("Contrôles seuls"));
  expect(screen.queryByText(/Expiration du diagnostic/)).toBeNull();
  expect(screen.getByText("2 échéances ce jour")).toBeTruthy();
  fireEvent.click(screen.getByText("Diagnostics seuls"));
  expect(screen.getAllByText(/Expiration du diagnostic/)).toHaveLength(1);
});
it("retire une simulation sans recycler la fréquence de sa voisine", () => {
  preventive();
  simulate("Pompe");
  simulate("Ascenseur");
  fireEvent.change(screen.getAllByRole("combobox", { hidden: true }).at(-1)!, { target: { value: "3" } });
  fireEvent.click(screen.getByText(/Retirer la simulation Pompe/));
  simulate("Chaudière");
  expect(screen.getByLabelText(/Ascenseur/)).toHaveValue("3");
  expect(screen.getByLabelText(/Chaudière/)).toHaveValue("12");
});
