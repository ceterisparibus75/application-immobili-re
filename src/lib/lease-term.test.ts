import { describe, it, expect } from "vitest"
import { getLeaseTermStatus } from "./lease-term"

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)
const now = d("2026-12-14")

describe("getLeaseTermStatus", () => {
  it("terme non atteint : en cours, rien à signaler", () => {
    const r = getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "HABITATION", status: "EN_COURS", startDate: d("2025-01-01"), endDate: d("2028-01-01"), durationMonths: 36 }, now)
    expect(r.regime).toBe("EN_COURS")
    expect(r.shortLabel).toBeNull()
  })
  it("habitation vide échue sans congé : reconduite pour la durée du bail", () => {
    const r = getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "HABITATION", status: "EN_COURS", startDate: d("2020-01-01"), endDate: d("2023-01-01"), durationMonths: 36 }, now)
    expect(r.regime).toBe("RECONDUCTION")
    expect(r.isRunning).toBe(true)
    expect(r.renewals).toBe(2)
    expect(r.currentTermEnd).toEqual(d("2029-01-01"))
    expect(r.shortLabel).toBe("Reconduit tacitement")
  })
  it("meublé : reconduit d'un an", () => {
    const r = getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "MEUBLE", status: "EN_COURS", startDate: d("2025-01-01"), endDate: d("2026-01-01"), durationMonths: 12 }, now)
    expect(r.currentTermEnd).toEqual(d("2027-01-01"))
  })
  it("commercial : tacite prolongation à durée indéterminée", () => {
    const r = getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "COMMERCIAL_369", status: "EN_COURS", startDate: d("2015-01-01"), endDate: d("2024-01-01"), durationMonths: 108 }, now)
    expect(r.regime).toBe("PROLONGATION")
    expect(r.currentTermEnd).toBeNull()
    expect(r.detail).toContain("L145-9")
  })
  it("dérogatoire : requalification après un mois de maintien dans les lieux", () => {
    expect(getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "DEROGATOIRE", status: "EN_COURS", startDate: d("2023-01-01"), endDate: d("2026-11-30"), durationMonths: 36 }, now).regime).toBe("ECHU")
    expect(getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "DEROGATOIRE", status: "EN_COURS", startDate: d("2023-01-01"), endDate: d("2026-10-01"), durationMonths: 36 }, now).regime).toBe("REQUALIFICATION")
  })
  it("bail mobilité échu : non reconductible", () => {
    const r = getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "MOBILITE", status: "EN_COURS", startDate: d("2026-01-01"), endDate: d("2026-10-01"), durationMonths: 9 }, now)
    expect(r.regime).toBe("ECHU")
    expect(r.shortLabel).toBe("Échu")
  })
  it("bail résilié ou locataire sorti : terminé", () => {
    expect(getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "HABITATION", status: "RESILIE", startDate: d("2020-01-01"), endDate: d("2023-01-01") }, now).isRunning).toBe(false)
    expect(getLeaseTermStatus({ naturalPersonLessor: true, isFurnished: null, leaseType: "HABITATION", status: "EN_COURS", startDate: d("2020-01-01"), endDate: d("2023-01-01"), exitDate: d("2022-06-01") }, now).regime).toBe("TERMINE")
  })
})
