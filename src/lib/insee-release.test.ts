import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { getApplicableIndexYear } from "@/actions/rent-revision-shared";
import {
  getEstimatedReleaseDate,
  getIndexReleaseInfo,
  getPublicationLagDays,
  isIndexReleasedAt,
  toParisDayKey,
} from "./insee-release";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

describe("isIndexReleasedAt", () => {
  it("utilise releasedAt quand elle est connue (jour de parution inclus, jours Europe/Paris)", () => {
    const index = { indexType: "ILC", year: 2026, quarter: 3, releasedAt: new Date("2026-12-29T00:00:00Z") };
    // Paru plus tard que le délai forfaitaire (≈ 19/12) : non paru le 23/12
    expect(isIndexReleasedAt(index, d(2026, 12, 23))).toBe(false);
    expect(isIndexReleasedAt(index, new Date("2026-12-28T22:59:00Z"))).toBe(false); // 23:59 Paris le 28
    expect(isIndexReleasedAt(index, new Date("2026-12-28T23:00:00Z"))).toBe(true); // 00:00 Paris le 29
    expect(isIndexReleasedAt(index, d(2027, 1, 2))).toBe(true);
  });

  it("parution plus précoce que le forfait : prise en compte", () => {
    const index = { indexType: "IRL", year: 2026, quarter: 3, releasedAt: new Date("2026-10-15T00:00:00Z") };
    expect(isIndexReleasedAt(index, new Date("2026-10-15T10:00:00Z"))).toBe(true);
    expect(isIndexReleasedAt({ ...index, releasedAt: null }, new Date("2026-10-15T10:00:00Z"))).toBe(false);
  });

  it("sans releasedAt : délai forfaitaire, cohérent avec getApplicableIndexYear", () => {
    const cases: Array<[string, number, Date]> = [
      ["ILC", 3, d(2026, 12, 23)],
      ["ILC", 3, d(2026, 12, 1)],
      ["IRL", 3, d(2026, 1, 19)],
      ["IRL", 2, d(2026, 12, 5)],
      ["ILAT", 4, d(2026, 6, 1)],
    ];
    for (const [indexType, quarter, date] of cases) {
      const year = getApplicableIndexYear(indexType, quarter, date);
      expect(isIndexReleasedAt({ indexType, year, quarter }, date)).toBe(true);
      expect(isIndexReleasedAt({ indexType, year: year + 1, quarter }, date)).toBe(false);
    }
  });
});

describe("délais forfaitaires", () => {
  it("20 j IRL, 80 j ILC/ILAT/ICC, 80 j par défaut", () => {
    expect(getPublicationLagDays("IRL")).toBe(20);
    expect(getPublicationLagDays("ICC")).toBe(80);
    expect(getPublicationLagDays("AUTRE")).toBe(80);
    expect(toParisDayKey(getEstimatedReleaseDate("IRL", 2026, 3))).toBe("2026-10-20");
  });
});

describe("getIndexReleaseInfo", () => {
  it("source observed quand releasedAt est connue", async () => {
    const releasedAt = new Date("2026-10-15T00:00:00Z");
    prismaMock.inseeIndex.findUnique.mockResolvedValue({ value: 148.06, releasedAt, valueChangedAt: null } as never);

    const info = await getIndexReleaseInfo("IRL", 3, 2026);

    expect(prismaMock.inseeIndex.findUnique).toHaveBeenCalledWith({
      where: { indexType_year_quarter: { indexType: "IRL", year: 2026, quarter: 3 } },
      select: { value: true, releasedAt: true, valueChangedAt: true },
    });
    expect(info).toMatchObject({ known: true, value: 148.06, releasedAt, effectiveReleaseAt: releasedAt, source: "observed" });
    expect(isIndexReleasedAt(info, new Date("2026-10-16T08:00:00Z"))).toBe(true);
  });

  it("source estimated si absente ou sans releasedAt", async () => {
    prismaMock.inseeIndex.findUnique.mockResolvedValue(null as never);
    const info = await getIndexReleaseInfo("ILC", 3, 2026);
    expect(info).toMatchObject({ known: false, value: null, releasedAt: null, source: "estimated" });
    expect(info.effectiveReleaseAt).toEqual(getEstimatedReleaseDate("ILC", 2026, 3));
  });
});
