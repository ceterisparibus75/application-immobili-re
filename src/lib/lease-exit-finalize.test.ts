import { describe, it, expect } from "vitest"
import { prismaMock } from "@/test/mocks/prisma"
import { finalizeDueScheduledExits, isScheduledExit } from "./lease-exit-finalize"

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

describe("isScheduledExit (A77)", () => {
  const now = new Date("2026-12-15T10:00:00.000Z")
  it("une sortie future est programmée, une sortie du jour ou passée ne l'est pas", () => {
    expect(isScheduledExit(d("2027-03-20"), now)).toBe(true)
    expect(isScheduledExit(d("2026-12-16"), now)).toBe(true)
    expect(isScheduledExit(d("2026-12-15"), now)).toBe(false)
    expect(isScheduledExit(d("2026-12-01"), now)).toBe(false)
  })
  it("raisonne en jour Europe/Paris (23 h 30 UTC = lendemain à Paris)", () => {
    expect(isScheduledExit(d("2026-12-16"), new Date("2026-12-15T23:30:00.000Z"))).toBe(false)
  })
})

describe("finalizeDueScheduledExits (A77)", () => {
  it("résilie le jour de la sortie : bail résilié, lots libérés, historique clos", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", societyId: "society-1", exitDate: d("2027-03-20"), leaseLots: [{ lotId: "lot-1" }] },
    ] as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)

    const r = await finalizeDueScheduledExits(new Date("2027-03-20T06:00:00.000Z"))

    expect(r).toEqual({ finalized: 1, errors: [] })
    const where = prismaMock.lease.findMany.mock.calls[0][0]?.where
    expect(where).toMatchObject({
      status: { not: "RESILIE" },
      exitDate: { not: null, lte: d("2027-03-20") },
      legalEvents: { some: { type: "AUTRE", title: "Sortie du locataire" } },
    })
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: "lease-1", societyId: "society-1", status: { not: "RESILIE" } },
      data: { status: "RESILIE", exitDate: d("2027-03-20") },
    })
    expect(prismaMock.lot.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["lot-1"] }, building: { societyId: "society-1" } },
      data: { status: "VACANT", currentRent: null },
    })
    expect(prismaMock.leaseTenantHistory.updateMany).toHaveBeenCalledWith({
      where: { societyId: "society-1", leaseId: "lease-1", endDate: null },
      data: { endDate: d("2027-03-20") },
    })
  })

  it("ne compte pas un bail résilié entre-temps", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", societyId: "society-1", exitDate: d("2027-03-20"), leaseLots: [] },
    ] as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 0 } as never)
    const r = await finalizeDueScheduledExits(new Date("2027-03-21T06:00:00.000Z"))
    expect(r.finalized).toBe(0)
    expect(prismaMock.lot.updateMany).not.toHaveBeenCalled()
  })
})
