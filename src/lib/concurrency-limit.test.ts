import { describe, expect, it } from "vitest";
import { createConcurrencyLimiter } from "./concurrency-limit";

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

describe("createConcurrencyLimiter (revue adverse du 16/12/2026)", () => {
  it("n'exécute jamais plus de N tâches à la fois et les termine toutes", async () => {
    const limit = createConcurrencyLimiter(4);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 31 }, (_, i) =>
        limit(async () => {
          active++;
          peak = Math.max(peak, active);
          await tick();
          active--;
          return i;
        })
      )
    );
    expect(peak).toBe(4);
    expect(results).toEqual(Array.from({ length: 31 }, (_, i) => i));
  });

  it("une tâche en échec libère sa place et propage l'erreur", async () => {
    const limit = createConcurrencyLimiter(1);
    await expect(limit(async () => { throw new Error("panne"); })).rejects.toThrow("panne");
    await expect(limit(async () => "suite")).resolves.toBe("suite");
  });

  it("une tâche qui lève une exception synchrone libère aussi sa place", async () => {
    const limit = createConcurrencyLimiter(1);
    await expect(limit(() => { throw new Error("immédiat"); })).rejects.toThrow("immédiat");
    await expect(limit(async () => 1)).resolves.toBe(1);
  });
});
