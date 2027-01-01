// @vitest-environment node
import { it, expect, vi, beforeEach } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { readDesk, attachDesk } from "./lease-desk";
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/baux-society", () => ({ isActiveBauxSociety: async (s: string) => s === "atlas" }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: async () => ({ userId: "gestion" }) }));
vi.mock("@/lib/signature-transitions", () => ({ hasUnconfirmedSignatureSend: async () => false }));
vi.mock("@/actions/charge-shared", () => ({ calledProvisionInvoicesWhere: () => ({}), fetchCalledProvisionsByHolder: async () => new Map() }));
const scope = { societyId: "atlas", year: 2025 };
const lot = { id: "p", buildingId: "b", number: "P1", lotType: "PARKING" };
const date = new Date("2025-01-01");
const lease = { id: "bail", tenantId: "titulaire", updatedAt: date, leaseNumber: "BA-01", lot, leaseLots: [], startDate: date, endDate: new Date("2026-01-01"), tenantHistories: [], chargeProvisions: [] };
const doc = { id: "a", createdAt: date, versionNumber: 1, versionOf: null, versions: [], fileName: "Appel T1 2025.pdf", fileUrl: "", storagePath: "documents/atlas/a.pdf", leaseId: "bail", tenantId: "titulaire", lotId: null };
beforeEach(() => {
    db.building.findMany.mockResolvedValue([{ id: "b", name: "Bêta", lots: [lot] }] as never);
    db.lease.findMany.mockResolvedValue([lease] as never);
    db.document.findMany.mockResolvedValue([doc] as never);
    db.thirdPartyStatement.findMany.mockResolvedValue([]);
    db.charge.findMany.mockResolvedValue([]);
    db.tenant.findMany.mockResolvedValue([]);
    db.invoice.findMany.mockResolvedValue([]);
    db.document.findFirst.mockResolvedValue(doc as never);
    db.lease.findFirst.mockResolvedValue(lease as never);
    db.lot.count.mockResolvedValue(1);
    db.document.updateMany.mockResolvedValue({ count: 1 });
    db.$transaction.mockImplementation(async (fn: unknown) => (fn as (tx: unknown) => Promise<unknown>)(db));
});
async function preview() {
    const d = await readDesk(scope);
    if (!d)
        throw Error("Lecture impossible");
    return { ...scope, revision: d.revision, rows: [{ doc: "a", lease: "bail", lot: "p", source: d.docs[0].stamp, target: d.targets[0].stamp }] };
}

it("32 contrôles des liens existants dans la demande de mise à jour", async () => {
    expect(await attachDesk(await preview())).toBe(true);
    expect(db.document.updateMany).toHaveBeenCalledWith({ where: { id: "a", societyId: "atlas", deletedAt: null, leaseId: "bail", lotId: null, tenantId: "titulaire" }, data: { leaseId: "bail", lotId: "p" } });
    expect(db.auditLog.create).toHaveBeenCalledOnce();
    expect(db.document.create).not.toHaveBeenCalled();
});

it("38 la pièce change dans la transaction, aucun lien écrit", async () => {
    const input = await preview();
    db.document.findFirst.mockResolvedValue({ ...doc, fileName: "nouveau.pdf" } as never);
    expect(await attachDesk(input)).toBe(false);
    expect(db.document.findFirst).toHaveBeenCalled();
    expect(db.document.updateMany).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
});

it("45 date de dépôt disponible et réception maintenue vide en lecture", async () => {
    const d = await readDesk(scope);
    expect(d?.docs[0]).toMatchObject({ created: "2025-01-01", received: "", buildingId: "b", direct: false });
});
