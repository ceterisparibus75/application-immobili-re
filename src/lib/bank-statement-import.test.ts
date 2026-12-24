import { describe, it, expect } from "vitest"
import {
  classifyStatementRows,
  isValidCalendarDate,
  parseStatementDate,
  toDateKey,
} from "./bank-statement-import"

describe("parseStatementDate — contrôle strict (audit A31)", () => {
  it.each([
    ["31/02/2026"],
    ["30/02/2026"],
    ["29/02/2026"], // 2026 n'est pas bissextile
    ["31/04/2026"],
    ["00/01/2026"],
    ["15/13/2026"],
    ["2026-02-31"],
    ["2026-02-29T10:00:00Z"],
    ["2026-13-01"],
    ["31.02.2026"],
    ["31-02-2026"],
    ["pas une date"],
    [""],
  ])("refuse « %s »", (input) => {
    expect(parseStatementDate(input)).toBeNull()
  })

  it("accepte les dates existantes, 29/02 d'une année bissextile compris", () => {
    expect(toDateKey(parseStatementDate("29/02/2028")!)).toBe("2028-02-29")
    expect(toDateKey(parseStatementDate("01.02.2026")!)).toBe("2026-02-01")
    expect(toDateKey(parseStatementDate("28-02-2026")!)).toBe("2026-02-28")
    expect(parseStatementDate("2026-02-28")?.toISOString()).toBe("2026-02-28T00:00:00.000Z")
  })

  it("isValidCalendarDate recompose jour, mois et année", () => {
    expect(isValidCalendarDate(2026, 2, 31)).toBe(false)
    expect(isValidCalendarDate(2024, 2, 29)).toBe(true)
    expect(isValidCalendarDate(1899, 1, 1)).toBe(false)
  })
})

describe("classifyStatementRows — doublons (audit A29)", () => {
  const existingA1 = {
    transactionDate: new Date(2026, 1, 1),
    amount: 750,
    label: "VIR LOYER",
    reference: "A1",
    externalId: "A1",
    importBatch: "csv-import-1",
  }

  it("références différentes à un jour d'écart : nouvelle opération, sans signalement", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "02/02/2026", amount: 750, label: "VIR LOYER", reference: "B2" }],
      [existingA1]
    )
    expect(d).toMatchObject({ kind: "new", possibleDuplicate: false, reference: "B2" })
  })

  it("références différentes le même jour : nouvelle opération", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "B2" }],
      [existingA1]
    )
    expect(d.kind).toBe("new")
  })

  it("même date, montant, libellé et référence : doublon écarté", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" }],
      [existingA1]
    )
    expect(d.kind).toBe("duplicate")
  })

  it("référence déjà connue du compte hors de la fenêtre de dates : doublon", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "20/06/2026", amount: 10, label: "Autre", reference: "X9" }],
      [],
      ["X9"]
    )
    expect(d.kind).toBe("duplicate")
  })

  it("sans référence, même date/montant/libellé : à vérifier", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER" }],
      [{ ...existingA1, reference: null, externalId: null }]
    )
    expect(d).toMatchObject({kind:"new",possibleDuplicate:true})
  })

  it("sans référence à un jour d'écart : importée, signalée doublon possible", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "02/02/2026", amount: 750, label: "VIR LOYER", line: 4 }],
      [{ ...existingA1, reference: null, externalId: null }]
    )
    expect(d).toMatchObject({ kind: "new", possibleDuplicate: true, line: 4 })
  })

  it("référence d'une synchronisation bancaire (identifiant du connecteur) : non comparée", () => {
    const [d] = classifyStatementRows(
      [{ transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" }],
      [{ ...existingA1, reference: "powens-123", externalId: "powens-123", importBatch: "sync-1" }]
    )
    expect(d).toMatchObject({kind:"new",possibleDuplicate:true})
  })

  it("lignes invalides : numéro de ligne et raison en français", () => {
    const decisions = classifyStatementRows(
      [
        { transactionDate: "31/02/2026", amount: 1, label: "A" },
        { transactionDate: "01/02/2026", amount: 1, label: " " },
        { transactionDate: "01/02/2026", amount: Number.NaN, label: "B" },
        { transactionDate: "", amount: 1, label: "C", line: 9 },
      ],
      []
    )
    expect(decisions.map((d) => (d.kind === "invalid" ? d.reason : d.kind))).toEqual([
      expect.stringContaining("Ligne 1 : date « 31/02/2026 » invalide"),
      "Ligne 2 : libellé absent.",
      "Ligne 3 : montant illisible.",
      "Ligne 9 : date absente.",
    ])
  })
})
