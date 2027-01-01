import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import Page from "./page";
const fx = vi.hoisted(() => ({ s: "atlas", query: "", read: vi.fn(), write: vi.fn(), verify: vi.fn() }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: fx.s } }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(fx.query) }));
vi.mock("@/actions/lease-desk", () => ({ readDesk: fx.read, attachDesk: fx.write, verifyDesk: fx.verify }));
const doc = (id: string) => ({ id, name: "PDF-" + id, rootId: id, slot: "T1", source: "GED", created: "2025-01-03", at: "2025-01-02", received: "", sourceStamp: "x", buildingId: "b", tenantId: "t", lotId: null, leaseId: null, stamp: "s", version: 1, nominal: 120, due: 120, carry: 0, credit: 0, direct: id === "a" });
const charge = (id: string) => ({ id, stamp: "s", description: "Eau " + id, buildingId: "b", amount: 120, proofs: [id], periodStart: new Date("2024-12-31"), periodEnd: new Date("2025-01-02") });
const data = () => ({ owner: "gestion", revision: "rev", sites: [{ id: "b", name: "Bêta", total: 1000, sum: 1000, lots: [{ id: "l", number: "P1", lotType: "Parking", units: 50 }, { id: "m", number: "B1", lotType: "Bureau", units: 950 }] }],
    targets: [{ id: "bail", name: "Atlas Bail", stamp: "c", tenantId: "t", lots: [{ id: "l", buildingId: "b", number: "P1" }] }],
    balances: [{ id: "bail", stamp: "p", days: [], provisions: [{ name: "Fictif Un", called: 90000, paid: 50000 }, { name: "Fictif Deux", called: 30000, paid: 20000 }], calls: [{ id: "f", name: "Facture F", paid: 20500, credit: 19000, balance: 20500, notes: [{ id: "av", invoiceNumber: "AV1" }] }] }],
    entries: [], charges: [charge("a"), charge("b")], docs: [doc("a"), doc("b")] });
const cookie = () => {
    document.cookie = "active-society-id=" + fx.s + "; path=/";
};
beforeEach(() => {
    sessionStorage.clear();
    vi.resetAllMocks();
    fx.query = "";
    fx.s = "atlas";
    cookie();
    fx.read.mockResolvedValue(data());
});
afterEach(() => {
    cleanup();
    sessionStorage.clear();
    document.cookie = "active-society-id=; max-age=0; path=/";
});
const card = (id = "a") => within(document.getElementById("doc-" + id)!);
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const change = (e: HTMLElement, value: string) => fireEvent.change(e, { target: { value } });
const open = async () => {
    const v = render(<Page />);
    await screen.findByText(/PDF-a · v1/);
    return v;
};
const site = () => change(screen.getByLabelText(/^Immeuble$/), "b");
const select = async () => {
    const v = await open();
    site();
    return v;
};
const year = async () => {
    change(screen.getByLabelText(/^Exercice/), "2025");
    await screen.findByText(/PDF-a · v1/);
};

it("33 explique les deux compteurs", async () => {
    await select();
    expect(text()).toContain("1 en lien direct avec un immeuble et 1 par lot, bail ou relevé");
});

it("40 masque Atlas immédiatement puis ignore sa réponse tardive", async () => {
    const v = await open();
    let finish!: (d: unknown) => void;
    fx.read.mockReturnValueOnce(new Promise(r => finish = r));
    fireEvent.click(screen.getByText("Rapprocher avant reprise"));
    const delta = data();
    delta.docs = [doc("delta")];
    fx.read.mockResolvedValue(delta);
    fx.s = "delta";
    cookie();
    v.rerender(<Page />);
    expect(text()).not.toContain("PDF-a");
    await screen.findByText(/PDF-delta/);
    await act(async () => finish(data()));
    expect(text()).not.toContain("PDF-a");
    expect(text()).toContain("PDF-delta");
    expect(fx.write).not.toHaveBeenCalled();
});

it("42 ouvre le brouillon depuis le PDF existant", async () => {
    fx.query = "societe=atlas&piece=a";
    await open();
    const e = card().getByText(/Brouillon d’appel/);
    fireEvent.click(e);
    expect(e.closest("details")!.open).toBe(true);
    expect((card().getByLabelText(/^Nominal/) as HTMLInputElement).value).toBe("120");
    expect(card().getByText("Fiche GED").getAttribute("href")).toContain("documentId=a");
    expect(fx.write).not.toHaveBeenCalled();
});

it("45 réception vide malgré dépôt daté", async () => {
    await open();
    expect(text()).toContain("2025-01-03");
    expect((card().getByLabelText(/Réception à confirmer/) as HTMLInputElement).value).toBe("");
});

it("46 nature indécise et quatre choix indépendants", async () => {
    await open();
    const nature = card().getByLabelText(/^Nature/) as HTMLSelectElement;
    expect(nature.value).toBe("À qualifier");
    for (const v of ["Travaux", "Fonds", "Charges courantes", "Frais bailleur"]) {
        change(nature, v);
        expect(nature.value).toBe(v);
    }
    expect(fx.write).not.toHaveBeenCalled();
});

it("50 affiche pour chacun le triplet déjà calculé", async () => {
    await select();
    expect(text()).toMatch(/Fictif Un · appelées 900,00 € · versées au prorata 500,00 € · à justifier 400,00 €/);
    expect(text()).toMatch(/Fictif Deux · appelées 300,00 € · versées au prorata 200,00 € · à justifier 100,00 €/);
});

it("55 signale les deux dépenses égales et les conserve", async () => {
    await select();
    expect(screen.getAllByText(/Rapprochement incertain/)).toHaveLength(2);
    for (const id of ["a", "b"])
        expect(document.getElementById("charge-" + id)).toBeTruthy();
    expect(fx.write).not.toHaveBeenCalled();
});

it("56 vise le justificatif exact sur page et hors page", async () => {
    const d = data();
    d.docs = [doc("a"), ...Array.from({ length: 50 }, (_, i) => doc("n" + i)), doc("b")];
    fx.read.mockResolvedValue(d);
    const v = await select();
    expect(screen.getByText(/Justificatif · PDF-a/).getAttribute("href")).toBe("#doc-a");
    const href = screen.getByText(/Justificatif · PDF-b/).getAttribute("href")!;
    expect(href).toBe("/baux/revue?societe=atlas&piece=b");
    v.unmount();
    fx.query = href.split("?")[1];
    render(<Page />);
    await screen.findByText(/PDF-b · v1/);
    expect(document.querySelector("article")?.id).toBe("doc-b");
});

it("59 restaure immeuble et exercice dans la société uniquement", async () => {
    const v = await select();
    await year();
    v.unmount();
    const w = await open();
    expect((screen.getByLabelText(/^Exercice/) as HTMLSelectElement).value).toBe("2025");
    expect((screen.getByLabelText(/^Immeuble$/) as HTMLSelectElement).value).toBe("b");
    w.unmount();
    fx.s = "delta";
    cookie();
    await open();
    expect((screen.getByLabelText(/^Immeuble$/) as HTMLSelectElement).value).toBe("");
});

it("36 filtre par site et exercice et corrige avant confirmation", async () => {
    const d = data();
    d.docs.push({ ...doc("x"), buildingId: "autre" }, Object.assign(doc("y"), { exercise: 2023 }));
    d.charges = [];
    fx.read.mockResolvedValue(d);
    await select();
    await year();
    expect(document.querySelectorAll("article")).toHaveLength(2);
    change(card().getByLabelText(/^Nominal/), "121");
    expect(text()).toContain("Écart à examiner");
    expect(fx.write).not.toHaveBeenCalled();
});
const pick = (id: string) => {
    change(card(id).getByLabelText(/^Bail$/), "bail");
    fireEvent.click(card(id).getByLabelText(/Retenir ce lien/));
};
const confirm = () => fireEvent.click(screen.getByText(/^Confirmer les liens/));

it("31 utilise le PDF existant sans téléversement", async () => {
    fx.query = "societe=atlas&piece=a";
    fx.write.mockResolvedValue(true);
    await open();
    pick("a");
    confirm();
    await screen.findByText(/Liens confirmés/);
    expect(fx.write.mock.calls[0][0]).toEqual({ societyId: "atlas", year: new Date().getFullYear(), revision: "rev", rows: [{ doc: "a", source: "s", lease: "bail", lot: "l", target: "c" }] });
    expect(document.querySelector('input[type=file]')).toBeNull();
});

it("32 lot ajouté sans remplacement de titulaire ni de bail proposé", async () => {
    const d = data();
    Object.assign(d.docs[0], { leaseId: "bail" });
    fx.read.mockResolvedValue(d);
    fx.write.mockResolvedValue(true);
    await open();
    change(card().getByLabelText(/^Lot$/), "l");
    fireEvent.click(card().getByLabelText(/Retenir ce lien/));
    confirm();
    await screen.findByText(/Liens confirmés/);
    expect(fx.write.mock.calls[0][0].rows).toEqual([{ doc: "a", source: "s", lease: "bail", lot: "l", target: "c" }]);
});

it("34 mêmes empreintes sous deux noms, contrôle limité à Atlas", async () => {
    fx.verify.mockResolvedValue({ a: "same", b: "same" });
    await open();
    fireEvent.click(screen.getByText("Comparer les empreintes"));
    await screen.findByText(/Contenu identique · PDF-b/);
    expect(fx.verify.mock.calls[0][0]).toMatchObject({ societyId: "atlas", ids: ["a", "b"] });
    expect(fx.write).not.toHaveBeenCalled();
});

it("35 famille et ancienne version distinctes de la copie", async () => {
    const d = data();
    Object.assign(d.docs[0], { historical: true });
    Object.assign(d.docs[1], { version: 2, parent: "PDF-a", rootId: "a" });
    fx.read.mockResolvedValue(d);
    await open();
    expect(text()).toContain("Version historique");
    expect(text()).toContain("Version courante · famille PDF-a");
    expect(text()).not.toContain("Contenu identique");
});

it("37 conserve la correction et indique les deux dates", async () => {
    await open();
    change(card().getByLabelText(/^Nominal/), "132");
    fireEvent.click(screen.getByText("Rapprocher avant reprise"));
    await screen.findByText(/PDF-a · v1/);
    expect((card().getByLabelText(/^Nominal/) as HTMLInputElement).value).toBe("132");
    expect(text()).toContain("GED du 2025-01-02 · dépôt GED du 2025-01-03");
    expect(text()).toContain("corrections locales sur nominal");
});

it("38 bloque le lien corrigé après changement de source", async () => {
    await open();
    pick("a");
    const d = data();
    d.docs[0].sourceStamp = "autre";
    fx.read.mockResolvedValue(d);
    fireEvent.click(screen.getByText("Rapprocher avant reprise"));
    await screen.findByText(/Source modifiée depuis/);
    expect(card().queryByLabelText(/Retenir ce lien/)).toBeNull();
    expect((screen.getByText(/^Confirmer les liens/) as HTMLButtonElement).disabled).toBe(true);
    expect(fx.write).not.toHaveBeenCalled();
});

it("39 accusé perdu, seule la ligne non liée est renvoyée", async () => {
    await open();
    pick("a");
    pick("b");
    const d = data();
    Object.assign(d.docs[0], { leaseId: "bail", lotId: "l" });
    fx.read.mockResolvedValue(d);
    fx.write.mockRejectedValueOnce(Error("coupure")).mockResolvedValue(true);
    confirm();
    await screen.findByText(/Réponse non reçue/);
    expect(fx.write).toHaveBeenCalledTimes(1);
    expect(card().queryByLabelText(/Retenir ce lien/)).toBeNull();
    fireEvent.click(card("b").getByLabelText(/Retenir ce lien/));
    confirm();
    await screen.findByText(/Liens confirmés/);
    expect(fx.write.mock.calls[1][0].rows.map((r: {
        doc: string;
    }) => r.doc)).toEqual(["b"]);
});

it("43 relevé, règlement et dépense liés au PDF", async () => {
    const d = data();
    Object.assign(d.docs[0], { statementId: "st" });
    Object.assign(d, { entries: [{ id: "st", reference: "AP1", paidAmount: 50, totalAmount: 120, lines: [] }] });
    fx.read.mockResolvedValue(d);
    await select();
    expect(card().getByText("Relevé AP1").getAttribute("href")).toBe("/releves-gestion/st");
    expect(card().getByText("Eau a").getAttribute("href")).toBe("#charge-a");
    expect(text()).toMatch(/Règlement 50,00 € .*reste 70,00 €/);
    expect(screen.getByText(/Justificatif · PDF-a/).getAttribute("href")).toBe("#doc-a");
});

it("48 jours et part de chaque dépense affichés", async () => {
    await select();
    await year();
    expect(text()).toContain("À cheval sur plusieurs exercices · 2/3 jours · proposition 80,00 €");
});

it("49 contrôle par unité du parking et du bureau", async () => {
    await select();
    change(screen.getByLabelText(/^P1/), "51");
    change(screen.getByLabelText(/^B1/), "950");
    expect(text()).toContain("Écart en unités · 1");
    expect(text()).toContain("Écart en unités · 0");
    expect(text()).toContain("1000 / 1000 tantièmes");
});

it("54 avoir déjà inclus et solde net affiché", async () => {
    await select();
    expect(screen.getByText(/Avoir déjà inclus · AV1/).getAttribute("href")).toBe("/facturation/av");
    expect(text()).toContain("avoirs 190,00 € · solde 205,00 €");
});

it("57 brouillon avec sources, calculs et ajustement sans écriture", async () => {
    const d = data();
    d.docs = ["T1", "T2", "T3", "T4", "Annuel"].map((slot, i) => ({ ...doc(i ? String(i) : "a"), slot, received: "2025-04-04" }));
    d.charges = [{ ...charge("a"), amount: 100.01 }];
    fx.read.mockResolvedValue(d);
    fx.verify.mockResolvedValue(Object.fromEntries(d.docs.map(p => [p.id, "hash-" + p.id])));
    await select();
    await year();
    screen.getAllByLabelText(/^Nature/).forEach(n => change(n, "Charges courantes"));
    fireEvent.click(screen.getByText("Contrôler le brouillon annuel"));
    await screen.findByText("Brouillon contrôlé localement.");
    const t = document.querySelector("pre")!.textContent!.replace(/\s+/g, " ");
    expect(t).toContain("hash-a");
    expect(t).toContain("100,01 € × 2/3");
    expect(t).toContain("ajustement");
    expect(t).toContain("Aucune écriture");
    expect(fx.write).not.toHaveBeenCalled();
});

it("60 repère une revue puis cible la seule pièce modifiée", async () => {
    const v = await open();
    fireEvent.click(screen.getByText("Repérer cette revue"));
    v.unmount();
    const d = data();
    d.docs[1].stamp = "alt";
    fx.read.mockResolvedValue(d);
    await open();
    fireEvent.click(screen.getByLabelText(/Changements uniquement/));
    expect(document.getElementById("doc-a")).toBeNull();
    expect(card("b").getByText(/Modification/)).toBeTruthy();
});
