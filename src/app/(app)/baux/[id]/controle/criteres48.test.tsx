// @vitest-environment jsdom
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { prismaMock as db } from "@/test/mocks/prisma";
import Review from "./page";
vi.mock("./receipt-history", () => ({ ReceiptHistory: () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyContext: async () => ({ societyId: "s" }) }));
const fx = vi.hoisted(() => ({ access: vi.fn(), lease: vi.fn(), docs: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: fx.access }));
vi.mock("@/actions/lease-queries", () => ({ getLeaseById: fx.lease, getLeaseDocuments: fx.docs }));
vi.mock("@/actions/lease-exit", () => ({ getLeaseExitSummary: vi.fn(async () => null) }));
vi.mock("@/lib/env", () => ({ env: process.env }));
const d = new Date("2026-01-01");
const props = { params: Promise.resolve({ id: "l" }), searchParams: Promise.resolve({ date: "2026-01-15" }) };
const lease = { id: "l", tenantId: "t", tenant: { societyId: "s", lastName: "Essai" }, startDate: d, status: "EN_COURS",
    currentRentHT: 900, baseRentHT: 900, paymentFrequency: "MENSUEL", vatApplicable: false, depositAmount: 900,
    tenantHistories: [], amendments: [], rentSteps: [], chargeProvisions: [], leaseLots: [], lot: { number: "01", building: { name: "Atlas" } },
    signatureRequests: [], leaseNumber: "BA-01" };
beforeEach(() => {
    fx.lease.mockResolvedValue(lease);
    fx.access.mockResolvedValue(null);
    fx.docs.mockResolvedValue([]);
    db.rentRevision.findMany.mockResolvedValue(Array.from({ length: 11 }, (_, i) => ({ id: String(i), effectiveDate: d, status: "PROPOSEE", previousRentHT: 900, newRentHT: 950, isValidated: false })) as never);
    db.inspection.findMany.mockResolvedValue(Array.from({ length: 6 }, (_, i) => ({ id: String(i), type: "ENTREE", performedAt: d, rooms: [] })) as never);
    db.depositMovement.findMany.mockResolvedValue([]);
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});
import { getLeaseExitSummary } from "@/actions/lease-exit";
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const show = async () => render(await Review(props));
const allowPeople = () => fx.access.mockImplementation(async (_s, p) => p.module === "facturation" ? null : {});

it("09 liste des pièces manquantes selon le dossier", async () => {
    allowPeople();
    db.tenant.findFirst.mockResolvedValue({ insuranceExpiresAt: null, guarantees: [], secondaryContacts: [] } as never);
    fx.docs.mockResolvedValue([{ category: "bail", fileName: "Bail.pdf" }]);
    await show();
    expect(text()).toContain("Attestation · échéance absente ou dépassée dans la fiche locataire");
    expect(text()).toContain("Caution · vérifier si le contrat en prévoit une");
    expect(text()).not.toContain("Contrat · joindre");
    expect(text()).not.toContain("aucun constat d’entrée");
});

it("10 contact de facture distinct du titulaire et du signataire", async () => {
    allowPeople();
    db.tenant.findFirst.mockResolvedValue({ billingEmail: "facture@example.invalid", secondaryContacts: [{ role: "Facturation", name: "Exemple" }], guarantees: [] } as never);
    await show();
    expect(text()).toContain("Titulaire actuel · Essai");
    expect(text()).toContain("Facturation actuelle · facture@example.invalid");
    expect(text()).toContain("Facturation · Exemple");
    expect(text()).not.toContain("Titulaire actuel · Exemple");
    expect(text()).not.toContain("Signature · Exemple");
});

it("12 assurance expirée et caution en attente séparées", async () => {
    allowPeople();
    db.tenant.findFirst.mockResolvedValue({ insuranceExpiresAt: new Date("2000-01-01"), guarantees: [{ type: "CAUTION", status: "EN_ATTENTE" }], secondaryContacts: [] } as never);
    await show();
    expect(screen.getByText(/Assurance expirée/)).toBeTruthy();
    expect(screen.getByText(/CAUTION · EN_ATTENTE/)).toBeTruthy();
    expect(db.lease.update).not.toHaveBeenCalled();
});
const withStep = () => fx.lease.mockResolvedValue({ ...lease, rentFreeMonths: 1, rentSteps: [{ position: 1, startDate: new Date("2026-02-01"), rentHT: 950, label: "Art. 4" }], amendments: [{ amendmentNumber: 2, effectiveDate: new Date("2026-03-01"), newRentHT: 980 }] });

it("13 franchise, palier et avenant datés dans cet ordre", async () => {
    withStep();
    await show();
    expect(text()).toMatch(/2026-01-01 · Franchise · 1 mois.*2026-02-01 · Palier 1.*Art. 4.*2026-03-01 · Avenant 2/);
});

it("15 deux événements simultanés et avertissement de cumul", async () => {
    withStep();
    db.rentRevision.findMany.mockResolvedValue([{ id: "r", effectiveDate: new Date("2026-02-01"), previousRentHT: 900, newRentHT: 950, isValidated: true }] as never);
    await show();
    expect(text()).toMatch(/Palier 1.*Même date, vérifier le cumul.*Révision validée.*Même date, vérifier le cumul/);
});

it("18 hypothèse temporaire et échéances inchangées", async () => {
    await show();
    const sums = () => Array.from(document.querySelectorAll("summary"), e => e.textContent).filter(t => t?.includes("loyer "));
    const before = sums();
    expect(before.length).toBe(12);
    fireEvent.change(screen.getByLabelText(/Hypothèse temporaire/), { target: { value: "15" } });
    expect(sums()).toEqual(before);
    expect(text()).toContain("indices futurs inconnus");
    expect(db.invoice.create).not.toHaveBeenCalled();
});

it("19 absence de liste certifiée malgré réexpédition", async () => {
    fx.access.mockResolvedValue({});
    db.invoice.findFirst.mockResolvedValue({ id: "q", issueDate: d } as never);
    db.emailDeliveryProof.findMany.mockResolvedValue([{ createdAt: new Date("2026-02-02"), recipientEmail: "nouveau@example.invalid", status: "SENT" }] as never);
    const { ReceiptHistory } = await vi.importActual<typeof import("./receipt-history")>("./receipt-history");
    render(await ReceiptHistory({ societyId: "s", leaseId: "l", tenantId: "t" }));
    expect(text()).toContain("liste initiale non certifiée");
    expect(text()).toContain("aucune preuve datée ce jour");
});

it("25 sortie au 25 et deux titulaires sans émission", async () => {
    fx.lease.mockResolvedValue({ ...lease, tenantId: "b", tenantHistories: [{ id: "1", tenantId: "a", societyId: "s", tenant: { lastName: "Jean" }, startDate: d, endDate: new Date("2026-11-16") }, { id: "2", tenantId: "b", societyId: "s", tenant: { lastName: "Lou" }, startDate: new Date("2026-11-16"), endDate: null }], leaseLots: ["B1", "P1"].map(number => ({ lot: { number, building: { name: "Atlas" } } })) });
    render(await Review({ ...props, searchParams: Promise.resolve({ sortie: "2026-11-25" }) }));
    expect(text()).toMatch(/Jean.*450,00.*Lou.*300,00/);
    expect(text()).toContain("Atlas · P1");
    expect(db.invoice.create).not.toHaveBeenCalled();
    expect(db.invoice.update).not.toHaveBeenCalled();
});

it("26 versé séparé de la proposition, preuve et contestation", async () => {
    vi.mocked(getLeaseExitSummary).mockResolvedValueOnce({ statement: { totalRetentions: 0, refundsPaid: 200, remainingToRefund: 700, remainingDueByTenant: 0 }, draftInvoices: [] } as never);
    await show();
    fireEvent.change(screen.getByLabelText(/Proposée/), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Dont contestée/), { target: { value: "40" } });
    expect(text()).toContain("aucun montant déduit");
    fireEvent.click(screen.getByLabelText(/Justificatif vérifié/));
    expect(text()).toContain("déjà versé 200,00");
    expect(text()).toContain("640,00 € · en attente 40,00");
    expect(db.depositMovement.create).not.toHaveBeenCalled();
});

it("27 absence de photo et état dégradé distingués", async () => {
    db.inspection.findMany.mockResolvedValue(["ENTREE", "SORTIE"].map((type, i) => ({ id: String(i), type, performedAt: d, rooms: [{ name: "Cuisine", condition: i ? "DEGRADE" : "BON", notes: null, _count: { photos: i } }] })) as never);
    await show();
    expect(text()).toMatch(/Différence à vérifier.*BON · 0 photo.*DEGRADE · 1 photo/);
});

it("28 après sortie, pièce, avoir et quittance restent à traiter", async () => {
    fx.access.mockResolvedValue({});
    fx.lease.mockResolvedValue({ ...lease, status: "RESILIE", amendments: [{ amendmentNumber: 3, effectiveDate: d, description: "Fictif", document: null }] });
    db.invoice.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ invoiceType: "AVOIR", invoiceNumber: "AV1", status: "BROUILLON" }, { invoiceType: "QUITTANCE", invoiceNumber: "Q1", sentAt: null }] as never);
    await show();
    for (const x of ["Pièce de l’avenant 3 absente", "Avoir en brouillon · AV1", "Envoi de quittance à vérifier · Q1"])
        expect(text()).toContain(x);
});

it("30 synthèse datée, pièce présente, pièce manquante, aucun téléchargement", async () => {
    allowPeople();
    fx.docs.mockResolvedValue([{ category: "annexe", fileName: "Fictif.pdf" }]);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => { });
    try {
        await show();
        fireEvent.click(screen.getByText(/Prévisualiser le dossier/));
        expect(text()).toContain("Pièce accessible · Fictif.pdf");
        expect(text()).toContain("Bail à joindre");
        expect(text()).toMatch(/Synthèse du \d{4}-\d{2}-\d{2}/);
        expect(click).not.toHaveBeenCalled();
    }
    finally {
        click.mockRestore();
    }
});
