import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { outcomes, TicketList, type TicketRow } from "./ticket-list";
import TicketsPage from "./page";
import { getTickets } from "@/actions/ticket";
import { requirePageSocietyAccess } from "@/lib/active-society";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: vi.fn() }));
vi.mock("@/actions/ticket", () => ({ getTickets: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: () => { throw Error("redirect"); } }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function row(n: number, patch: Partial<TicketRow> = {}): TicketRow {
  return {
    id: String(n), ticketNumber: "TK-" + n, createdAt: n, lastTenant: null, createdLabel: "01/01/2027",
    tenantName: "Élodie Martin", messages: 1, subject: "Fuite à l’étage",
    category: "PLOMBERIE", status: "OUVERT", priority: "URGENTE", ...patch,
  };
}

const sample = [
  row(1), row(2, { status: "EN_ATTENTE" }), row(3, { status: "RESOLU" }),
  row(4, { status: "FERME" }), row(5, { status: "EN_COURS", category: "ASSURANCE", priority: "HAUTE" }),
];
const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const links = () => screen.getAllByRole("link").map(link => link.getAttribute("href"));

it("compte les urgences en attente sans les dossiers terminés", () => {
  render(<TicketList tickets={sample} />);
  fireEvent.click(screen.getByText("Urgences à suivre · 2"));
  expect(links()).toEqual(["/tickets/1", "/tickets/2"]);
  fireEvent.click(screen.getByText("En attente · 1"));
  expect(links()).toEqual(["/tickets/2"]);
  fireEvent.click(screen.getByText("À suivre · 3"));
  expect(links()).toEqual(["/tickets/1", "/tickets/2", "/tickets/5"]);
});

it("croise les critères sans accents et conserve les dossiers fermés accessibles", () => {
  render(<TicketList tickets={sample} />);
  change(/Numéro/, "  ELODIE  etage tk-5 ");
  change(/^Priorité/, "HAUTE");
  change(/^Catégorie/, "ASSURANCE");
  expect(links()).toEqual(["/tickets/5"]);
  change(/^Statut/, "FERME");
  expect(screen.getByRole("status")).toHaveTextContent("Aucun ticket");
  fireEvent.click(screen.getByText("Effacer les filtres"));
  change(/^Statut/, "FERME");
  expect(links()).toEqual(["/tickets/4"]);
});

it("trie par date avec départage stable et restaure l’ordre initial", () => {
  render(<TicketList tickets={[row(3), row(2, { createdAt: 1 }), row(1)]} />);
  change(/^Tri/, "oldest");
  expect(links()).toEqual(["/tickets/1", "/tickets/2", "/tickets/3"]);
  change(/^Tri/, "newest");
  expect(links()).toEqual(["/tickets/3", "/tickets/1", "/tickets/2"]);
  change(/^Tri/, "");
  expect(links()).toEqual(["/tickets/3", "/tickets/2", "/tickets/1"]);
});

it("recherche sur 10 001 tickets au-delà de la tranche visible", () => {
  render(<TicketList tickets={Array.from({ length: 10001 }, (_, i) => row(i + 1))} />);
  expect(screen.getByRole("status")).toHaveTextContent("50 sur 10001");
  fireEvent.click(screen.getByText("Afficher la suite"));
  expect(screen.getByRole("status")).toHaveTextContent("100 sur 10001");
  change(/Numéro/, "TK-10001");
  expect(links()).toEqual(["/tickets/10001"]);
  expect(screen.queryByText("Afficher la suite")).toBeNull();
  change(/Numéro/, "");
  expect(screen.getByRole("status")).toHaveTextContent("50 sur 10001");
});

it("réinitialise la recherche à la bascule de société et ne transmet que les champs d’affichage", async () => {
  vi.mocked(requirePageSocietyAccess).mockResolvedValueOnce("A").mockResolvedValueOnce("B");
  const fixture = (companyName: string) => [{
    ...row(1), messages: [], createdAt: new Date("2027-01-01T23:30:00Z"),
    tenant: { entityType: "PERSONNE_MORALE", companyName, email: "secret@example.invalid" },
    description: "information privée", _count: { messages: 2 },
  }] as unknown as Awaited<ReturnType<typeof getTickets>>;
  vi.mocked(getTickets).mockResolvedValueOnce(fixture("Société Alpha")).mockResolvedValueOnce(fixture("Société Bêta"));
  const page = await TicketsPage();
  const list = page.props.children.find((child: { type: unknown }) => child.type === TicketList);
  expect(JSON.stringify(list.props.tickets)).not.toMatch(/secret|privée/);
  const view = render(page);
  change(/Numéro/, "alpha");
  expect(screen.getByText("02/01/2027")).toBeVisible();
  expect(screen.getByText("2 messages")).toBeVisible();
  view.rerender(await TicketsPage());
  expect(screen.getByLabelText(/Numéro/)).toHaveValue("");
  expect(screen.getByText("Société Bêta")).toBeVisible();
  expect(screen.queryByText("Société Alpha")).toBeNull();
  expect(vi.mocked(getTickets).mock.calls).toEqual([["A"], ["B"]]);
});

it("repère les retours du locataire en cours et en attente sans les tickets terminés", () => {
  render(<TicketList tickets={[
    row(1, { lastTenant: 4000 }), row(2, { lastTenant: 3000, status: "EN_ATTENTE" }),
    row(3, { lastTenant: 2000, status: "EN_COURS" }), row(4, { lastTenant: 1000, status: "RESOLU" }),
    row(5, { lastTenant: 900, status: "FERME" }), row(6, { lastTenant: null }),
  ]} />);
  fireEvent.click(screen.getByText("Réponse à vérifier · 3"));
  expect(links()).toEqual(["/tickets/3", "/tickets/2", "/tickets/1"]);
  change(/^Tri/, "oldest");
  expect(links()).toEqual(["/tickets/1", "/tickets/2", "/tickets/3"]);
  change(/Numéro/, "TK-3");
  expect(links()).toEqual(["/tickets/3"]);
});

it("ne déduit aucune réponse d'un horodatage ambigu et ne transmet pas les contenus", async () => {
  vi.mocked(requirePageSocietyAccess).mockResolvedValueOnce("A");
  const msg = (authorType: string, n: number) => ({ authorType, createdAt: new Date(n), content: "confidentiel" });
  const fixtures = [[msg("TENANT", 4), msg("MANAGER", 3)], [msg("MANAGER", 4)],
    [msg("TENANT", 3), msg("MANAGER", 3)], [], [msg("SYSTEM", 6)]];
  vi.mocked(getTickets).mockResolvedValueOnce(fixtures.map((messages, i) => ({
    ...row(i), messages, createdAt: new Date(1), tenant: { entityType: "PERSONNE_MORALE", companyName: "Test" },
    _count: { messages: messages.length },
  })) as unknown as Awaited<ReturnType<typeof getTickets>>);
  const page = await TicketsPage();
  const list = page.props.children.find((child: { type: unknown }) => child.type === TicketList);
  expect(JSON.stringify(list.props)).not.toContain("confidentiel");
  render(page);
  expect(screen.getByText(/Messages simultanés/)).toBeVisible();
  fireEvent.click(screen.getByText("Réponse à vérifier · 1"));
  expect(links()).toEqual(["/tickets/0"]);
});

it("inclut exactement 48 heures et exclut les réponses plus récentes, ambiguës ou closes", () => {
  const cutoff = Date.parse("2028-03-25T10:00:00Z");
  render(<TicketList asOf={cutoff + 48 * 3600000} tickets={[
    row(1, { lastTenant: cutoff, status: "EN_COURS" }), row(2, { lastTenant: cutoff + 1 }),
    row(3, { lastTenant: cutoff - 1 }), row(4, { lastTenant: "ambiguous" }),
    row(5, { lastTenant: cutoff, status: "FERME" }), row(6),
  ]} />);
  fireEvent.click(screen.getByText("Retour depuis 48 h ou plus · 2"));
  expect(links()).toEqual(["/tickets/3", "/tickets/1"]);
  expect(screen.getByText(/ramener un ticket en cours/)).toBeVisible();
  change(/Numéro/, "TK-1");
  expect(links()).toEqual(["/tickets/1"]);
});

it("isole les égalités sur tickets actifs et permet de croiser la catégorie", () => {
  render(<TicketList tickets={[row(1, { lastTenant: "ambiguous", status: "EN_COURS" }),
    row(2, { lastTenant: "ambiguous", status: "RESOLU" }), row(3, { lastTenant: 50 }),
    row(4, { lastTenant: "ambiguous", category: "ASSURANCE" })]} />);
  fireEvent.click(screen.getByText("Échanges simultanés · 2"));
  expect(links()).toEqual(["/tickets/1", "/tickets/4"]);
  change(/^Catégorie/, "ASSURANCE");
  expect(links()).toEqual(["/tickets/4"]);
});

it("classe toutes les priorités puis départage par ancienneté", () => {
  render(<TicketList tickets={[row(5), row(2, { priority: "NORMALE" }), row(3, { priority: "HAUTE" }),
    row(4, { priority: "BASSE" }), row(1)]} />);
  change(/^Tri/, "priority");
  expect(links()).toEqual([1, 5, 3, 2, 4].map(n => "/tickets/" + n));
});

async function followUpPage() {
  vi.mocked(requirePageSocietyAccess).mockResolvedValueOnce("A");
  const tenant = { entityType: "PERSONNE_MORALE", companyName: "Homonyme" };
  const msg = (n: number, authorType = "TENANT") => ({ authorType, createdAt: new Date(n) });
  const fixtures = [[msg(3), msg(2)], [msg(4), msg(4)], [msg(6), msg(1, "MANAGER")],
    [msg(5), msg(2)], [msg(4)], []];
  vi.mocked(getTickets).mockResolvedValueOnce(fixtures.map((messages, i) => ({
    ...row(i), messages, tenant, tenantId: i < 2 ? "private-a" : i < 4 ? "private-b" : "private-" + i,
    assignedToId: i === 1 ? "private-agent" : null,
    status: i === 3 ? "RESOLU" : i === 4 ? "FERME" : i === 1 ? "EN_ATTENTE" : "EN_COURS",
    createdAt: new Date(1), _count: { messages: messages.length },
  })) as unknown as Awaited<ReturnType<typeof getTickets>>);
  const page = await TicketsPage();
  const list = page.props.children.find((child: { type: unknown }) => child.type === TicketList);
  expect(JSON.stringify(list.props)).not.toContain("private-");
  render(page);
}

it("isole les demandes actives sans gestionnaire, même sans échange", async () => {
  await followUpPage();
  change(/^Suivi des demandes/, "unassigned");
  expect(links()).toEqual(["/tickets/0", "/tickets/2", "/tickets/5"]);
  change(/^Statut/, "REVIEW");
  expect(links()).toEqual(["/tickets/0", "/tickets/2"]);
});

it("ne déduit aucune relance de messages simultanés ou d’une réponse du gestionnaire", async () => {
  await followUpPage();
  change(/^Suivi des demandes/, "consecutive");
  expect(links()).toEqual(["/tickets/0"]);
});

it("regroupe par locataire avant la recherche sans confondre les homonymes", async () => {
  await followUpPage();
  change(/^Suivi des demandes/, "multiple");
  expect(links()).toEqual(["/tickets/0", "/tickets/1"]);
  change(/Numéro/, "TK-1");
  expect(screen.getByText("2 tickets actifs pour ce locataire")).toBeVisible();
  fireEvent.click(screen.getByText("Effacer les filtres"));
  expect(links()).toHaveLength(6);
});

it("filtre la journée de création à Paris sur un dimanche de 23 heures", () => {
  const dates = ["2027-03-27T22:59Z", "2027-03-27T23:00Z", "2027-03-28T21:59Z", "2027-03-28T22:00Z"];
  render(<TicketList tickets={dates.map((d, i) => row(i, { createdAt: Date.parse(d) }))} />);
  change(/^Créé à partir/, "2027-03-28");
  expect(links()).toEqual(["/tickets/1", "/tickets/2", "/tickets/3"]);
  change(/^Créé jusqu/, "2027-03-28");
  expect(links()).toEqual(["/tickets/1", "/tickets/2"]);
  change(/^Créé jusqu/, "2027-03-27");
  expect(screen.getByRole("alert")).toHaveTextContent("fin de période");
  expect(screen.queryAllByRole("link")).toHaveLength(0);
  fireEvent.click(screen.getByText("Effacer les filtres"));
  expect(links()).toHaveLength(4);
});

it("isole les silences de 168 heures à la milliseconde, quel que soit le dernier auteur", () => {
  const now = 7 * 86400000 + 100;
  render(<TicketList asOf={now} tickets={[
    row(1, { lastMessage: 100 }), row(2, { lastMessage: 101 }),
    row(3, { lastTenant: 50, lastMessage: 50 }), row(4, { lastMessage: null, createdAt: 99 }),
    row(5, { status: "FERME" }), row(6, { status: "RESOLU" }), row(7, { lastMessage: now + 1 }),
  ]} />);
  change(/^Suivi des demandes/, "quiet");
  expect(links()).toEqual(["/tickets/1", "/tickets/3", "/tickets/4"]);
  expect(screen.getByText(/Création sans échange/)).toBeVisible();
});

it("trie par activité avant la première page et utilise la création sans message", () => {
  const tickets = Array.from({ length: 60 }, (_, i) => row(i, { lastMessage: i + 1 }));
  tickets.push(row(65, { createdAt: 66, lastMessage: null }));
  render(<TicketList tickets={tickets} />);
  change(/^Tri/, "activity");
  expect(links().slice(0, 3)).toEqual(["/tickets/65", "/tickets/59", "/tickets/58"]);
  expect(links()).toHaveLength(50);
});

it("regroupe les tickets actifs de la sélection au-delà de la pagination et restitue la recherche", () => {
  render(<TicketList tickets={[...Array.from({ length: 52 }, (_, i) => row(i)),
    row(70, { status: "FERME" }), row(71, { category: "ASSURANCE" }), row(72, { subject: "Porte" })]} />);
  change(/Numéro/, "fuite");
  fireEvent.click(screen.getByText(/Synthèse des tickets actifs/));
  fireEvent.click(screen.getByText("Plomberie · 52"));
  expect(screen.getByRole("status")).toHaveTextContent("50 sur 52");
  fireEvent.click(screen.getByText(/Quitter le groupe/));
  expect(screen.getByRole("status")).toHaveTextContent("50 sur 54");
  expect(screen.getByLabelText(/Numéro/)).toHaveValue("fuite");
});

it("répartit les âges à sept et trente jours sans inclure les dates futures", () => {
  const day = 86400000;
  const now = 40 * day;
  const ages = [-1, 0, 7 * day - 1, 7 * day, 30 * day - 1, 30 * day];
  render(<TicketList asOf={now} tickets={ages.map((age, id) => row(id, { createdAt: now - age }))} />);
  fireEvent.click(screen.getByText(/Synthèse des tickets actifs/));
  fireEvent.click(screen.getByText("Moins de 7 jours · 2"));
  expect(links()).toEqual(["/tickets/1", "/tickets/2"]);
  fireEvent.click(screen.getByText("De 7 à moins de 30 jours · 2"));
  expect(links()).toEqual(["/tickets/3", "/tickets/4"]);
  fireEvent.click(screen.getByText("30 jours ou plus · 1"));
  expect(links()).toEqual(["/tickets/5"]);
});

it("réserve les retours urgents aux messages locataires non ambigus sur tickets actifs", () => {
  render(<TicketList tickets={[row(1, { lastTenant: 50 }), row(2, { lastTenant: "ambiguous" }),
    row(3, { lastTenant: 20, priority: "HAUTE" }), row(4, { lastTenant: 30, status: "RESOLU" }), row(5)]} />);
  fireEvent.click(screen.getByText(/Synthèse des tickets actifs/));
  fireEvent.click(screen.getByText("Retours urgents à vérifier · 1"));
  expect(links()).toEqual(["/tickets/1"]);
  change(/^Priorité/, "HAUTE");
  expect(links()).toEqual(["/tickets/3"]);
  expect(screen.queryByText(/Quitter le groupe/)).toBeNull();
});

const week = 7 * 86400000;
const solved = row(1, { status: "RESOLU", createdAt: 0, resolvedAt: 3600000 });
const closed = row(2, { status: "FERME", createdAt: 0, closedAt: 4 * 3600000 });
it("mesure la résolution et non la clôture", () => {
  expect(outcomes([solved, { ...closed, resolvedAt: 3 * 3600000 }, closed], week)).toMatchObject({ count: 2, hours: 2 });
});
it("écarte dates inversées, futures et tickets rouverts", () => {
  expect(outcomes([{ ...solved, resolvedAt: -1 }, { ...closed, resolvedAt: week },
    { ...solved, status: "OUVERT" }, { ...solved, resolvedAt: week + 1 }], week)).toEqual({
    count: 0, hours: null, waiting: [], direct: [],
  });
});
it("respecte la limite exacte des 168 heures", () => {
  expect(outcomes([solved], week + 3599999).waiting).toEqual([]);
  expect(outcomes([solved], week + 3600000).waiting).toEqual([solved]);
});
it("permet de passer des résolutions anciennes aux clôtures directes", () => {
  render(<TicketList tickets={[solved, closed, row(3)]} asOf={2 * week} />);
  fireEvent.click(screen.getByText(/Résolutions et clôtures/));
  fireEvent.click(screen.getByText(/Résolus depuis au moins/));
  expect(links()).toEqual(["/tickets/1"]);
  fireEvent.click(screen.getByText(/^Fermés sans date/));
  expect(links()).toEqual(["/tickets/2"]);
});
