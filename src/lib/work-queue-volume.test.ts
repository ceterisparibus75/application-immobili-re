import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { countOpenWorkItems, fetchWorkItems, isWorkItemOpen } from "./work-queue";

vi.mock("@/lib/permissions", () => ({
  hasMinRole: () => false,
  getEffectivePermissions: async () => ({
    permissions: { relances: ["read"], baux: ["read"], patrimoine: ["read"], locataires: ["read"] },
  }),
}));

type Query = { where: { id?: { gt: string } }; take: number };
const id = (n: number) => String(n).padStart(6, "0");

function source(size: number, ticket = false) {
  return async ({ where, take }: Query) => {
    const start = Number(where.id?.gt ?? 0);
    return Array.from({ length: Math.min(take, size - start) }, (_, index) => {
      const n = start + index + 1;
      return {
        id: id(n), priority: n === size ? "URGENTE" : "NORMALE",
        building: { id: "building", name: "Les Lilas" }, lease: { id: "bail" },
        previousRentHT: 100, newRentHT: 120, messages: [], status: ticket ? "OUVERT" : "ENVOYEE", invoiceType: "FACTURE",
        totalTTC: 120, creditNotes: [], payments: n === size ? [] : [{ amount: 120 }],
      };
    });
  };
}

let last: number;
beforeEach(() => {
  last = 51;
  for (const model of [db.invoice, db.rentRevision, db.lease, db.diagnostic, db.ticket, db.candidate]) {
    model.findMany.mockImplementation(source(0) as never);
  }
  db.workItemState.findMany.mockImplementation((async ({ where }: { where: { itemKey: { in: string[] } } }) =>
    where.itemKey.in.filter(key => !key.endsWith(id(last)))
      .map(itemKey => ({ itemKey, userId: "u", status: "DONE" }))) as never);
});

it("conserve le 51e ticket urgent après 50 traités", async () => {
  db.ticket.findMany.mockImplementation(source(51, true) as never);
  expect(await countOpenWorkItems("s", "u")).toBe(1);
  expect((await fetchWorkItems("s", "u"))[0]).toMatchObject({ urgency: "urgent", entityId: id(51) });
});

it("parcourt les six sources au-delà d’un lot soldé ou traité et ouvre les bonnes fiches", async () => {
  last = 501;
  for (const model of [db.invoice, db.rentRevision, db.lease, db.diagnostic, db.ticket, db.candidate]) {
    model.findMany.mockImplementation(source(501, model === db.ticket) as never);
  }
  const open = (await fetchWorkItems("s", "u")).filter(isWorkItemOpen);
  expect(open).toHaveLength(6);
  expect(new Set(open.map(item => item.type))).toEqual(new Set(["ticket_open", "invoice_overdue", "rent_revision", "candidate_active", "lease_expiring", "diagnostic_expiring"]));
  expect(open.find(item => item.type === "rent_revision")?.href).toBe("/baux/bail?tab=loyer");
  expect(open.find(item => item.type === "candidate_active")?.href).toBe("/candidatures/000501");
  expect(open.find(item => item.type === "invoice_overdue")?.amountCents).toBe(12000);
  expect(await countOpenWorkItems("s", "u")).toBe(open.length);
});

it("atteint la dernière tâche sur 10 001 sans doublon", async () => {
  last = 10001;
  db.ticket.findMany.mockImplementation(source(10001, true) as never);
  const items = await fetchWorkItems("s", "u");
  expect(items).toHaveLength(10001);
  expect(new Set(items.map(item => item.itemKey)).size).toBe(10001);
  expect(items[0].entityId).toBe(id(10001));
  expect(await countOpenWorkItems("s", "u")).toBe(1);
});

it("tolère la table absente, mais signale une panne de lecture", async () => {
  db.ticket.findMany.mockImplementation(source(1, true) as never);
  db.workItemState.findMany.mockRejectedValueOnce({ code: "P2021" }).mockRejectedValueOnce(new Error("panne"));
  expect(await countOpenWorkItems("s", "u")).toBe(1);
  await expect(countOpenWorkItems("s", "u")).rejects.toThrow("panne");
});

it("inclut les jours parisiens entiers de J à J+90 malgré le passage à l’heure d’été", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-03-28T19:00:00Z"));
    await fetchWorkItems("s", "u");
    const range = { gte: new Date("2026-03-27T23:00:00Z"), lt: new Date("2026-06-26T22:00:00Z") };
    expect(db.lease.findMany.mock.calls[0][0]?.where?.endDate).toEqual(range);
    expect(db.diagnostic.findMany.mock.calls[0][0]?.where?.expiresAt).toEqual(range);
  } finally {
    vi.useRealTimers();
  }
});
