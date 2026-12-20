import { vi } from "vitest"
import "@testing-library/jest-dom/vitest"
import { prismaMock } from "./mocks/prisma"

process.env.ENCRYPTION_KEY = Buffer.alloc(32).toString("base64")
process.env.DATABASE_URL = "postgresql://test"
process.env.AUTH_SECRET = "test-secret"

// Polyfill localStorage/sessionStorage — jsdom 29 + Node 24+ ne fournit pas
// systématiquement ces APIs. Les tests de composants
// onboarding-wizard, widget-configurator, global-search) en ont besoin.
function createStorage(): Storage {
  const store: Record<string, string> = {}
  return {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value)
    },
    removeItem: (key: string) => {
      delete store[key]
    },
    clear: () => {
      for (const k of Object.keys(store)) delete store[k]
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length
    },
  }
}

if (typeof globalThis.localStorage === "undefined") {
  Object.defineProperty(globalThis, "localStorage", {
    value: createStorage(),
    configurable: true,
    writable: true,
  })
}
if (typeof globalThis.sessionStorage === "undefined") {
  Object.defineProperty(globalThis, "sessionStorage", {
    value: createStorage(),
    configurable: true,
    writable: true,
  })
}

// IMPORTANT: auth() est exporte depuis @/lib/auth, pas depuis next-auth
vi.mock("@/lib/auth", () => ({ auth: vi.fn().mockResolvedValue(null) }))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/prisma-tenant", () => ({
  createTenantPrisma: vi.fn().mockReturnValue(prismaMock),
}))
// Interrupteur IA par société (20/12/2026) — activé par défaut en test ; son propre
// comportement est testé dans src/lib/society-ai.test.ts (vi.unmock).
vi.mock("@/lib/society-ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/society-ai")>()),
  isSocietyAiEnabled: vi.fn().mockResolvedValue(true),
}))
// Mock plan-limits — toujours autoriser en test
vi.mock("@/lib/plan-limits", () => ({
  checkSubscriptionActive: vi.fn().mockResolvedValue({ active: true }),
  checkLotLimit: vi.fn().mockResolvedValue({ allowed: true }),
  lotEndOfPeriodWarning: vi.fn().mockResolvedValue(null),
  userEndOfPeriodWarning: vi.fn().mockResolvedValue(null),
  getLotQuota: vi.fn().mockResolvedValue({ limited: false }),
  checkUserLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getUserSeatLimit: vi.fn().mockResolvedValue({ limited: false }),
  checkSocietyLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getSocietyPlan: vi.fn().mockResolvedValue("PRO"),
  isSocietyBillingExempt: vi.fn().mockResolvedValue(false),
  checkApiAccess: vi.fn().mockResolvedValue({ allowed: true }),
  // Abonnements (modèle « un abonnement par propriétaire », 16/12/2026) : aucune conséquence bloquante.
  getEffectivePlan: vi.fn().mockResolvedValue("STARTER"),
  checkUsageFitsPlan: vi.fn().mockResolvedValue({ allowed: true }),
  computePlanChangeImpact: vi.fn().mockResolvedValue({ blocked: false, messages: [], readOnlySocieties: [], otherReadOnlyCount: 0 }),
  computeNewSubscriptionImpact: vi.fn().mockResolvedValue({ blocked: false, messages: [], readOnlySocieties: [], otherReadOnlyCount: 0 }),
  computeClaimImpact: vi.fn().mockResolvedValue({ allowed: true, covered: true }),
  willSocietyBeBillingExempt: vi.fn().mockResolvedValue(false),
}))

// next/font/google n'est exécutable qu'à la compilation Next (SWC) : sous Vitest, chaque
// police renvoie des noms de classe vides (ex. Playfair_Display de <SiteVitrine>).
vi.mock("next/font/google", () => {
  const police = () => ({ className: "", variable: "", style: { fontFamily: "serif" } })
  return { Playfair_Display: police, Inter: police, JetBrains_Mono: police }
})
