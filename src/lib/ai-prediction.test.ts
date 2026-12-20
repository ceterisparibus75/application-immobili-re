import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  calculateRiskScore,
  predictWithAI,
  collectTenantPaymentData,
  type TenantPaymentProfile,
  type PredictionResult,
} from "@/lib/ai-prediction"
import { prismaMock } from "@/test/mocks/prisma"

/* ─── Mock Anthropic SDK ─────────────────────────────────────────── */

const mockCreate = vi.fn()
vi.mock("@anthropic-ai/sdk", () => {
  return {
    default: class MockAnthropic {
      messages = { create: mockCreate }
    },
  }
})

/* ─── Mock env ───────────────────────────────────────────────────── */

vi.mock("@/lib/env", () => ({
  env: { ANTHROPIC_API_KEY: "test-api-key" },
}))

/* ─── Helpers ────────────────────────────────────────────────────── */

function buildProfile(overrides: Partial<TenantPaymentProfile> = {}): TenantPaymentProfile {
  return {
    tenantId: "tenant-1",
    tenantName: "Jean Locataire",
    leaseIds: ["lease-1"],
    lotLabel: "Apt 1",
    monthlyRent: 800,
    paymentHistory: [],
    currentDebt: 0,
    leaseStartDate: "2023-01-01",
    latePaymentCount: 0,
    avgDaysLate: 0,
    ...overrides,
  }
}

function makePayment(
  status: "on_time" | "late" | "unpaid",
  daysLate = 0,
) {
  return {
    month: "janvier 2024",
    dueDate: "2024-01-05",
    paidDate: status === "unpaid" ? null : "2024-01-05",
    amount: 800,
    daysLate,
    status,
  }
}

function makeAnthropicResponse(json: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(json) }],
  }
}

/* ─── calculateRiskScore ─────────────────────────────────────────── */

describe("calculateRiskScore", () => {
  it("returns low risk for a perfect payment profile", () => {
    const profile = buildProfile({
      paymentHistory: Array.from({ length: 12 }, () => makePayment("on_time")),
    })

    const result = calculateRiskScore(profile)

    expect(result.riskLevel).toBe("low")
    expect(result.riskScore).toBe(0)
    expect(result.defaultProbability).toBe(0)
    expect(result.tenantId).toBe("tenant-1")
    expect(result.tenantName).toBe("Jean Locataire")
    expect(result.lotLabel).toBe("Apt 1")
    expect(result.recommendations).toContain("Aucune action nécessaire — locataire en règle")
  })

  it("returns medium risk for moderate late payments with some debt", () => {
    // currentDebt = 500, ratio = 500/800 = 0.625 -> 10 points (debt > 0, ratio < 1)
    // 4 late out of 12 = 0.33 -> 15 points (> 0.25)
    // avgDaysLate = 10 -> 5 points (> 5)
    // recent: last 3 are indices 9,10,11 — index 10 is late -> 0 points (recentLate < 2)
    // unpaid = 0 -> 0 points
    // Total = 30 -> medium (>= 20, < 45)
    const history = Array.from({ length: 12 }, (_, i) => {
      if (i === 2 || i === 5 || i === 8 || i === 10) return makePayment("late", 10)
      return makePayment("on_time")
    })

    const profile = buildProfile({
      paymentHistory: history,
      currentDebt: 500,
      latePaymentCount: 4,
      avgDaysLate: 10,
    })

    const result = calculateRiskScore(profile)

    expect(result.riskLevel).toBe("medium")
    expect(result.riskScore).toBeGreaterThanOrEqual(20)
    expect(result.riskScore).toBeLessThan(45)
  })

  it("returns high risk for frequent late payments with current debt", () => {
    // Debt: 900 / 800 = 1.125 ratio -> 20 points (debtRatio >= 1)
    // 4 late out of 12 = 0.33 -> 15 points (> 0.25)
    // avgDaysLate = 16 -> 12 points (> 15)
    // recent: last 3 = indices 9,10,11 — none late -> 0 points
    // unpaid = 0 -> 0 points
    // Total = 47 -> high (>= 45, < 70)
    const history = Array.from({ length: 12 }, (_, i) => {
      if (i === 1 || i === 3 || i === 5 || i === 7) return makePayment("late", 16)
      return makePayment("on_time")
    })

    const profile = buildProfile({
      paymentHistory: history,
      currentDebt: 900,
      latePaymentCount: 4,
      avgDaysLate: 16,
    })

    const result = calculateRiskScore(profile)

    expect(result.riskLevel).toBe("high")
    expect(result.riskScore).toBeGreaterThanOrEqual(45)
    expect(result.riskScore).toBeLessThan(70)
    expect(result.riskFactors.length).toBeGreaterThan(0)
  })

  it("returns critical risk for severe delinquency", () => {
    // Debt: 2500 / 800 = 3.125 -> 30 points (>= 3)
    // 10 late out of 12 = 0.83 -> 25 points (> 0.5)
    // avgDaysLate = 40 -> 20 points (> 30)
    // 3 recent late -> 15 points
    // 3 unpaid -> 10 points (min(10, 3*5)=10)
    // Total = 100 -> critical
    const history = Array.from({ length: 12 }, (_, i) => {
      if (i >= 9) return makePayment("unpaid", 999)
      if (i >= 2) return makePayment("late", 40)
      return makePayment("on_time")
    })

    const profile = buildProfile({
      paymentHistory: history,
      currentDebt: 2500,
      latePaymentCount: 10,
      avgDaysLate: 40,
    })

    const result = calculateRiskScore(profile)

    expect(result.riskLevel).toBe("critical")
    expect(result.riskScore).toBeGreaterThanOrEqual(70)
    expect(result.riskScore).toBeLessThanOrEqual(100)
    expect(result.recommendations.length).toBeGreaterThan(0)
  })

  it("clamps score to maximum 100", () => {
    // Overloaded scenario: all factors maxed
    const history = Array.from({ length: 12 }, () => makePayment("unpaid", 999))

    const profile = buildProfile({
      paymentHistory: history,
      currentDebt: 10000,
      latePaymentCount: 12,
      avgDaysLate: 999,
    })

    const result = calculateRiskScore(profile)
    expect(result.riskScore).toBeLessThanOrEqual(100)
  })

  it("defaultProbability is score/100 clamped to 0.95", () => {
    const history = Array.from({ length: 12 }, () => makePayment("unpaid", 999))

    const profile = buildProfile({
      paymentHistory: history,
      currentDebt: 10000,
      latePaymentCount: 12,
      avgDaysLate: 999,
    })

    const result = calculateRiskScore(profile)
    expect(result.defaultProbability).toBeLessThanOrEqual(0.95)
  })

  it("handles empty payment history", () => {
    const profile = buildProfile({
      paymentHistory: [],
      latePaymentCount: 0,
      avgDaysLate: 0,
    })

    const result = calculateRiskScore(profile)
    expect(result.riskLevel).toBe("low")
    expect(result.riskScore).toBe(0)
  })

  it("assigns points for unpaid invoices (factor 5)", () => {
    const history = [
      makePayment("unpaid", 999),
      makePayment("unpaid", 999),
      makePayment("on_time"),
    ]

    const profile = buildProfile({
      paymentHistory: history,
      latePaymentCount: 2,
      avgDaysLate: 999,
    })

    const result = calculateRiskScore(profile)
    // 2 unpaid -> 10 points from factor 5
    expect(result.riskFactors.some((f) => f.includes("impayée"))).toBe(true)
  })

  it("recommends plan d'apurement for 3 consecutive recent late payments", () => {
    const history = [
      ...Array.from({ length: 9 }, () => makePayment("on_time")),
      makePayment("late", 15),
      makePayment("late", 15),
      makePayment("late", 15),
    ]

    const profile = buildProfile({
      paymentHistory: history,
      latePaymentCount: 3,
      avgDaysLate: 15,
    })

    const result = calculateRiskScore(profile)
    expect(result.recommendations.some((r) => r.includes("plan d'apurement"))).toBe(true)
  })
})

/* ─── collectTenantPaymentData ───────────────────────────────────── */

describe("collectTenantPaymentData", () => {
  beforeEach(() => {
    mockCreate.mockReset()
  })

  it("queries active leases with invoices and returns payment profiles", async () => {
    const now = new Date()
    const dueDate = new Date(now.getFullYear(), now.getMonth() - 1, 5)
    const paidDate = new Date(dueDate)
    paidDate.setDate(paidDate.getDate() + 3)

    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 900,
        baseRentHT: 800,
        tenant: {
          id: "tenant-1",
          firstName: "Jean",
          lastName: "Dupont",
          companyName: null,
          entityType: "PERSONNE_PHYSIQUE",
        },
        lot: {
          id: "lot-1",
          number: "A1",
          description: "Appartement RDC",
        },
        invoices: [
          {
            id: "inv-1",
            issueDate: dueDate,
            dueDate,
            totalTTC: 900,
            payments: [
              { amount: 900, paidAt: paidDate },
            ],
          },
        ],
      },
    ] as never)

    const result = await collectTenantPaymentData("society-1")

    expect(result).toHaveLength(1)
    expect(result[0].tenantId).toBe("tenant-1")
    expect(result[0].tenantName).toBe("Jean Dupont")
    expect(result[0].lotLabel).toBe("Appartement RDC")
    expect(result[0].monthlyRent).toBe(900)
    expect(result[0].leaseStartDate).toBe("2023-01-01")
    expect(result[0].paymentHistory).toHaveLength(1)
  })

  it("handles company tenants (PERSONNE_MORALE)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-2",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-06-01"),
        currentRentHT: null,
        baseRentHT: 2000,
        tenant: {
          id: "tenant-2",
          firstName: null,
          lastName: null,
          companyName: "SARL Commerce",
          entityType: "PERSONNE_MORALE",
        },
        lot: {
          id: "lot-2",
          number: "B2",
          description: "",
        },
        invoices: [],
      },
    ] as never)

    const result = await collectTenantPaymentData("society-1")

    expect(result).toHaveLength(1)
    expect(result[0].tenantName).toBe("SARL Commerce")
    expect(result[0].lotLabel).toBe("B2") // falls back to number when description is empty
    expect(result[0].monthlyRent).toBe(2000) // uses baseRentHT when currentRentHT is null
    expect(result[0].paymentHistory).toHaveLength(0)
    expect(result[0].currentDebt).toBe(0)
  })

  it("calculates current debt from partially paid invoices", async () => {
    const dueDate = new Date("2024-02-05")
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-3",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 1000,
        baseRentHT: 1000,
        tenant: {
          id: "tenant-3",
          firstName: "Marie",
          lastName: "Test",
          companyName: null,
          entityType: "PERSONNE_PHYSIQUE",
        },
        lot: { id: "lot-3", number: "C3", description: "Studio" },
        invoices: [
          {
            id: "inv-2",
            issueDate: dueDate,
            dueDate,
            totalTTC: 1000,
            status: "PARTIELLEMENT_PAYE",
            invoiceType: "APPEL_LOYER",
            payments: [{ amount: 600, paidAt: new Date("2024-02-10") }],
          },
        ],
      },
    ] as never)

    const result = await collectTenantPaymentData("society-1")

    expect(result[0].currentDebt).toBe(400)
  })

  it("marque status='unpaid' pour une facture sans paiement (ligne 124)", async () => {
    const dueDate = new Date("2024-03-05")
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-u",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 800,
        baseRentHT: 800,
        tenant: { id: "t-u", firstName: "Pierre", lastName: "Martin", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
        lot: { id: "l-u", number: "U1", description: "" },
        invoices: [
          { id: "inv-u", issueDate: dueDate, dueDate, totalTTC: 800, status: "EN_ATTENTE", invoiceType: "APPEL_LOYER", payments: [] },
        ],
      },
    ] as never)
    const result = await collectTenantPaymentData("society-1")
    expect(result[0].paymentHistory[0].status).toBe("unpaid")
    expect(result[0].currentDebt).toBe(800)
  })

  it("utilise 'Société' si companyName est null pour PERSONNE_MORALE (B1 arm1 — ligne 105)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-pm",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 1000,
        baseRentHT: 1000,
        tenant: { id: "t-pm", firstName: null, lastName: null, companyName: null, entityType: "PERSONNE_MORALE" },
        lot: { id: "l-pm", number: "PM1", description: "" },
        invoices: [],
      },
    ] as never)
    const result = await collectTenantPaymentData("society-1")
    expect(result[0].tenantName).toBe("Société")
  })

  it("utilise chaines vides si firstName et lastName sont null pour PERSONNE_PHYSIQUE (B2/B3 arm1 — ligne 106)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-nn",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 800,
        baseRentHT: 800,
        tenant: { id: "t-nn", firstName: null, lastName: null, companyName: null, entityType: "PERSONNE_PHYSIQUE" },
        lot: { id: "l-nn", number: "NN1", description: "" },
        invoices: [],
      },
    ] as never)
    const result = await collectTenantPaymentData("society-1")
    expect(result[0].tenantName).toBe("")
  })

  it("utilise daysLate=0 si paidDate=null et totalPaid >= totalTTC (B9 arm1 — ligne 120)", async () => {
    const dueDate = new Date("2024-05-05")
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-dn",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 900,
        baseRentHT: 900,
        tenant: { id: "t-dn", firstName: "A", lastName: "B", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
        lot: { id: "l-dn", number: "DN1", description: "" },
        invoices: [
          {
            id: "inv-dn",
            issueDate: dueDate,
            dueDate,
            totalTTC: 0,   // totalPaid(0) >= totalTTC(0) → inner arm1 → daysLate=0
            payments: [],  // paidDate=null → outer condition false
          },
        ],
      },
    ] as never)
    const result = await collectTenantPaymentData("society-1")
    expect(result[0].paymentHistory[0].daysLate).toBe(0)
  })

  it("marque status='late' et calcule avgDaysLate pour paiement tardif (lignes 113, 126, 161)", async () => {
    const dueDate = new Date("2024-04-05")
    const paidAt1 = new Date("2024-04-07")
    const paidAt2 = new Date("2024-04-20")
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-l",
        societyId: "society-1",
        status: "EN_COURS",
        startDate: new Date("2023-01-01"),
        currentRentHT: 900,
        baseRentHT: 900,
        tenant: { id: "t-l", firstName: "Sophie", lastName: "Durand", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
        lot: { id: "l-l", number: "L1", description: "" },
        invoices: [
          {
            id: "inv-l",
            issueDate: dueDate,
            dueDate,
            totalTTC: 900,
            payments: [
              { amount: 500, paidAt: paidAt1 },
              { amount: 400, paidAt: paidAt2 },
            ],
          },
        ],
      },
    ] as never)
    const result = await collectTenantPaymentData("society-1")
    const payment = result[0].paymentHistory[0]
    expect(payment.status).toBe("late")
    expect(payment.daysLate).toBeGreaterThan(5)
    expect(result[0].latePaymentCount).toBe(1)
    expect(result[0].avgDaysLate).toBeGreaterThan(0)
  })
})

/* ─── predictWithAI ──────────────────────────────────────────────── */

describe("predictWithAI", () => {
  beforeEach(() => {
    mockCreate.mockReset()
  })

  it("inclut l'historique de paiement dans le prompt (ligne 285)", async () => {
    const aiResults = [{ riskScore: 20, riskLevel: "low", defaultProbability: 0.1, predictedDaysLate: 0, riskFactors: [], recommendations: [] }]
    mockCreate.mockResolvedValue(makeAnthropicResponse(aiResults))

    const profiles = [buildProfile({
      paymentHistory: [
        makePayment("late", 10),
        makePayment("unpaid"),
        makePayment("on_time"),
      ],
    })]
    const results = await predictWithAI(profiles)
    expect(results).toHaveLength(1)
    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain("retard")
    expect(prompt).toContain("impayé")
  })

  it("returns AI-enhanced predictions when API key is available", async () => {
    const aiResults: Partial<PredictionResult>[] = [
      {
        riskScore: 45,
        riskLevel: "high",
        defaultProbability: 0.42,
        predictedDaysLate: 12,
        riskFactors: ["Retards fréquents ces 3 derniers mois"],
        recommendations: ["Contacter le locataire"],
      },
    ]
    mockCreate.mockResolvedValue(makeAnthropicResponse(aiResults))

    const profiles = [buildProfile({ latePaymentCount: 3 })]
    const results = await predictWithAI(profiles)

    expect(results).toHaveLength(1)
    expect(results[0].riskScore).toBe(45)
    expect(results[0].riskLevel).toBe("high")
    expect(results[0].defaultProbability).toBe(0.42)
    expect(results[0].tenantId).toBe("tenant-1")
    expect(results[0].tenantName).toBe("Jean Locataire")
  })

  it("falls back to rule-based scoring when AI fails", async () => {
    mockCreate.mockRejectedValue(new Error("API error"))

    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)

    expect(results).toHaveLength(1)
    // Should produce rule-based result (no debt, no late payments = low risk)
    expect(results[0].riskLevel).toBe("low")
  })

  it("falls back to rule-based scoring when API key is missing", async () => {
    const envModule = await import("@/lib/env")
    const original = envModule.env.ANTHROPIC_API_KEY
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(envModule.env as any).ANTHROPIC_API_KEY = undefined

    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)

    expect(results).toHaveLength(1)
    expect(results[0].riskLevel).toBe("low")
    expect(mockCreate).not.toHaveBeenCalled()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(envModule.env as any).ANTHROPIC_API_KEY = original
  })

  it("returns empty array when given no profiles", async () => {
    const results = await predictWithAI([])

    expect(results).toEqual([])
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it("limite l'IA à 20 profils et évalue les suivants par les règles (A259)", async () => {
    const profiles = Array.from({ length: 25 }, (_, i) =>
      buildProfile({ tenantId: `tenant-${i}` })
    )

    const aiResults = Array.from({ length: 20 }, () => ({
      riskScore: 10,
      riskLevel: "low",
      defaultProbability: 0.1,
      predictedDaysLate: 0,
      riskFactors: [],
      recommendations: [],
    }))
    mockCreate.mockResolvedValue(makeAnthropicResponse(aiResults))

    const results = await predictWithAI(profiles)

    // 20 profils envoyés à l'IA, les 5 autres évalués par les règles (A259) : aucun n'est perdu.
    expect(mockCreate).toHaveBeenCalledTimes(1)
    expect(results).toHaveLength(25)
    expect(results.filter((r) => r.source === "ia")).toHaveLength(20)
    expect(results.filter((r) => r.source === "regles")).toHaveLength(5)
  })

  it("uses rule-based fallback for individual profiles when AI result is missing", async () => {
    // AI returns only 1 result for 2 profiles
    const aiResults = [
      {
        riskScore: 55,
        riskLevel: "high",
        defaultProbability: 0.55,
        predictedDaysLate: 15,
        riskFactors: ["Analyse IA"],
        recommendations: ["Action IA"],
      },
    ]
    mockCreate.mockResolvedValue(makeAnthropicResponse(aiResults))

    const profiles = [
      buildProfile({ tenantId: "tenant-1" }),
      buildProfile({ tenantId: "tenant-2" }),
    ]

    const results = await predictWithAI(profiles)

    expect(results).toHaveLength(2)
    // First profile uses AI result
    expect(results[0].riskScore).toBe(55)
    // Second profile falls back to rule-based
    expect(results[1].tenantId).toBe("tenant-2")
    expect(results[1].riskLevel).toBe("low") // default rule-based for clean profile
  })

  it("validates AI response fields and falls back to rule-based for invalid values", async () => {
    const aiResults = [
      {
        riskScore: "not a number",
        riskLevel: "invalid_level",
        defaultProbability: "nope",
        predictedDaysLate: "bad",
        riskFactors: "not an array",
        recommendations: null,
      },
    ]
    mockCreate.mockResolvedValue(makeAnthropicResponse(aiResults))

    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)

    expect(results).toHaveLength(1)
    // All fields should fall back to rule-based values
    const result = results[0]
    expect(typeof result.riskScore).toBe("number")
    expect(["low", "medium", "high", "critical"]).toContain(result.riskLevel)
    expect(typeof result.defaultProbability).toBe("number")
    expect(Array.isArray(result.riskFactors)).toBe(true)
    expect(Array.isArray(result.recommendations)).toBe(true)
  })

  it("utilise '[]' si le contenu de la réponse ne contient pas de bloc texte (B42 arm1 — ligne 334)", async () => {
    mockCreate.mockResolvedValue({ content: [], usage: {} })
    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)
    expect(results).toHaveLength(1)
    expect(results[0].riskLevel).toBe("low")
  })

  it("utilise '[]' si le texte ne contient pas de tableau JSON (B43 arm1 — ligne 336)", async () => {
    mockCreate.mockResolvedValue({ content: [{ type: "text", text: "Analyse sans tableau" }], usage: {} })
    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)
    expect(results).toHaveLength(1)
    expect(results[0].riskLevel).toBe("low")
  })

  it("utilise '' si riskLevel est null dans la réponse IA (B47 arm1 — ligne 349)", async () => {
    mockCreate.mockResolvedValue(makeAnthropicResponse([{ riskScore: 10, riskLevel: null, defaultProbability: 0.1, predictedDaysLate: 0, riskFactors: [], recommendations: [] }]))
    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)
    expect(results).toHaveLength(1)
    expect(["low", "medium", "high", "critical"]).toContain(results[0].riskLevel)
  })

  it("log l'erreur comme String si l'erreur n'est pas une instance d'Error (B52 arm1 — ligne 369)", async () => {
    mockCreate.mockRejectedValue("string error non-Error")
    const profiles = [buildProfile()]
    const results = await predictWithAI(profiles)
    expect(results).toHaveLength(1)
    expect(results[0].riskLevel).toBe("low")
  })
})

/* ─── Audit A257-A260 (16/12/2026) ───────────────────────────────── */

const DAY_MS = 86_400_000

type InvoiceFixture = {
  totalTTC: number
  dueInDays: number
  status?: string
  invoiceType?: string
  payments?: Array<{ amount: number; atDays: number }>
  creditNotes?: Array<{ totalTTC: number; atDays: number; status?: string }>
}

function invoiceFixture(now: Date, f: InvoiceFixture, index = 0) {
  const at = (days: number) => new Date(now.getTime() + days * DAY_MS)
  return {
    id: `inv-${index}`,
    issueDate: at(f.dueInDays - 5),
    dueDate: at(f.dueInDays),
    totalTTC: f.totalTTC,
    status: f.status ?? "EN_ATTENTE",
    invoiceType: f.invoiceType ?? "APPEL_LOYER",
    isThirdPartyManaged: false,
    expectedNetAmount: null,
    payments: (f.payments ?? []).map((p) => ({ amount: p.amount, paidAt: at(p.atDays) })),
    creditNotes: (f.creditNotes ?? []).map((cn) => ({
      totalTTC: cn.totalTTC,
      status: cn.status ?? "VALIDEE",
      invoiceType: "AVOIR",
      issueDate: at(cn.atDays),
    })),
  }
}

function leaseFixture(now: Date, id: string, tenantId: string, invoices: InvoiceFixture[], lotNumber = "A1") {
  return {
    id,
    societyId: "society-1",
    status: "EN_COURS",
    startDate: new Date("2023-01-01"),
    currentRentHT: 900,
    baseRentHT: 900,
    paymentFrequency: "MENSUEL",
    tenant: { id: tenantId, firstName: "Jean", lastName: "Dupont", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
    lot: { id: `lot-${id}`, number: lotNumber, description: "" },
    invoices: invoices.map((f, i) => invoiceFixture(now, f, i)),
  }
}

describe("collectTenantPaymentData — échéance, règlements partiels et avoirs (A257, A258)", () => {
  const now = new Date()

  it("A257 : une facture non réglée et non échue n'est ni impayée ni en retard", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [{ totalTTC: 900, dueInDays: 10 }]),
    ] as never)
    const [profile] = await collectTenantPaymentData("society-1", now)
    expect(profile.paymentHistory.some((p) => p.status === "unpaid" || p.daysLate >= 999)).toBe(false)
    expect(profile.latePaymentCount).toBe(0)
    expect(profile.currentDebt).toBe(0)
  })

  it("A257 : le retard d'une facture échue non réglée court de l'échéance à aujourd'hui", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [{ totalTTC: 900, dueInDays: -12 }]),
    ] as never)
    const [profile] = await collectTenantPaymentData("society-1", now)
    expect(profile.paymentHistory[0]).toMatchObject({ status: "unpaid", daysLate: 12, paidDate: null })
    expect(profile.currentDebt).toBe(900)
    expect(profile.avgDaysLate).toBe(12)
  })

  it("A258 : 10 € réglés avant l'échéance ne rendent pas « payée à temps » une facture échue de 900 €", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [
        { totalTTC: 900, dueInDays: -20, status: "PARTIELLEMENT_PAYE", payments: [{ amount: 10, atDays: -25 }] },
      ]),
    ] as never)
    const [profile] = await collectTenantPaymentData("society-1", now)
    expect(profile.paymentHistory[0]).toMatchObject({ status: "unpaid", daysLate: 20, paidDate: null })
    expect(profile.currentDebt).toBe(890)
    expect(profile.latePaymentCount).toBe(1)
  })

  it("A258 : une facture entièrement compensée par un avoir n'est pas une dette", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [
        { totalTTC: 900, dueInDays: -30, creditNotes: [{ totalTTC: -900, atDays: -32 }] },
      ]),
    ] as never)
    const [profile] = await collectTenantPaymentData("society-1", now)
    expect(profile.currentDebt).toBe(0)
    expect(profile.paymentHistory[0]).toMatchObject({ status: "on_time", daysLate: 0 })
    expect(profile.latePaymentCount).toBe(0)
  })

  it("A258 : un avoir brouillon ne compte pas", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [
        { totalTTC: 900, dueInDays: -30, creditNotes: [{ totalTTC: -900, atDays: -32, status: "BROUILLON" }] },
      ]),
    ] as never)
    const [profile] = await collectTenantPaymentData("society-1", now)
    expect(profile.currentDebt).toBe(900)
  })

  it("A258 : la date de règlement complet est celle où le cumul règlements + avoirs couvre le montant", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [
        {
          totalTTC: 900,
          dueInDays: -60,
          status: "PAYE",
          payments: [{ amount: 400, atDays: -61 }, { amount: 300, atDays: -50 }, { amount: 50, atDays: -10 }],
          creditNotes: [{ totalTTC: -200, atDays: -45 }],
        },
      ]),
    ] as never)
    const [profile] = await collectTenantPaymentData("society-1", now)
    // 400 + 300 + 200 (avoir) = 900 au jour -45 : 15 jours de retard (le règlement de 50 € est un trop-perçu).
    expect(profile.paymentHistory[0]).toMatchObject({ status: "late", daysLate: 15 })
    expect(profile.currentDebt).toBe(0)
  })

  it("A260 : un locataire à deux baux donne un seul profil", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFixture(now, "lease-1", "tenant-1", [{ totalTTC: 900, dueInDays: -12 }], "A1"),
      leaseFixture(now, "lease-2", "tenant-1", [{ totalTTC: 100, dueInDays: -3 }], "P1"),
      leaseFixture(now, "lease-3", "tenant-2", [], "B1"),
    ] as never)
    const profiles = await collectTenantPaymentData("society-1", now)
    expect(profiles).toHaveLength(2)
    const first = profiles.find((p) => p.tenantId === "tenant-1")!
    expect(first.leaseIds).toEqual(["lease-1", "lease-2"])
    expect(first.lotLabel).toBe("A1, P1")
    expect(first.monthlyRent).toBe(1800)
    expect(first.currentDebt).toBe(1000)
    expect(first.paymentHistory).toHaveLength(2)
  })

  it("filtre les baux et locataires supprimés", async () => {
    prismaMock.lease.findMany.mockResolvedValue([] as never)
    await collectTenantPaymentData("society-1", now)
    const where = prismaMock.lease.findMany.mock.calls[0][0]?.where as Record<string, unknown>
    expect(where).toMatchObject({ societyId: "society-1", status: "EN_COURS", deletedAt: null, tenant: { deletedAt: null } })
  })
})

describe("predictWithAI — profils au-delà de la limite (A259)", () => {
  beforeEach(() => {
    mockCreate.mockReset()
  })

  const aiResult = { riskScore: 77, riskLevel: "critical", defaultProbability: 0.7, predictedDaysLate: 30, riskFactors: ["IA"], recommendations: ["IA"] }

  it("envoie à l'IA les 20 profils les plus exposés et évalue les autres par les règles, avec leur origine", async () => {
    const profiles = Array.from({ length: 25 }, (_, i) =>
      buildProfile({ tenantId: `tenant-${i}`, tenantName: `Nom-Locataire-${i}`, currentDebt: i * 100 })
    )
    mockCreate.mockResolvedValue(makeAnthropicResponse(Array.from({ length: 20 }, () => aiResult)))

    const results = await predictWithAI(profiles)

    expect(results).toHaveLength(25)
    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    // Les 20 plus exposés partent (reste dû 2 400 € présent, 400 € absent)…
    expect(prompt).toContain("Reste dû échu: 2400 €")
    expect(prompt).not.toContain("Reste dû échu: 400 €")
    // …pseudonymisés : ni nom ni lot (revue de sécurité du 20/12/2026).
    for (const p of profiles) {
      expect(prompt).not.toContain(p.tenantName)
      expect(prompt).not.toContain(p.lotLabel)
    }
    const byTenant = new Map(results.map((r) => [r.tenantId, r]))
    for (let i = 5; i < 25; i++) expect(byTenant.get(`tenant-${i}`)?.source).toBe("ia")
    for (let i = 0; i < 5; i++) expect(byTenant.get(`tenant-${i}`)?.source).toBe("regles")
  })

  it("marque toutes les prédictions « règles » si l'IA échoue", async () => {
    mockCreate.mockRejectedValue(new Error("panne"))
    const results = await predictWithAI([buildProfile()])
    expect(results[0].source).toBe("regles")
  })
})

describe("collectTenantPaymentData — transfert de bail (A277)", () => {
  // Facture de mars de 900 € échue le 5 mars au nom de A, bail transféré à B en avril,
  // analyse au 1er mai : 57 jours de retard et 900 € dus... par A, pas par B.
  const now = new Date(Date.UTC(2026, 4, 1, 12))
  const dueDate = new Date(Date.UTC(2026, 2, 5, 12))
  const tenantA = { id: "tenant-A", firstName: "Alice", lastName: "Cédante", companyName: null, entityType: "PERSONNE_PHYSIQUE" }

  function transferredLease(invoices: Array<Record<string, unknown>>) {
    return {
      id: "lease-1",
      societyId: "society-1",
      status: "EN_COURS",
      startDate: new Date("2025-01-01"),
      currentRentHT: 900,
      baseRentHT: 900,
      paymentFrequency: "MENSUEL",
      tenant: { id: "tenant-B", firstName: "Bruno", lastName: "Successeur", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
      lot: { id: "lot-1", number: "A1", description: "" },
      invoices,
    }
  }
  const marchInvoice = {
    id: "inv-mars",
    tenantId: "tenant-A",
    tenant: tenantA,
    issueDate: new Date(Date.UTC(2026, 2, 1, 12)),
    dueDate,
    totalTTC: 900,
    status: "EN_ATTENTE",
    invoiceType: "APPEL_LOYER",
    isThirdPartyManaged: false,
    expectedNetAmount: null,
    payments: [],
    creditNotes: [],
  }

  it("le successeur n'hérite ni du solde ni du retard du cédant", async () => {
    prismaMock.lease.findMany.mockResolvedValue([transferredLease([marchInvoice])] as never)
    const profiles = await collectTenantPaymentData("society-1", now)

    const successor = profiles.find((p) => p.tenantId === "tenant-B")!
    expect(successor.currentDebt).toBe(0)
    expect(successor.paymentHistory).toHaveLength(0)
    expect(successor.latePaymentCount).toBe(0)
    expect(successor.formerTenant).toBeUndefined()
    expect(successor.monthlyRent).toBe(900)

    const former = profiles.find((p) => p.tenantId === "tenant-A")!
    expect(former.formerTenant).toBe(true)
    expect(former.tenantName).toBe("Alice Cédante (ancien titulaire)")
    expect(former.currentDebt).toBe(900)
    expect(former.paymentHistory[0]).toMatchObject({ status: "unpaid", daysLate: 57 })
    expect(former.leaseIds).toEqual(["lease-1"])
  })

  it("les factures émises au nom du successeur après le transfert restent les siennes", async () => {
    const mayInvoice = { ...marchInvoice, id: "inv-avril", tenantId: "tenant-B", tenant: null, dueDate: new Date(Date.UTC(2026, 3, 5, 12)), issueDate: new Date(Date.UTC(2026, 3, 1, 12)) }
    prismaMock.lease.findMany.mockResolvedValue([transferredLease([mayInvoice])] as never)
    const profiles = await collectTenantPaymentData("society-1", now)
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({ tenantId: "tenant-B", currentDebt: 900 })
  })

  it("un ancien titulaire sans dette ni incident n'apparaît pas", async () => {
    const paid = { ...marchInvoice, status: "PAYE", payments: [{ amount: 900, paidAt: new Date(Date.UTC(2026, 2, 4, 12)) }] }
    prismaMock.lease.findMany.mockResolvedValue([transferredLease([paid])] as never)
    const profiles = await collectTenantPaymentData("society-1", now)
    expect(profiles.map((p) => p.tenantId)).toEqual(["tenant-B"])
  })

  it("la dette d'un cédant qui a un autre bail en cours rejoint son profil courant", async () => {
    const otherLease = { ...transferredLease([]), id: "lease-2", tenant: tenantA, lot: { id: "lot-2", number: "B2", description: "" } }
    prismaMock.lease.findMany.mockResolvedValue([transferredLease([marchInvoice]), otherLease] as never)
    const profiles = await collectTenantPaymentData("society-1", now)
    const a = profiles.find((p) => p.tenantId === "tenant-A")!
    expect(a.formerTenant).toBeUndefined()
    expect(a.leaseIds).toEqual(["lease-2"])
    expect(a.currentDebt).toBe(900)
    expect(profiles.find((p) => p.tenantId === "tenant-B")!.currentDebt).toBe(0)
  })
})
