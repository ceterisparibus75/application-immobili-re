import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { rotateRentStepsForRevision } from "./rent-revision-shared";
import { computeRentForPeriod } from "@/lib/rent-period";

type Step = {
  id: string;
  leaseId: string;
  label: string;
  startDate: Date;
  endDate: Date | null;
  rentHT: number;
  position: number;
};

function step(id: string, start: Date, end: Date | null, rentHT: number, position: number): Step {
  return { id, leaseId: "lease-1", label: id, startDate: start, endDate: end, rentHT, position };
}

/** Rejoue les appels update/create du mock sur une copie des paliers. */
function applyCalls(initial: Step[]): Step[] {
  const steps = initial.map((s) => ({ ...s }));
  for (const [arg] of prismaMock.leaseRentStep.update.mock.calls) {
    const { where, data } = arg as unknown as { where: { id: string }; data: Partial<Step> };
    const s = steps.find((x) => x.id === where.id)!;
    Object.assign(s, data);
  }
  for (const [arg] of prismaMock.leaseRentStep.create.mock.calls) {
    const { data } = arg as unknown as { data: Omit<Step, "id"> };
    steps.push({ id: `new-${steps.length}`, ...data });
  }
  return steps;
}

const EFFECT = new Date(2026, 0, 1);

describe("rotateRentStepsForRevision", () => {
  it("ne fait rien sans palier", async () => {
    prismaMock.leaseRentStep.findMany.mockResolvedValue([] as never);
    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1050, "Révision");
    expect(prismaMock.leaseRentStep.create).not.toHaveBeenCalled();
    expect(prismaMock.leaseRentStep.update).not.toHaveBeenCalled();
  });

  it("sans palier futur : clôture l'actif et crée un palier ouvert", async () => {
    const initial = [step("s1", new Date(2024, 0, 1), null, 1000, 0)];
    prismaMock.leaseRentStep.findMany.mockResolvedValue(initial as never);

    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1050, "Révision");

    const after = applyCalls(initial);
    expect(after.find((s) => s.id === "s1")!.endDate).toEqual(new Date(EFFECT.getTime() - 86_400_000));
    const created = after.find((s) => s.id.startsWith("new-"))!;
    expect(created).toMatchObject({ startDate: EFFECT, endDate: null, rentHT: 1050, position: 1 });
  });

  it("paliers futurs : borne le nouveau palier et indexe les paliers futurs", async () => {
    const future = new Date(2027, 0, 1);
    const initial = [
      // position volontairement incohérente avec la chronologie
      step("future", future, null, 1500, 0),
      step("current", new Date(2024, 0, 1), new Date(2026, 11, 31), 1000, 1),
    ];
    prismaMock.leaseRentStep.findMany.mockResolvedValue(initial as never);

    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1050, "Révision");

    const after = applyCalls(initial);
    expect(after.find((s) => s.id === "current")!.endDate).toEqual(new Date(EFFECT.getTime() - 86_400_000));
    const created = after.find((s) => s.id.startsWith("new-"))!;
    expect(created.startDate).toEqual(EFFECT);
    expect(created.endDate).toEqual(new Date(future.getTime() - 86_400_000));
    expect(created.rentHT).toBe(1050);
    expect(created.position).toBe(2);
    // Coefficient 1050 / 1000 = 1,05 appliqué au palier contractuel futur
    expect(after.find((s) => s.id === "future")!.rentHT).toBe(1575);

    // Le calcul de période suit la chronologie, pas les positions
    const rent = (d: Date) => computeRentForPeriod(new Date(2024, 0, 1), 1050, null, 0, after, null, d);
    expect(rent(new Date(2025, 5, 1))).toBe(1000);
    expect(rent(new Date(2026, 5, 1))).toBe(1050);
    expect(rent(new Date(2027, 5, 1))).toBe(1575);
  });

  it("utilise previousRentHT quand il est fourni pour le coefficient", async () => {
    const initial = [
      step("current", new Date(2024, 0, 1), null, 0, 0), // franchise à 0
      step("future", new Date(2027, 0, 1), null, 2000, 1),
    ];
    prismaMock.leaseRentStep.findMany.mockResolvedValue(initial as never);

    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1100, "Révision", 1000);

    const after = applyCalls(initial);
    expect(after.find((s) => s.id === "future")!.rentHT).toBe(2200);
  });

  it("loyer avant révision nul et inconnu : paliers futurs conservés", async () => {
    const initial = [
      step("current", new Date(2024, 0, 1), null, 0, 0),
      step("future", new Date(2027, 0, 1), null, 2000, 1),
    ];
    prismaMock.leaseRentStep.findMany.mockResolvedValue(initial as never);

    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1100, "Révision");

    const after = applyCalls(initial);
    expect(after.find((s) => s.id === "future")!.rentHT).toBe(2000);
    expect(after.find((s) => s.id.startsWith("new-"))!.endDate).toEqual(new Date(2026, 11, 31));
  });

  it("palier futur démarrant à la date d'effet : pas de palier vide, indexation seule", async () => {
    const initial = [
      step("current", new Date(2024, 0, 1), new Date(2025, 11, 31), 1000, 0),
      step("future", EFFECT, null, 1200, 1),
    ];
    prismaMock.leaseRentStep.findMany.mockResolvedValue(initial as never);

    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1050, "Révision");

    expect(prismaMock.leaseRentStep.create).not.toHaveBeenCalled();
    const after = applyCalls(initial);
    expect(after.find((s) => s.id === "future")!.rentHT).toBe(1260);
  });

  it("idempotent : un palier identique existe déjà à la date d'effet", async () => {
    const initial = [
      step("current", new Date(2024, 0, 1), new Date(2025, 11, 31), 1000, 0),
      step("rev", EFFECT, null, 1050, 1),
    ];
    prismaMock.leaseRentStep.findMany.mockResolvedValue(initial as never);

    await rotateRentStepsForRevision(prismaMock, "lease-1", EFFECT, 1050, "Révision");

    expect(prismaMock.leaseRentStep.create).not.toHaveBeenCalled();
    expect(prismaMock.leaseRentStep.update).not.toHaveBeenCalled();
  });
});
