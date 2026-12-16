/**
 * Export FEC — audit externe du 16/12/2026 (A295, A297, A298). Chaque test
 * reprend le scénario du rapport.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { computeFecRowsToFreeze, generateFec } from "./fec-export";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";

type LineInput = {
  id: string;
  debit: number;
  credit: number;
  code?: string;
  label?: string;
  aux?: { id: string; label: string } | null;
  fecFrozenRow?: string | null;
};

function line(input: LineInput) {
  return {
    id: input.id,
    debit: input.debit,
    credit: input.credit,
    label: input.label ?? "Ligne",
    letteringCode: null,
    lettrage: null,
    letteredAt: null,
    fecFrozenRow: input.fecFrozenRow ?? null,
    auxiliaryProprietaireId: input.aux?.id ?? null,
    auxiliaryProprietaire: input.aux ?? null,
    account: { code: input.code ?? "411000", label: "Clients" },
  };
}

function entry(id: string, lines: ReturnType<typeof line>[], overrides: Record<string, unknown> = {}) {
  return {
    id,
    societyId: SOCIETY_ID,
    journalType: "VT",
    entryDate: new Date("2025-03-15T00:00:00.000Z"),
    piece: `P-${id}`,
    label: `Écriture ${id}`,
    reference: null,
    isValidated: true,
    validatedAt: new Date("2025-03-16T00:00:00.000Z"),
    createdAt: new Date("2025-03-15T00:00:00.000Z"),
    fecEcritureNum: null,
    bankTransaction: null,
    lines,
    ...overrides,
  };
}

beforeEach(() => {
  prismaMock.society.findUnique.mockResolvedValue({ siret: "12345678900012" } as never);
  prismaMock.fiscalYear.findFirst.mockResolvedValue({
    year: 2025,
    startDate: new Date("2025-01-01T00:00:00.000Z"),
    endDate: new Date("2025-12-31T00:00:00.000Z"),
  } as never);
});

describe("A295 — un centime d'écart est une anomalie bloquante du FEC", () => {
  it("10,00 € au débit contre 10,01 € au crédit : écriture déséquilibrée (erreur)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([
      entry("e1", [line({ id: "l1", debit: 10, credit: 0 }), line({ id: "l2", debit: 0, credit: 10.01, code: "706100" })]),
    ] as never);
    const result = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    const errors = result.anomalies.filter((a) => a.severity === "error");
    expect(errors.map((a) => a.message).join(" ")).toMatch(/desequilibree/i);
    expect(result.stats.balanced).toBe(false);
  });

  it("deux écritures inverses de 10,00 / 10,01 : chacune est signalée, même si le total est équilibré", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([
      entry("e1", [line({ id: "l1", debit: 10, credit: 0 }), line({ id: "l2", debit: 0, credit: 10.01, code: "706100" })]),
      entry("e2", [line({ id: "l3", debit: 10.01, credit: 0 }), line({ id: "l4", debit: 0, credit: 10, code: "706100" })]),
    ] as never);
    const result = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    const unbalanced = result.anomalies.filter((a) => a.severity === "error" && /desequilibree/i.test(a.message));
    expect(unbalanced.map((a) => a.entryId).sort()).toEqual(["e1", "e2"]);
  });

  it("totaux exacts en centimes (0,1 + 0,2 ne fait pas 0,30000000000000004)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([
      entry("e1", [
        line({ id: "l1", debit: 0.1, credit: 0 }),
        line({ id: "l2", debit: 0.2, credit: 0 }),
        line({ id: "l3", debit: 0, credit: 0.3, code: "706100" }),
      ]),
    ] as never);
    const result = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    expect(result.anomalies.filter((a) => a.severity === "error")).toEqual([]);
    expect(result.stats.totalDebit).toBe(0.3);
    expect(result.stats.balanced).toBe(true);
  });
});

describe("A297 — le FEC d'un exercice clos ne change pas quand une fiche est renommée", () => {
  function closedEntries(tenantName: string) {
    return {
      entries: [
        entry(
          "e1",
          [line({ id: "l1", debit: 120, credit: 0, code: "411000" }), line({ id: "l2", debit: 0, credit: 120, code: "706100" })],
          { reference: "invoice:inv1:validation", fecEcritureNum: "00000001" }
        ),
      ],
      tenant: { id: "tenant1", displayName: tenantName, companyName: null, firstName: null, lastName: null },
    };
  }

  it("libellés figés à la clôture : deux exports avant et après renommage sont identiques octet pour octet", async () => {
    // 1. Export à la clôture (aucune ligne figée) : sert d'instantané.
    const before = closedEntries("Martin Dupont");
    prismaMock.journalEntry.findMany.mockResolvedValue(before.entries as never);
    prismaMock.invoice.findMany.mockResolvedValue([{ id: "inv1", tenantId: "tenant1" }] as never);
    prismaMock.tenant.findMany.mockResolvedValue([before.tenant] as never);
    const atClose = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    expect(atClose.content).toContain("Martin Dupont");
    expect(atClose.frozenRows).toHaveLength(2);

    // 2. Les lignes portent l'instantané ; le locataire est renommé.
    const rowsByLine = new Map(atClose.frozenRows.map((r) => [r.lineId, r.row]));
    const after = closedEntries("Martin Durand");
    for (const e of after.entries) for (const l of e.lines) l.fecFrozenRow = rowsByLine.get(l.id) ?? null;
    prismaMock.journalEntry.findMany.mockResolvedValue(after.entries as never);
    prismaMock.tenant.findMany.mockResolvedValue([after.tenant] as never);
    const reExport = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });

    expect(reExport.content).toBe(atClose.content);
    expect(reExport.content).not.toContain("Martin Durand");
    expect(reExport.numberingMode).toBe("definitive");
  });

  it("une ligne figée dont le numéro ne correspond plus : anomalie bloquante, jamais de recalcul silencieux", async () => {
    const data = closedEntries("Martin Durand");
    data.entries[0].lines[0].fecFrozenRow = "VT\tJournal\t00000099\tligne périmée";
    prismaMock.journalEntry.findMany.mockResolvedValue(data.entries as never);
    prismaMock.invoice.findMany.mockResolvedValue([{ id: "inv1", tenantId: "tenant1" }] as never);
    prismaMock.tenant.findMany.mockResolvedValue([data.tenant] as never);
    const result = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    expect(result.content).not.toContain("ligne périmée");
    expect(result.anomalies).toContainEqual(
      expect.objectContaining({ severity: "error", message: expect.stringMatching(/ligne figee .* ne correspond plus/) })
    );
    // Jamais reproposée au figement (le figement n'écrit que les lignes NULL :
    // la reprise échouerait sur « Figement FEC incomplet »).
    const toFreeze = await computeFecRowsToFreeze(prismaMock, SOCIETY_ID, FISCAL_YEAR_ID);
    const alteredLineId = data.entries[0].lines[0].id;
    expect(toFreeze.map((r) => r.lineId)).not.toContain(alteredLineId);
  });
});

describe("A298 — codes auxiliaires des propriétaires uniques dans la société", () => {
  it("deux propriétaires au même préfixe de 8 caractères reçoivent deux codes distincts", async () => {
    const alice = { id: "cmabcdefaaaaaaaaaaaaaaaaa", label: "Alice" };
    const bob = { id: "cmabcdefbbbbbbbbbbbbbbbbb", label: "Bob" };
    prismaMock.journalEntry.findMany.mockResolvedValue([
      entry("e1", [
        line({ id: "l1", debit: 50, credit: 0, code: "455000", aux: alice }),
        line({ id: "l2", debit: 0, credit: 50, code: "455000", aux: bob }),
      ]),
    ] as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { auxiliaryProprietaireId: alice.id },
      { auxiliaryProprietaireId: bob.id },
    ] as never);
    const result = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    const rows = result.content.split("\r\n").slice(1).map((r) => r.split("\t"));
    const codes = rows.map((cols) => cols[6]);
    expect(new Set(codes).size).toBe(2);
    expect(codes).toEqual([`AUX-${alice.id.toUpperCase()}`, `AUX-${bob.id.toUpperCase()}`]);
  });

  it("un propriétaire sans collision garde son code court habituel (aucune renumérotation)", async () => {
    const alice = { id: "cmabcdefaaaaaaaaaaaaaaaaa", label: "Alice" };
    prismaMock.journalEntry.findMany.mockResolvedValue([
      entry("e1", [
        line({ id: "l1", debit: 50, credit: 0, code: "455000", aux: alice }),
        line({ id: "l2", debit: 0, credit: 50, code: "512000" }),
      ]),
    ] as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { auxiliaryProprietaireId: alice.id },
      { auxiliaryProprietaireId: "cmzzzzzzzother000000000000" },
    ] as never);
    const result = await generateFec(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    expect(result.content.split("\r\n")[1].split("\t")[6]).toBe("AUX-CMABCDEF");
  });
});
