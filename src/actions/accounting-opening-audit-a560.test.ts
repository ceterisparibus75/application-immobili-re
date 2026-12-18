// @vitest-environment node
// Audit A560 à A562 (16/12/2026) : scénarios de l'audit rejoués sur
// generateOpeningEntries et getAnnualStatements, Prisma simulé en mémoire.
// Chaque scénario gardait un bilan équilibré : le défaut ne doit plus se
// produire, et le contrôle de reprise compte par compte doit le signaler.
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { generateOpeningEntries } from "@/actions/accounting-fiscal-years";
import { getAnnualStatements } from "@/actions/annual-statements";
import { bulkImportAccounts, bulkImportJournalEntries } from "@/actions/accounting-import";
import { buildFiscalYearCloseChecklist, ensureAccountingAccount } from "@/actions/accounting-shared";
import { upsertAccountingAccount } from "@/actions/bank-reconciliation-shared";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

const SOCIETY = "clh3x2z4k0000qh8g7z1y2v3t";
const fy = (year: number) => ({
  id: String(year),
  year,
  isClosed: year === 2025,
  startDate: new Date(`${year}-01-01`),
  endDate: new Date(`${year}-12-31`),
});

type Account = { id: string; code: string; label: string; type: string; accountType?: string | null; collectiveAccountCode?: string | null };
type Line = { accountId: string; debit: number; credit: number };
type Entry = { id: string; journalType: string; status?: string; fiscalYearId?: string; piece?: string; reference?: string; entryDate: Date; label: string; lines: { create: Line[] } };

let accounts: Account[];
let entries: Entry[];
let source: Line[];
const line = (code: string, amount: number): Line => ({ accountId: code, debit: Math.max(0, amount), credit: Math.max(0, -amount) });

function matches(entry: Entry, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "societyId") return true;
    if (key === "reference" && value && typeof value === "object" && "startsWith" in value) {
      return String(entry.reference ?? "").startsWith(String(value.startsWith));
    }
    if (value && typeof value === "object" && "not" in value) {
      return (entry as Record<string, unknown>)[key] !== (value as { not: unknown }).not;
    }
    if (key === "OR") return (value as Record<string, unknown>[]).some((branch) => matches(entry, branch));
    if (value === null) return (entry as Record<string, unknown>)[key] == null;
    if (key === "entryDate" && value && typeof value === "object" && "gte" in value) {
      const range = value as { gte: Date; lt: Date };
      return entry.entryDate >= range.gte && entry.entryDate < range.lt;
    }
    return String((entry as Record<string, unknown>)[key]) === String(value);
  });
}

beforeEach(() => {
  mockAuthSession("ADMIN_SOCIETE", SOCIETY);
  accounts = [];
  entries = [];
  source = [];
  db.$transaction.mockImplementation((async (fn: (tx: typeof db) => unknown) => fn(db)) as never);
  // Verrous : exercice relu selon son identifiant (2025 clos, 2026 ouvert).
  db.$queryRaw.mockImplementation((async (strings: readonly string[], ...values: unknown[]) =>
    strings.join("?").includes('"FiscalYear"') ? [{ id: String(values[0]), isClosed: String(values[0]) === "2025" }] : []) as never);
  db.fiscalYear.findFirst.mockImplementation((async ({ where }: { where: { id?: string } }) => fy(Number(where.id || 2026))) as never);
  db.fiscalYear.findUnique.mockImplementation((async ({ where }: { where: { societyId_year?: { year: number } } }) =>
    fy(where.societyId_year?.year ?? 2026)) as never);
  db.fiscalYear.count.mockResolvedValue(1);
  db.accountingAccount.findUnique.mockResolvedValue(null);
  db.accountingAccount.findMany.mockImplementation((async () => accounts) as never);
  db.accountingAccount.create.mockImplementation((async ({ data }: { data: Account }) => {
    const created = { ...data, id: data.code };
    accounts.push(created);
    return created;
  }) as never);
  db.accountingAccount.upsert.mockImplementation((async ({ create }: { create: Account }) => {
    const existing = accounts.find((a) => a.code === create.code);
    if (existing) return existing;
    const created = { ...create, id: create.code };
    accounts.push(created);
    return created;
  }) as never);
  db.journalEntry.findFirst.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    entries.find((entry) => matches(entry, where)) ?? null) as never);
  db.journalEntry.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    entries.filter((entry) => matches(entry, where))) as never);
  db.journalEntry.count.mockResolvedValue(undefined as never);
  db.journalEntry.create.mockImplementation((async ({ data }: { data: Omit<Entry, "id"> }) => {
    const row = { ...data, id: `e${entries.length}` };
    entries.push(row);
    return row;
  }) as never);
  db.journalEntryLine.findMany.mockImplementation((async ({ where }: { where: { journalEntry: { entryDate?: { gte: Date }; journalType?: string } } }) => {
    // Lignes des écritures AN existantes (contrôle « Accepter si annulées ») : filtre sur l'écriture.
    if (where.journalEntry.journalType === "AN" && !where.journalEntry.entryDate) {
      return entries
        .filter((e) => matches(e, where.journalEntry))
        .flatMap((e) => e.lines.create.map((l) => ({ ...l, account: accounts.find((a) => a.id === l.accountId) })));
    }
    const rows =
      where.journalEntry.entryDate && where.journalEntry.entryDate.gte < fy(2025).endDate
        ? source.map((l) => ({ ...l, journalEntry: { journalType: "OD" } }))
        : entries.flatMap((e) => e.lines.create.map((l) => ({ ...l, journalEntry: { journalType: e.journalType } })));
    return rows.map((r) => ({ ...r, account: accounts.find((a) => a.id === r.accountId) }));
  }) as never);
  mockGroupByEntries();
});

/** Lignes des écritures simulées agrégées par compte, comme `journalEntryLine.groupBy` (filtre sur l'écriture). */
function mockGroupByEntries() {
  (db.journalEntryLine.groupBy as unknown as Mock).mockImplementation((async ({ where }: { where: { journalEntry: Record<string, unknown> } }) => {
    const sums = new Map<string, { debit: number; credit: number }>();
    for (const entry of entries.filter((e) => matches(e, where.journalEntry))) {
      for (const l of entry.lines.create) {
        const current = sums.get(l.accountId) ?? { debit: 0, credit: 0 };
        sums.set(l.accountId, { debit: current.debit + l.debit, credit: current.credit + l.credit });
      }
    }
    return [...sums].map(([accountId, sum]) => ({ accountId, _sum: sum }));
  }) as never);
}

/** Soldes de la source agrégés par compte, comme `journalEntryLine.groupBy`. */
function mockGroupBySource() {
  (db.journalEntryLine.groupBy as unknown as Mock).mockImplementation((async () => {
    const sums = new Map<string, { debit: number; credit: number }>();
    for (const l of source) {
      const current = sums.get(l.accountId) ?? { debit: 0, credit: 0 };
      sums.set(l.accountId, { debit: current.debit + l.debit, credit: current.credit + l.credit });
    }
    return [...sums].map(([accountId, sum]) => ({ accountId, _sum: sum }));
  }) as never);
}

async function plan(codes: Record<string, string>) {
  const result = await bulkImportAccounts(
    SOCIETY,
    Object.entries(codes).map(([code, type]) => ({ code, label: `Compte ${code}`, type }))
  );
  expect(result.success).toBe(true);
  return result;
}

async function report(year: string) {
  const r = await getAnnualStatements(SOCIETY, year);
  expect(r.success).toBe(true);
  const b = r.data!.balanceSheet;
  return { actif: b.totalAssets, passif: b.totalLiabilities, résultat: b.result, équilibre: b.balanced, reprise: b.openingCheck };
}

describe("A560 — comptes auxiliaires non soldés sans règle de report", () => {
  it("génération refusée avec la liste des comptes, aucune écriture créée", async () => {
    await plan({ "512000": "5", "101000": "1", LOC001: "4", FOU001: "4" });
    source = [line("512000", 500), line("101000", -500), line("LOC001", 850), line("FOU001", -850)];
    expect((await report("2025")).actif).toBe(1350);

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("LOC001");
    expect(op.error).toContain("FOU001");
    expect(op.error).toContain("850,00 € débiteur");
    expect(entries).toHaveLength(0);
  });

  it("une fois rattachés à leur collectif, les deux soldes sont repris et la reprise est conforme", async () => {
    await plan({ "512000": "5", "101000": "1", LOC001: "4", FOU001: "4" });
    for (const [code, collective] of [["LOC001", "411000"], ["FOU001", "401000"]]) {
      Object.assign(accounts.find((a) => a.code === code)!, { collectiveAccountCode: collective, type: "4" });
    }
    source = [line("512000", 500), line("101000", -500), line("LOC001", 850), line("FOU001", -850)];

    const op = await generateOpeningEntries(SOCIETY, "2025");
    expect(op.success).toBe(true);

    const après = await report("2026");
    expect([après.actif, après.passif, après.équilibre]).toEqual([1350, 1350, true]);
    expect(après.reprise).toEqual({ status: "CONFORME", previousYear: 2025, discrepancies: [] });
  });

  it("contrôle de reprise : des à-nouveaux anciens qui omettent les auxiliaires sont signalés malgré l'équilibre", async () => {
    await plan({ "512000": "5", "101000": "1", LOC001: "4", FOU001: "4" });
    source = [line("512000", 500), line("101000", -500), line("LOC001", 850), line("FOU001", -850)];
    // À-nouveaux générés avant le correctif : banque et capital seulement.
    entries.push({
      id: "ancien",
      journalType: "AN",
      fiscalYearId: "2026",
      entryDate: new Date("2026-01-01"),
      label: "À-nouveaux 2026",
      lines: { create: [line("512000", 500), line("101000", -500)] },
    });

    const après = await report("2026");

    expect(après.équilibre).toBe(true);
    expect(après.reprise.status).toBe("ECARTS");
    expect(après.reprise.discrepancies).toEqual([
      { code: "FOU001", label: "Compte FOU001", expected: -850, actual: 0 },
      { code: "LOC001", label: "Compte LOC001", expected: 850, actual: 0 },
    ]);
  });
});

describe("Relecture A560 — auxiliaires sans collectif de classe stockée « 6 » (scénario G)", () => {
  it("génération refusée : la classe stockée d'un auxiliaire sans collectif n'est jamais lue", async () => {
    accounts.push(
      { id: "512000", code: "512000", label: "Banque", type: "5" },
      { id: "101000", code: "101000", label: "Capital", type: "1" },
      { id: "LOC001", code: "LOC001", label: "Locataire", type: "6" },
      { id: "FOU001", code: "FOU001", label: "Fournisseur", type: "6" }
    );
    source = [line("512000", 500), line("101000", -500), line("LOC001", 850), line("FOU001", -850)];

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("LOC001 Locataire (850,00 € débiteur)");
    expect(op.error).toContain("FOU001 Fournisseur (850,00 € créditeur)");
    expect(entries).toHaveLength(0);
  });

  it("liste de clôture : avertissement (non bloquant) listant les comptes que la génération refusera", async () => {
    accounts.push(
      { id: "512000", code: "512000", label: "Banque", type: "5" },
      { id: "101000", code: "101000", label: "Capital", type: "1" },
      { id: "LOC001", code: "LOC001", label: "Locataire", type: "6" }
    );
    source = [line("512000", 500), line("101000", -1350), line("LOC001", 850)];
    db.journalEntry.count.mockResolvedValue(0);
    db.journalEntry.findMany.mockResolvedValue([]);
    db.accountReview.findMany.mockResolvedValue([]);
    db.accountReview.count.mockResolvedValue(0);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.fixedAssetDepreciationLine.count.mockResolvedValue(0);
    db.journalEntryLine.findMany.mockImplementation((async () => source.map((l) => ({ ...l, journalEntryId: "e" }))) as never);
    mockGroupBySource();

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY, "2025");
    const check = checklist?.checks.find((c) => c.key === "openingRule");

    expect(check?.status).toBe("WARNING");
    expect(check?.detail).toContain("LOC001 Locataire (850,00 € débiteur)");
    expect(checklist?.checks.find((c) => c.key === "specialAccounts")?.status).toBe("PASS");
  });

  it("liste de clôture : comptes de classe 8 ou 9 non soldés → clôture BLOQUÉE (décision du 17/12/2026)", async () => {
    accounts.push(
      { id: "512000", code: "512000", label: "Banque", type: "5" },
      { id: "101000", code: "101000", label: "Capital", type: "1" },
      { id: "801000", code: "801000", label: "Engagements donnés", type: "8" }
    );
    source = [line("512000", 500), line("101000", -1500), line("801000", 1000)];
    db.journalEntry.count.mockResolvedValue(0);
    db.journalEntry.findMany.mockResolvedValue([]);
    db.accountReview.findMany.mockResolvedValue([]);
    db.accountReview.count.mockResolvedValue(0);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.fixedAssetDepreciationLine.count.mockResolvedValue(0);
    db.journalEntryLine.findMany.mockImplementation((async () => source.map((l) => ({ ...l, journalEntryId: "e" }))) as never);
    mockGroupBySource();

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY, "2025");
    const special = checklist?.checks.find((c) => c.key === "specialAccounts");

    expect(special?.status).toBe("BLOCKING");
    // Séparateur de milliers : espace fine insécable (Intl fr-FR).
    expect(special?.detail).toMatch(/801000 Engagements donnés \(1\s000,00 € débiteur\)/);
    expect(special?.detail).toContain("soldez-les avant la clôture");
    expect(checklist?.checks.find((c) => c.key === "openingRule")?.status).toBe("PASS");
    expect(checklist?.canClose).toBe(false);
  });

  it("exercice source relu sous verrou : rouvert entre-temps → refus, aucune écriture", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 500), line("101000", -500)];
    db.$queryRaw.mockImplementation((async (strings: readonly string[], ...values: unknown[]) =>
      strings.join("?").includes('"FiscalYear"') ? [{ id: String(values[0]), isClosed: false }] : []) as never);

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op).toEqual({ success: false, error: "Les à-nouveaux ne peuvent être générés qu'après clôture de l'exercice source" });
    expect(entries).toHaveLength(0);
  });
});

describe("A561 — classe du fichier contraire au numéro", () => {
  it("la classe découle du numéro, l'import le signale, le produit n'est reporté qu'une fois", async () => {
    const imported = await plan({ "512000": "5", "706100": "4" });
    expect(accounts.find((a) => a.code === "706100")?.type).toBe("7");
    expect(imported.data?.warnings).toEqual([
      "706100 : classe « 4 » du fichier remplacée par 7 (premier chiffre du numéro de compte)",
    ]);
    source = [line("512000", 3000), line("706100", -3000)];

    expect((await report("2025")).résultat).toBe(3000);
    const op = await generateOpeningEntries(SOCIETY, "2025");
    expect(op.success).toBe(true);
    expect(entries[0].lines.create.map((l) => l.accountId).sort()).toEqual(["120000", "512000"]);

    const après = await report("2026");
    expect(après.résultat).toBe(0);
    expect(après.reprise.status).toBe("CONFORME");
  });

  it("classe stockée incohérente déjà en base (avant le correctif) : même critère au bilan et aux à-nouveaux", async () => {
    accounts.push(
      { id: "512000", code: "512000", label: "Banque", type: "5" },
      { id: "706100", code: "706100", label: "Loyers", type: "4" }
    );
    source = [line("512000", 3000), line("706100", -3000)];

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(true);
    expect((await report("2026")).résultat).toBe(0);
  });
});

describe("Décision du 17/12/2026 — aucun chemin de création ne stocke une classe contraire au numéro", () => {
  it("ensureAccountingAccount et upsertAccountingAccount imposent le premier chiffre du numéro", async () => {
    await ensureAccountingAccount(SOCIETY, "706100", "Loyers", "4");
    await upsertAccountingAccount(db as never, SOCIETY, { code: "611000", label: "Sous-traitance", type: "61" });
    expect(accounts.map((a) => [a.code, a.type])).toEqual([
      ["706100", "7"],
      ["611000", "6"],
    ]);
  });
});

describe("A562 — à-nouveaux déjà importés sans référence interne", () => {
  it("génération refusée, la pièce importée est citée, les soldes ne sont pas doublés", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
    const imported = await bulkImportJournalEntries(SOCIETY, [
      {
        journalType: "AN",
        entryDate: "2026-01-01",
        piece: "AN-2026",
        label: "À-nouveaux 2026",
        lines: source.map((l) => ({ accountCode: l.accountId, debit: l.debit, credit: l.credit })),
      },
    ]);
    expect(imported.data?.imported).toBe(1);

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("contient déjà 1 écriture(s), saisie(s) ou importée(s) : 01/01/2026 « AN-2026 — À-nouveaux 2026 »");
    expect(op.error).toContain("supprimez le brouillon (bouton « Supprimer »)");
    expect(op.error).toContain("Pour garder la reprise existante, ne faites rien");
    expect((op as { existingOpeningEntries?: Array<{ href: string }> }).existingOpeningEntries?.[0].href).toMatch(
      /^\/comptabilite\/ecritures\/e0\/modifier$/
    );
    expect(entries).toHaveLength(1);
    const après = await report("2026");
    expect([après.actif, après.reprise.status]).toEqual([7500, "CONFORME"]);
  });

  it("écriture AN sans exercice rattaché, datée dans l'exercice cible : détectée aussi", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
    entries.push({
      id: "orpheline",
      journalType: "AN",
      piece: "REPRISE",
      entryDate: new Date("2026-01-01"),
      label: "Reprise",
      lines: { create: [line("512000", 7500), line("101000", -7500)] },
    });

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("01/01/2026 « REPRISE — Reprise »");
    expect(entries).toHaveLength(1);
  });

  it("plusieurs écritures AN (saisie et import) : nombre, dates, libellés et liens listés", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
    for (const [id, piece, label, date] of [["imp", "AN01", "Reprise banque", "2026-01-01"], ["man", null, "Reprise capital", "2026-01-02"]] as const) {
      entries.push({
        id, journalType: "AN", status: "BROUILLON", fiscalYearId: "2026", ...(piece ? { piece } : {}), entryDate: new Date(date), label,
        lines: { create: [line("512000", 1), line("101000", -1)] },
      });
    }

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("contient déjà 2 écriture(s)");
    expect(op.error).toContain("01/01/2026 « AN01 — Reprise banque » ; 02/01/2026 « Reprise capital »");
    expect(op.error).toContain("supprimez les 2 brouillons (bouton « Supprimer »)");
    expect(op.error).not.toContain("brouillon(s)");
    expect((op as { existingOpeningEntries?: Array<{ id: string; href: string }> }).existingOpeningEntries).toEqual([
      expect.objectContaining({ id: "imp", href: "/comptabilite/ecritures/imp/modifier" }),
      expect.objectContaining({ id: "man", href: "/comptabilite/ecritures/man/modifier" }),
    ]);
    expect(entries).toHaveLength(2);
  });

  it("écriture AN validée : lien vers le grand livre et mention « non supprimable » (la page de modification ne charge que les brouillons)", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
    entries.push(
      { id: "val", journalType: "AN", fiscalYearId: "2026", piece: "AN-OLD", entryDate: new Date("2026-01-01"), label: "Reprise validée",
        status: "VALIDEE", lines: { create: [line("512000", 1), line("101000", -1)] } } as Entry,
      { id: "brou", journalType: "AN", fiscalYearId: "2026", entryDate: new Date("2026-01-01"), label: "Reprise brouillon",
        status: "BROUILLON", lines: { create: [line("512000", 1), line("101000", -1)] } } as Entry
    );

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.existingOpeningEntries).toEqual([
      expect.objectContaining({ id: "brou", draft: true, href: "/comptabilite/ecritures/brou/modifier", note: null }),
      expect.objectContaining({
        id: "val",
        draft: false,
        href: "/comptabilite/grand-livre",
        note: "validée : non supprimable",
      }),
    ]);
    expect(op.error).toContain(
      "« AN-OLD — Reprise validée » (validée : non supprimable)"
    );
    expect(op.error).toContain("supprimez le brouillon (bouton « Supprimer »)");
  });

  it("génération concurrente : la seconde retrouve l'écriture de la première (référence interne vue avant le refus)", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
    let chain: Promise<unknown> = Promise.resolve();
    db.$transaction.mockImplementation(((fn: (tx: typeof db) => Promise<unknown>) => {
      const run = chain.then(() => fn(db));
      chain = run.catch(() => undefined);
      return run;
    }) as never);

    const [a, b] = await Promise.all([generateOpeningEntries(SOCIETY, "2025"), generateOpeningEntries(SOCIETY, "2025")]);

    expect(entries).toHaveLength(1);
    expect([a.data?.alreadyExists, b.data?.alreadyExists].sort()).toEqual([false, true]);
    expect(b.error).toBeUndefined();
  });

  it("contrôle de reprise : des à-nouveaux doublés sont signalés malgré l'équilibre", async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
    for (const id of ["a", "b"]) {
      entries.push({
        id,
        journalType: "AN",
        fiscalYearId: "2026",
        entryDate: new Date("2026-01-01"),
        label: "À-nouveaux",
        lines: { create: [line("512000", 7500), line("101000", -7500)] },
      });
    }

    const après = await report("2026");

    expect([après.actif, après.équilibre, après.reprise.status]).toEqual([15000, true, "ECARTS"]);
    expect(après.reprise.discrepancies.map((d) => [d.code, d.expected, d.actual])).toEqual([
      ["101000", -7500, -15000],
      ["512000", 7500, 15000],
    ]);
  });
});

describe("Décision du 17/12/2026 « Accepter si annulées » — écritures AN validées contre-passées dans le journal AN", () => {
  const validated = (id: string, journalType: string, amount: number, extra: Partial<Entry> = {}): Entry => ({
    id,
    journalType,
    status: "VALIDEE",
    fiscalYearId: "2026",
    piece: id.toUpperCase(),
    entryDate: new Date("2026-01-01"),
    label: `Écriture ${id}`,
    lines: { create: [line("512000", amount), line("101000", -amount)] },
    ...extra,
  });

  beforeEach(async () => {
    await plan({ "512000": "5", "101000": "1" });
    source = [line("512000", 7500), line("101000", -7500)];
  });

  it("contre-passation complète dans le journal AN : génération acceptée, reprise conforme", async () => {
    entries.push(validated("an-old", "AN", 7000), validated("an-ext", "AN", -7000));

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(true);
    expect(op.data?.alreadyExists).toBe(false);
    expect(entries).toHaveLength(3);
    expect(entries[2]).toMatchObject({ journalType: "AN", reference: "opening:2025:2026", status: "BROUILLON" });
    const après = await report("2026");
    expect([après.actif, après.reprise.status]).toEqual([7500, "CONFORME"]);
  });

  it("contre-passation partielle : refus, comptes au solde restant listés, rien n'est créé", async () => {
    entries.push(validated("an-old", "AN", 7000), validated("an-ext", "AN", -6000));

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("le solde de chacun de ces comptes");
    expect(op.error).toMatch(/solde restant : 101000 Compte 101000 \(1\s000,00 € créditeur\) ; 512000 Compte 512000 \(1\s000,00 € débiteur\)/);
    expect(op.error).toContain("ramenez à zéro, dans le journal « À nouveaux » de l'exercice 2026");
    expect(op.error).not.toContain("contre-passez chaque écriture");
    expect(entries).toHaveLength(2);
  });

  it("contre-passation passée en OD : refus, le message dit qu'elle doit être saisie dans le journal AN", async () => {
    entries.push(validated("an-old", "AN", 7000), validated("od-ext", "OD", -7000));

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("contient déjà 1 écriture(s)");
    expect(op.error).toMatch(/solde restant : 101000 Compte 101000 \(7\s000,00 € créditeur\) ; 512000 Compte 512000 \(7\s000,00 € débiteur\)/);
    expect(op.error).toContain("Une écriture passée dans un autre journal (opérations diverses par exemple) ne compte pas");
    expect(entries).toHaveLength(2);
  });

  it("écritures qui s'annulent mais dont une est un brouillon : refus, le brouillon est à supprimer", async () => {
    entries.push(validated("an-old", "AN", 7000), validated("an-ext", "AN", -7000, { status: "BROUILLON" }));

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("supprimez le brouillon (bouton « Supprimer »)");
    expect(entries).toHaveLength(2);
  });

  it("soldes additionnés en centimes ligne par ligne : 0,005 + 0,005 face à 0,01 n'est pas nul → refus", async () => {
    entries.push({
      id: "an-mill",
      journalType: "AN",
      status: "VALIDEE",
      fiscalYearId: "2026",
      piece: "AN-MILL",
      entryDate: new Date("2026-01-01"),
      label: "Reprise au millième",
      lines: { create: [line("512000", 0.005), line("512000", 0.005), line("101000", -0.01)] },
    });

    const op = await generateOpeningEntries(SOCIETY, "2025");

    expect(op.success).toBe(false);
    expect(op.error).toContain("512000 Compte 512000 (0,02 € débiteur)");
    expect(op.error).toContain("101000 Compte 101000 (0,01 € créditeur)");
    expect(entries).toHaveLength(1);
  });

  it("générations concurrentes après contre-passation : une seule écriture créée, la seconde la retrouve", async () => {
    entries.push(validated("an-old", "AN", 7000), validated("an-ext", "AN", -7000));
    let chain: Promise<unknown> = Promise.resolve();
    db.$transaction.mockImplementation(((fn: (tx: typeof db) => Promise<unknown>) => {
      const run = chain.then(() => fn(db));
      chain = run.catch(() => undefined);
      return run;
    }) as never);

    const [a, b] = await Promise.all([generateOpeningEntries(SOCIETY, "2025"), generateOpeningEntries(SOCIETY, "2025")]);

    expect(entries).toHaveLength(3);
    expect([a.data?.alreadyExists, b.data?.alreadyExists].sort()).toEqual([false, true]);
    expect(b.error).toBeUndefined();
  });
});

it("A599 — la reprise importée après génération ne double pas les soldes", async () => {
  await plan({ "512000": "5", "101000": "1" });
  source = [line("512000", 7500), line("101000", -7500)];
  expect((await generateOpeningEntries(SOCIETY, "2025")).success).toBe(true);
  const result = await bulkImportJournalEntries(SOCIETY, [{
    journalType: "AN", entryDate: "2026-01-01", piece: "REPRISE-EXTERNE", label: "Ouverture",
    lines: source.map((l) => ({ accountCode: l.accountId, debit: l.debit, credit: l.credit })),
  }]);
  expect(result.data?.imported).toBe(0);
  expect(result.data?.errors.join(" ")).toMatch(/déjà générés/);
  expect((await report("2026")).actif).toBe(7500);
});
