import { getDefaultPermissions, type Module, type ModulePermissions } from "@/lib/permissions-shared"
import { vi } from "vitest"
import type { Session } from "next-auth"
import { auth } from "@/lib/auth"
import { prismaMock } from "./mocks/prisma"
import { buildMembership } from "./factories"
import { UserRole } from "@/generated/prisma/client"

export function mockAuthSession(
  role: UserRole = UserRole.GESTIONNAIRE,
  societyId = "society-1",
  additional?: Partial<ModulePermissions>
) {
  const session: Session = {
    user: { id: "user-1", email: "test@example.com", name: "Test User" },
    expires: new Date(Date.now() + 86400000).toISOString(),
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(auth as any).mockResolvedValue(session)
  // Les scénarios métier peuvent accorder un droit précis sans modifier le rôle testé.
  const permissions = additional ? getDefaultPermissions(role) : undefined
  if (permissions && additional) {
    for (const moduleName of Object.keys(additional) as Module[]) {
      permissions[moduleName] = [...new Set([...permissions[moduleName], ...(additional[moduleName] ?? [])])]
    }
  }
  prismaMock.userSociety.findUnique.mockResolvedValue(
    buildMembership(role, { societyId, ...(permissions && { modulePermissions: permissions }) })
  )
  // Mock active subscription so checkSubscriptionActive() passes
  prismaMock.subscription.findUnique.mockResolvedValue({
    id: "sub-1",
    societyId,
    plan: "PRO",
    status: "ACTIVE",
    stripeCustomerId: "cus_test",
    stripeSubscriptionId: "sub_test",
    stripePriceId: "price_test",
    currentPeriodStart: new Date(),
    currentPeriodEnd: new Date(Date.now() + 30 * 86400000),
    trialEnd: null,
    cancelAt: null,
    canceledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never)
}

export function mockUnauthenticated() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(auth as any).mockResolvedValue(null)
}
