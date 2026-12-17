import { describe, it, expect } from "vitest"
import { isProofToVerify } from "./email-delivery-proof-to-verify"

describe("isProofToVerify (relecture R14)", () => {
  const now = new Date("2026-12-17T12:00:00Z")
  it("SENDING depuis plus de 24 h : à vérifier", () => {
    expect(isProofToVerify({ status: "SENDING", createdAt: new Date("2026-12-16T11:00:00Z") }, now)).toBe(true)
  })
  it("SENDING depuis moins de 24 h, ou autre statut : non", () => {
    expect(isProofToVerify({ status: "SENDING", createdAt: new Date("2026-12-16T13:00:00Z") }, now)).toBe(false)
    expect(isProofToVerify({ status: "SENT", createdAt: new Date("2026-12-10T13:00:00Z") }, now)).toBe(false)
    expect(isProofToVerify({ status: "FAILED", createdAt: new Date("2026-12-10T13:00:00Z") }, now)).toBe(false)
  })
})
