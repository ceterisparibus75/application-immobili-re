import { describe, expect, it } from "vitest";
import { defaultProvisionStartDate } from "./charge-provision-defaults";

describe("defaultProvisionStartDate", () => {
  const now = new Date("2026-03-31T09:30:00Z");

  it("première provision d'un bail commencé le 10/01/2023 et saisi le 31/03/2026 : effet au 10/01/2023, pas au jour de la saisie", () => {
    expect(
      defaultProvisionStartDate({ leaseStartDate: new Date("2023-01-10T00:00:00Z"), existingProvisionCount: 0, now })
    ).toBe("2023-01-10");
  });

  it("accepte la date de début sérialisée en texte", () => {
    expect(defaultProvisionStartDate({ leaseStartDate: "2014-08-01T00:00:00.000Z", existingProvisionCount: 0, now })).toBe(
      "2014-08-01"
    );
  });

  it("provision supplémentaire : date du jour", () => {
    expect(
      defaultProvisionStartDate({ leaseStartDate: new Date("2023-01-10T00:00:00Z"), existingProvisionCount: 1, now })
    ).toBe("2026-03-31");
  });

  it("date du jour en jour civil de Paris (23 h 30 UTC le 31/03 = 1er avril à Paris)", () => {
    expect(
      defaultProvisionStartDate({
        leaseStartDate: new Date("2023-01-10T00:00:00Z"),
        existingProvisionCount: 2,
        now: new Date("2026-03-31T23:30:00Z"),
      })
    ).toBe("2026-04-01");
  });

  it("date de début illisible : repli sur la date du jour", () => {
    expect(defaultProvisionStartDate({ leaseStartDate: "invalide", existingProvisionCount: 0, now })).toBe("2026-03-31");
  });
});
