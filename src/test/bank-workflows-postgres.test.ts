/// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import {
  correctBankBalance, importBankStatement, recalculateBankBalance, setBankAccountActive,
} from "@/actions/bank";

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

const firms = [
  { id: "Jade", opening: 100, category: "loyers" },
  { id: "Opale", opening: 850, category: "virement_interne" },
];
let pg: PgliteDatabase;
beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  await db.user.create({ data: { id: "agent", email: "agent@example.test", passwordHash: "fixture" } });
  for (const { id, category } of firms) {
    await db.society.create({ data: {
      id, name: "SCI " + id, addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001",
      legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db.userSociety.create({ data: {
      societyId: id, userId: "agent", role: "ADMIN_SOCIETE", modulePermissions: { banque: ["read", "write"] },
    } });
    await db.transactionAutoTag.create({ data: {
      societyId: id, normalizedLabel: "vir residence", category, exampleLabel: "VIR RÉSIDENCE",
    } });
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });

type Source = "manuel" | "Qonto" | "Powens";
async function account(firm: typeof firms[number], source: Source = "manuel") {
  const { id } = await pg.prisma.bankAccount.create({ data: {
    societyId: firm.id, bankName: "Banque fictive", accountName: "Compte courant",
    ibanEncrypted: "fixture", initialBalance: firm.opening, currentBalance: firm.opening + 50,
  } });
  // Le solde synchronisé inclut 50 € d'historique absent du relevé local.
  if (source !== "manuel") {
    await pg.prisma.bankAccount.update({ where: { id }, data: source === "Qonto"
      ? { qontoAccountId: "q-" + id } : { powensAccountId: "p-" + id } });
  }
  return id;
}
const read = (id: string) => pg.prisma.bankAccount.findUniqueOrThrow({ where: { id } });
const transfer = { transactionDate: "2028-02-29", amount: 125.25, label: "VIR RÉSIDENCE 2028", reference: "VIR-01", line: 2 };
const fee = { transactionDate: "2028-03-01", amount: -25.5, label: "Frais", reference: "FRAIS-02", line: 3 };

describe.each(["manuel", "Qonto", "Powens"] as const)("Relevé de compte %s", source => {
  it.each([
    { title: "crédit", rows: [transfer], delta: 125.25 },
    { title: "débit", rows: [fee], delta: -25.5 },
    { title: "opérations mixtes", rows: [transfer, fee], delta: 99.75 },
  ])("importe les mêmes références dans chaque société puis rejoue le fichier — $title", async ({ rows, delta }) => {
    const accounts = await Promise.all(firms.map(firm => account(firm, source)));
    for (const [index, firm] of firms.entries()) {
      const id = accounts[index];
      const submit = () => importBankStatement(firm.id, id, rows);
      expect(await submit()).toMatchObject({ success: true, data: { imported: rows.length, duplicates: 0 } });
      const expected = firm.opening + (source === "manuel" ? 0 : 50) + delta;
      expect((await read(id)).currentBalance).toBe(expected);
      expect(await submit()).toMatchObject({ success: true, data: { imported: 0, duplicates: rows.length } });
      expect((await read(id)).currentBalance).toBe(expected);
      const saved = await pg.prisma.bankTransaction.findMany({ where: { bankAccountId: id }, orderBy: { transactionDate: "asc" } });
      expect(saved).toMatchObject(rows.map(row => ({
        amount: row.amount, reference: row.reference, category: row === transfer ? firm.category : null,
      })));
      if (index === 0) expect((await read(accounts[1])).currentBalance).toBe(firms[1].opening + 50);
    }
    expect((await read(accounts[0])).currentBalance).toBe(firms[0].opening + (source === "manuel" ? 0 : 50) + delta);
  });
});

describe.each(firms)("Compte manuel de $id", firm => {
  it("rapproche les cinq lignes du fichier et le solde", async () => {
    const id = await account(firm);
    const result = await importBankStatement(firm.id, id, [
      transfer, { ...transfer, line: 3 }, { ...fee, amount: 0, line: 4 },
      { transactionDate: "", amount: null, label: "", line: 5 }, { ...fee, line: 6 },
    ]);
    expect(result.data).toMatchObject({
      totalRows: 5, imported: 2, skipped: 1, ignored: 1, duplicates: 1,
      rejected: [{ line: 4 }], ignoredRows: [{ line: 5 }],
    });
    expect((await read(id)).currentBalance).toBe(firm.opening + 99.75);
  });

  it.each([-10.25, 0, 1000.75])("conserve le solde corrigé de %s après recalcul", async target => {
    const id = await account(firm);
    expect((await importBankStatement(firm.id, id, [transfer, fee])).data?.imported).toBe(2);
    expect(await correctBankBalance(firm.id, id, target)).toMatchObject({ success: true });
    expect((await read(id)).initialBalance).toBe(target - 99.75);
    expect(await recalculateBankBalance(firm.id, id)).toMatchObject({ success: true, data: { newBalance: target } });
    expect((await read(id)).currentBalance).toBe(target);
  });

  it("désactive puis réactive le compte en conservant les opérations et le compte homonyme", async () => {
    const id = await account(firm);
    const otherId = await account(firms.find(item => item.id !== firm.id)!);
    expect((await importBankStatement(firm.id, id, [fee])).data?.imported).toBe(1);
    for (const active of [false, true]) {
      expect(await setBankAccountActive(firm.id, id, active)).toMatchObject({ success: true });
      expect(await read(id)).toMatchObject({ isActive: active, currentBalance: firm.opening - 25.5 });
      expect((await read(otherId)).isActive).toBe(true);
      expect(await pg.prisma.bankTransaction.count({ where: { bankAccountId: id } })).toBe(1);
    }
  });
});
