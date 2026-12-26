import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/fec-export", async (importOriginal) => {
  return await importOriginal();
});

import { prismaMock } from "@/test/mocks/prisma";
import { generateFec } from "./fec-export";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

function makeEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "entry-1",
    societyId: SOCIETY_ID,
    journalType: "VENTES",
    entryDate: new Date("2025-01-15T00:00:00.000Z"),
    piece: "FAC-001",
    label: "Vente loyer janvier",
    isValidated: true,
    createdAt: new Date("2025-01-15T00:00:00.000Z"),
    lines: [
      {
        id: "line-1",
        debit: 1000,
        credit: 0,
        label: "Loyer",
        letteringCode: null,
        lettrage: null,
        letteredAt: null,
        account: { code: "411000", label: "Clients" },
      },
      {
        id: "line-2",
        debit: 0,
        credit: 1000,
        label: "Produit loyer",
        letteringCode: null,
        lettrage: null,
        letteredAt: null,
        account: { code: "706000", label: "Produits des activités annexes" },
      },
    ],
    ...overrides,
  };
}

describe("generateFec", () => {
  beforeEach(() => {
    prismaMock.society.findUnique.mockResolvedValue({
      siret: "123 456 789 00012",
    } as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue(null as never);
  });

  it("retourne un contenu FEC avec en-tête et lignes", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.content).toContain("JournalCode\t");
    expect(result.content).toContain("VT\t");
    expect(result.content).toContain("FAC-001");
    expect(result.lineCount).toBe(2); // 2 lignes de données
  });

  it("neutralise les références de pièce après normalisation et garde les montants", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry({ piece: "  \t=1+1" })] as never);
    const { content } = await generateFec(SOCIETY_ID);
    expect(content).toContain("\t'=1+1\t");
    expect(content).toContain("\t1000,00\t");
  });

  it("génère le bon nom de fichier à partir du SIRET", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

    const result = await generateFec(SOCIETY_ID, { year: 2025 });

    // SIREN = 9 premiers chiffres du SIRET sans espaces
    expect(result.filename).toContain("123456789");
    expect(result.filename).toContain("FEC");
    expect(result.filename).toContain("20251231");
    expect(result.filename.endsWith(".txt")).toBe(true);
  });

  it("retourne stats équilibrées si débit = crédit", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.stats.totalDebit).toBe(1000);
    expect(result.stats.totalCredit).toBe(1000);
    expect(result.stats.balanced).toBe(true);
    expect(result.stats.totalEntries).toBe(1);
    expect(result.anomalies).toHaveLength(0);
  });

  it("détecte une anomalie si l'écriture n'a pas de lignes", async () => {
    const emptyEntry = makeEntry({ lines: [] });
    prismaMock.journalEntry.findMany.mockResolvedValue([emptyEntry] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.anomalies).toHaveLength(1);
    expect(result.anomalies[0].severity).toBe("error");
    expect(result.anomalies[0].message).toMatch(/sans lignes/);
  });

  it("détecte une anomalie si l'écriture est déséquilibrée", async () => {
    const unbalanced = makeEntry({
      lines: [
        { id: "l1", debit: 1000, credit: 0, label: "A", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "411", label: "Clients" } },
        { id: "l2", debit: 0, credit: 500, label: "B", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "706", label: "Produit" } },
      ],
    });
    prismaMock.journalEntry.findMany.mockResolvedValue([unbalanced] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.anomalies.some((a) => a.message.includes("desequilibr"))).toBe(true);
  });

  it("retourne contenu vide si aucune écriture", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.lineCount).toBe(0);
    expect(result.stats.totalEntries).toBe(0);
    expect(result.stats.balanced).toBe(true);
    expect(result.anomalies).toHaveLength(0);
  });

  it("leve une erreur explicite si la societe n'a pas de SIRET renseigne", async () => {
    // L'arrete du 29/07/2013 rend le SIREN obligatoire dans le nom du fichier
    // FEC. Un fallback "000000000" conduirait a un depot sous un SIREN
    // inexistant (bloquant pour l'administration fiscale) : on prefere
    // bloquer explicitement l'export.
    prismaMock.society.findUnique.mockResolvedValue({ siret: null } as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never);

    await expect(generateFec(SOCIETY_ID, { year: 2025 })).rejects.toThrow(
      /SIRET/i
    );
    // La requete d'ecritures ne doit pas etre executee quand on bloque en amont.
    expect(prismaMock.journalEntry.findMany).not.toHaveBeenCalled();
  });

  it("le contenu utilise CRLF comme séparateur de lignes", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.content).toContain("\r\n");
  });

  it("filtre par exercice fiscal si fiscalYearId est fourni (lignes 92-96, 105-108, 242)", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      year: 2025,
      startDate: new Date("2025-01-01"),
      endDate: new Date("2025-12-31"),
    } as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

    const result = await generateFec(SOCIETY_ID, { fiscalYearId: "fiscal-1" });

    expect(prismaMock.fiscalYear.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "fiscal-1", societyId: SOCIETY_ID } })
    );
    expect(result.filename).toContain("20251231");
  });

  it("bloque l'export si l'exercice fiscal demandé est introuvable", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await generateFec(SOCIETY_ID, { fiscalYearId: "missing-fiscal-year" });

    expect(prismaMock.journalEntry.findMany).not.toHaveBeenCalled();
    expect(result.lineCount).toBe(0);
    expect(result.stats.totalEntries).toBe(0);
    expect(result.anomalies).toEqual([
      expect.objectContaining({
        entryId: "missing-fiscal-year",
        severity: "error",
        message: expect.stringContaining("Exercice fiscal introuvable"),
      }),
    ]);
  });

  it("filtre validatedOnly si l'option est activée (ligne 101)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

    await generateFec(SOCIETY_ID, { validatedOnly: true });

    expect(prismaMock.journalEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isValidated: true }),
      })
    );
  });

  it("filtre par dateFrom/dateTo si fournis (ligne 115)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never);

    await generateFec(SOCIETY_ID, {
      dateFrom: new Date("2025-01-01"),
      dateTo: new Date("2025-06-30"),
    });

    expect(prismaMock.journalEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entryDate: {
            gte: new Date("2024-12-31T23:00:00.000Z"),
            lt: new Date("2025-06-30T22:00:00.000Z"),
          },
        }),
      })
    );
  });

  it("filtre par journalType si fourni (ligne 122)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never);

    await generateFec(SOCIETY_ID, { journalType: "VENTES" });

    expect(prismaMock.journalEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ journalType: { in: ["VT", "VENTES"] } }),
      })
    );
  });

  it("inclut les anciens codes quand le filtre journal canonique est fourni", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never);

    await generateFec(SOCIETY_ID, { journalType: "BQUE" });

    expect(prismaMock.journalEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          journalType: { in: ["BQUE", "BANQUE"] },
        }),
      })
    );
  });

  it("détecte une anomalie si l'écriture contient des montants négatifs (ligne 178)", async () => {
    const negativeEntry = makeEntry({
      lines: [
        { id: "l1", debit: -100, credit: 0, label: "A", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "411", label: "Clients" } },
        { id: "l2", debit: 0, credit: -100, label: "B", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "706", label: "Produit" } },
      ],
    });
    prismaMock.journalEntry.findMany.mockResolvedValue([negativeEntry] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.anomalies.some((a) => a.message.includes("negatif"))).toBe(true);
  });

  it("utilise letteringCode si présent sur la ligne", async () => {
    const entryWithLettrage = makeEntry({
      lines: [
        {
          id: "l1",
          debit: 500,
          credit: 0,
          label: "Loyer",
          letteringCode: "AA",
          lettrage: null,
          letteredAt: new Date("2025-01-20"),
          account: { code: "411", label: "Client" },
        },
        {
          id: "l2",
          debit: 0,
          credit: 500,
          label: "Produit",
          letteringCode: null,
          lettrage: null,
          letteredAt: null,
          account: { code: "706", label: "Produit" },
        },
      ],
    });
    prismaMock.journalEntry.findMany.mockResolvedValue([entryWithLettrage] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.content).toContain("\tAA\t");
  });

  it("utilise lettrage si letteringCode absent mais lettrage présent (B21 arm0)", async () => {
    const entry = makeEntry({
      lines: [
        { id: "l1", debit: 300, credit: 0, label: "Loyer", letteringCode: null, lettrage: "BB", letteredAt: null, account: { code: "411", label: "Client" } },
        { id: "l2", debit: 0, credit: 300, label: "Produit", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "706", label: "Produit" } },
      ],
    });
    prismaMock.journalEntry.findMany.mockResolvedValue([entry] as never);
    const result = await generateFec(SOCIETY_ID);
    expect(result.content).toContain("\tBB\t");
  });

  it("fallbacks: journalType inconnu, isValidated=false, piece=null, label=null sur ligne (B11/B17/B18/B19/B23 arm1)", async () => {
    const entry = makeEntry({
      journalType: "INCONNU_TYPE",
      isValidated: false,
      piece: null,
      label: "Entrée label",
      lines: [
        { id: "l1", debit: 200, credit: 0, label: null, letteringCode: null, lettrage: null, letteredAt: null, account: { code: "411", label: "Client" } },
        { id: "l2", debit: 0, credit: 200, label: "Produit", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "706", label: "Produit" } },
      ],
    });
    prismaMock.journalEntry.findMany.mockResolvedValue([entry] as never);
    const result = await generateFec(SOCIETY_ID);
    // journalType inconnu → code = slice 0-3 = "INC" (B11 arm1)
    expect(result.content).toContain("INC");
    // isValidated=false → ValidDate="" (B17 arm1)
    // piece=null → pieceRef="" (B18 arm1)
    // label null sur l1 → line.label ?? entry.label = "Entrée label" (B19 arm1)
    expect(result.content).toContain("Entrée label");
  });

  it("signale les pièces manquantes, écritures non validées et lignes incohérentes", async () => {
    const entry = makeEntry({
      isValidated: false,
      piece: null,
      lines: [
        { id: "l1", debit: 100, credit: 100, label: "Double montant", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "411", label: "Client" } },
        { id: "l2", debit: 0, credit: 0, label: "Sans montant", letteringCode: null, lettrage: null, letteredAt: null, account: { code: "706", label: "Produit" } },
      ],
    });
    prismaMock.journalEntry.findMany.mockResolvedValue([entry] as never);

    const result = await generateFec(SOCIETY_ID);

    expect(result.anomalies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: "warning", message: expect.stringContaining("sans reference de piece") }),
        expect.objectContaining({ severity: "warning", message: expect.stringContaining("non validee") }),
        expect.objectContaining({ severity: "error", message: expect.stringContaining("debit et credit") }),
        expect.objectContaining({ severity: "error", message: expect.stringContaining("sans montant") }),
      ])
    );
  });

  it("filtre avec dateFrom uniquement (B8 arm0, B9 arm1: pas de dateTo)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);
    await generateFec(SOCIETY_ID, { dateFrom: new Date("2025-01-01") });
    const callArgs = prismaMock.journalEntry.findMany.mock.calls[0][0] as { where?: { entryDate?: { gte?: Date; lte?: Date } } };
    expect(callArgs.where?.entryDate?.gte).toBeDefined(); // dateFrom set
    expect(callArgs.where?.entryDate?.lte).toBeUndefined(); // no dateTo
  });

  it("filtre avec dateTo uniquement (B8 arm1: pas de dateFrom, B9 arm0)", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);
    await generateFec(SOCIETY_ID, { dateTo: new Date("2025-12-31") });
    const callArgs = prismaMock.journalEntry.findMany.mock.calls[0][0] as { where?: { entryDate?: { gte?: Date; lt?: Date } } };
    expect(callArgs.where?.entryDate?.lt).toBeDefined(); // dateTo set (fin exclusive au lendemain)
    expect(callArgs.where?.entryDate?.gte).toBeUndefined(); // no dateFrom
  });

  describe("CompAuxNum (tier auxiliaire — démembrement)", () => {
    it("ligne sans auxiliaire : CompAuxNum/CompAuxLib vides (comportement legacy)", async () => {
      prismaMock.journalEntry.findMany.mockResolvedValue([makeEntry()] as never);

      const result = await generateFec(SOCIETY_ID);
      const dataLines = result.content.split("\n").slice(1); // skip header
      // CompAuxNum est la 7e colonne (index 6), CompAuxLib la 8e (index 7)
      for (const row of dataLines.filter(Boolean)) {
        const cols = row.split("\t");
        expect(cols[6]).toBe(""); // CompAuxNum
        expect(cols[7]).toBe(""); // CompAuxLib
      }
    });

    it("ligne avec auxiliaire : CompAuxNum = AUX-{8 char id}, CompAuxLib = label", async () => {
      const entryWithAux = makeEntry({
        lines: [
          {
            id: "line-1",
            debit: 1200,
            credit: 0,
            label: "Encaissement loyer",
            letteringCode: null,
            lettrage: null,
            letteredAt: null,
            account: { code: "411000", label: "Clients" },
            auxiliaryProprietaire: { id: "clxabcdef123456789", label: "Bob (usufruitier)" },
          },
          {
            id: "line-2",
            debit: 0,
            credit: 1200,
            label: "Loyer encaissé",
            letteringCode: null,
            lettrage: null,
            letteredAt: null,
            account: { code: "706000", label: "Loyers" },
            auxiliaryProprietaire: { id: "clxabcdef123456789", label: "Bob (usufruitier)" },
          },
        ],
      });
      prismaMock.journalEntry.findMany.mockResolvedValue([entryWithAux] as never);

      const result = await generateFec(SOCIETY_ID);
      const dataLines = result.content.split("\n").slice(1).filter(Boolean);

      expect(dataLines).toHaveLength(2);
      for (const row of dataLines) {
        const cols = row.split("\t");
        expect(cols[6]).toBe("AUX-CLXABCDE"); // 8 premiers car du CUID en majuscule
        expect(cols[7]).toBe("Bob (usufruitier)");
      }
    });

    it("utilise le fecEcritureNum persiste quand il est renseigne (inalterabilite CGI 54)", async () => {
      const persisted = makeEntry({
        fecEcritureNum: "00000042",
        piece: "FAC-042",
      });
      prismaMock.journalEntry.findMany.mockResolvedValue([persisted] as never);

      const result = await generateFec(SOCIETY_ID);
      expect(result.numberingMode).toBe("definitive");
      const dataLines = result.content.split("\n").slice(1).filter(Boolean);
      // EcritureNum est la 3e colonne (index 2)
      expect(dataLines[0].split("\t")[2]).toBe("00000042");
    });

    it("retombe en provisoire si au moins une entry n'a pas de fecEcritureNum", async () => {
      const persisted = makeEntry({ id: "e1", fecEcritureNum: "00000001", piece: "FAC-001" });
      const unpersisted = makeEntry({ id: "e2", piece: "FAC-002" });
      prismaMock.journalEntry.findMany.mockResolvedValue([persisted, unpersisted] as never);

      const result = await generateFec(SOCIETY_ID);
      expect(result.numberingMode).toBe("provisional");
      const dataLines = result.content.split("\n").slice(1).filter(Boolean);
      // Premier bloc : numero persiste 00000001
      expect(dataLines[0].split("\t")[2]).toBe("00000001");
      // Second bloc : numero calcule a la volee, apres le plus grand numero
      // persiste -> 00000002 (jamais de doublon, A18)
      expect(dataLines[2].split("\t")[2]).toBe("00000002");
    });

    it("mélange auxiliaire/non-auxiliaire dans une même écriture", async () => {
      const mixed = makeEntry({
        lines: [
          {
            id: "line-1",
            debit: 1200,
            credit: 0,
            label: "Encaissement",
            letteringCode: null,
            lettrage: null,
            letteredAt: null,
            account: { code: "512000", label: "Banque" },
            auxiliaryProprietaire: null,
          },
          {
            id: "line-2",
            debit: 0,
            credit: 1200,
            label: "Loyer usufruitier",
            letteringCode: null,
            lettrage: null,
            letteredAt: null,
            account: { code: "706000", label: "Loyers" },
            auxiliaryProprietaire: { id: "ctyZ1234567890ab", label: "Alice SCI" },
          },
        ],
      });
      prismaMock.journalEntry.findMany.mockResolvedValue([mixed] as never);

      const result = await generateFec(SOCIETY_ID);
      const dataLines = result.content.split("\n").slice(1).filter(Boolean);

      const bankCols = dataLines[0].split("\t");
      const rentCols = dataLines[1].split("\t");
      expect(bankCols[6]).toBe("");
      expect(bankCols[7]).toBe("");
      expect(rentCols[6]).toBe("AUX-CTYZ1234");
      expect(rentCols[7]).toBe("Alice SCI");
    });
  });

  describe("date de validation et comptes auxiliaires locataires (B12)", () => {
    const TENANT_ID = "cltenant0000abcd1234";

    it("ValidDate = date de validation, pas date d'écriture", async () => {
      prismaMock.journalEntry.findMany.mockResolvedValue([
        makeEntry({ validatedAt: new Date(2025, 2, 10, 12) }),
      ] as never);

      const result = await generateFec(SOCIETY_ID);
      const cols = result.content.split("\r\n")[1].split("\t");

      expect(cols[3]).toBe("20250115"); // EcritureDate
      expect(cols[15]).toBe("20250310"); // ValidDate
      expect(cols).toHaveLength(18);
    });

    it("renseigne CompAuxNum/CompAuxLib du locataire sur les lignes 411 (vente, encaissement, banque)", async () => {
      prismaMock.journalEntry.findMany.mockResolvedValue([
        makeEntry({ id: "e-vente", reference: "inv-ref-placeholder" }),
        makeEntry({ id: "e-vente2", reference: "invoice:cinv001:validation" }),
        makeEntry({ id: "e-reglement", reference: "payment:cpay001" }),
        makeEntry({
          id: "e-banque",
          reference: "VIR-1",
          bankTransaction: { reconciliations: [{ payment: { invoice: { tenantId: TENANT_ID } } }] },
        }),
      ] as never);
      prismaMock.invoice.findMany.mockResolvedValue([{ id: "cinv001", tenantId: TENANT_ID }] as never);
      prismaMock.payment.findMany.mockResolvedValue([{ id: "cpay001", invoice: { tenantId: TENANT_ID } }] as never);
      prismaMock.tenant.findMany.mockResolvedValue([
        { id: TENANT_ID, displayName: null, companyName: null, firstName: "Jean", lastName: "Dupont" },
      ] as never);

      const result = await generateFec(SOCIETY_ID);
      const rows = result.content.split("\r\n").slice(1).map((r) => r.split("\t"));

      const auxOf = (index: number) => [rows[index][4], rows[index][6], rows[index][7]];
      // Écriture sans référence exploitable : pas d'auxiliaire.
      expect(auxOf(0)).toEqual(["411000", "", ""]);
      // Ventes, règlement, banque : même code auxiliaire stable sur la ligne 411.
      for (const index of [2, 4, 6]) {
        expect(auxOf(index)).toEqual(["411000", `LOC${TENANT_ID.toUpperCase()}`, "Jean Dupont"]);
      }
      // Lignes hors 411 : jamais d'auxiliaire locataire.
      expect(auxOf(3)).toEqual(["706000", "", ""]);
      expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { societyId: SOCIETY_ID, id: { in: [TENANT_ID] } } })
      );
    });
  });
});
