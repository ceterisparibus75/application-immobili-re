import { describe, it, expect, vi } from "vitest";
import {
  computeRetryDelay,
  isDefinitiveError,
  isRetryableError,
  MAX_RETRIES,
  openStreamWithRetry,
  retryAfterMs,
  routeRetryOptions,
  withRetry,
} from "./retryable";

// baseDelayMs: 1, maxDelayMs: 1 → délais d'1ms max, pas besoin de fausse horloge
const FAST = { retries: 2, baseDelayMs: 1, maxDelayMs: 1 };

describe("withRetry", () => {
  it("retourne le résultat immédiatement si la fonction réussit du premier coup", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    expect(await withRetry(fn)).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("réessaie jusqu'à succès et retourne la valeur", async () => {
    const err = new Error("econnreset");
    const fn = vi.fn()
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValue("retried-ok");

    expect(await withRetry(fn, { ...FAST, retries: 3 })).toBe("retried-ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("lance l'erreur après avoir épuisé tous les retries", async () => {
    const err = new Error("socket hang up");
    const fn = vi.fn().mockRejectedValue(err);

    await expect(withRetry(fn, FAST)).rejects.toThrow("socket hang up");
    expect(fn).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
  });

  it("ne réessaie pas si l'erreur n'est pas retryable", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("ValidationError: champ requis"));
    await expect(withRetry(fn, FAST)).rejects.toThrow("ValidationError");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("utilise shouldRetry personnalisé", async () => {
    const err = new Error("custom error");
    const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValue("done");
    const shouldRetry = vi.fn().mockReturnValue(true);

    expect(await withRetry(fn, { ...FAST, shouldRetry })).toBe("done");
    expect(shouldRetry).toHaveBeenCalledWith(err);
  });

  it("ne réessaie pas si shouldRetry retourne false", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("non-retryable"));
    await expect(withRetry(fn, { ...FAST, shouldRetry: () => false })).rejects.toThrow("non-retryable");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  describe("erreurs réseau retryables", () => {
    it.each([
      ["ECONNRESET", "econnreset"],
      ["ENOTFOUND", "enotfound"],
      ["ETIMEDOUT", "etimedout"],
      ["socket", "socket closed"],
    ])("réessaie sur erreur réseau %s", async (_name, msg) => {
      const fn = vi.fn().mockRejectedValueOnce(new Error(msg)).mockResolvedValue("ok");
      expect(await withRetry(fn, FAST)).toBe("ok");
    });
  });

  describe("codes HTTP retryables", () => {
    it.each([429, 500, 502, 503, 504])("réessaie sur statut HTTP %d", async (status) => {
      const err = Object.assign(new Error(`HTTP ${status}`), { status });
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValue("ok");
      expect(await withRetry(fn, FAST)).toBe("ok");
    });

    it("réessaie avec statusCode (variante alternative au champ status)", async () => {
      const err = Object.assign(new Error("rate limit"), { statusCode: 429 });
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValue("ok");
      expect(await withRetry(fn, FAST)).toBe("ok");
    });
  });

  it("ne réessaie pas sur un objet non-Error (string throwé)", async () => {
    const fn = vi.fn().mockRejectedValue("raw string error");
    await expect(withRetry(fn, FAST)).rejects.toBe("raw string error");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  describe("plafonds des nouveaux essais (appels IA)", () => {
    /** Fonction qui échoue `failures` fois (hors espion vi.fn : erreurs levées par une fonction simple). */
    function failing(error: unknown, failures = Infinity) {
      let calls = 0;
      const fn = async () => {
        calls += 1;
        if (calls <= failures) throw error;
        return "ok";
      };
      return { fn, calls: () => calls };
    }
    const noSleep = { sleep: async () => {}, baseDelayMs: 1, maxDelayMs: 1 };

    it.each([400, 401, 403, 404, 413, 422])("ne réessaie jamais sur le statut définitif %d, même si shouldRetry dit oui", async (status) => {
      const err = Object.assign(new Error(`${status} refus`), { status });
      const { fn, calls } = failing(err);
      await expect(withRetry(fn, { ...noSleep, shouldRetry: () => true })).rejects.toBe(err);
      expect(calls()).toBe(1);
    });

    it.each([
      ["filtre de contenu OpenAI", Object.assign(new Error("Request blocked: content_filter"), { status: 200 })],
      ["refus Gemini", Object.assign(new Error("Candidate was blocked due to SAFETY"), { finishReason: "SAFETY" })],
      ["refus Anthropic", new Error("stop_reason: refusal")],
      ["type d'erreur Anthropic", Object.assign(new Error("prompt is too long"), { error: { type: "error", error: { type: "invalid_request_error" } } })],
      ["x-should-retry: false", Object.assign(new Error("503 overloaded"), { status: 503, headers: new Headers({ "x-should-retry": "false" }) })],
    ])("ne réessaie pas sur une erreur définitive : %s", async (_label, err) => {
      expect(isDefinitiveError(err)).toBe(true);
      const { fn, calls } = failing(err);
      await expect(withRetry(fn, noSleep)).rejects.toBe(err);
      expect(calls()).toBe(1);
    });

    it("réessaie sur la surcharge Anthropic (529) et les erreurs de connexion des SDK", () => {
      expect(isRetryableError(Object.assign(new Error("529 overloaded"), { status: 529 }))).toBe(true);
      expect(isRetryableError(new Error("Connection error."))).toBe(true);
      expect(isRetryableError(new Error("Request timed out."))).toBe(true);
      expect(isRetryableError(Object.assign(new Error("408"), { status: 408 }))).toBe(true);
    });

    it(`plafonne le nombre d'essais à ${MAX_RETRIES + 1} quelle que soit l'option`, async () => {
      const { fn, calls } = failing(new Error("econnreset"));
      await expect(withRetry(fn, { ...noSleep, retries: 50, maxTotalDelayMs: Infinity })).rejects.toThrow("econnreset");
      expect(calls()).toBe(MAX_RETRIES + 1);
    });

    it("fait 4 essais au plus par défaut", async () => {
      const { fn, calls } = failing(new Error("econnreset"));
      await expect(withRetry(fn, noSleep)).rejects.toThrow("econnreset");
      expect(calls()).toBe(4);
    });

    it("rend l'erreur sans attendre quand le délai total serait dépassé", async () => {
      const waits: number[] = [];
      const { fn, calls } = failing(Object.assign(new Error("503"), { status: 503 }));
      await expect(
        withRetry(fn, {
          retries: 5,
          baseDelayMs: 1_000,
          maxDelayMs: 10_000,
          maxTotalDelayMs: 4_000,
          sleep: async (ms) => { waits.push(ms); },
        }),
      ).rejects.toThrow("503");
      // 1er délai ≈ 1–2 s, 2e ≈ 2–3 s : le 2e dépasserait 4 s cumulées pour la plupart des tirages.
      expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4_000);
      expect(calls()).toBe(waits.length + 1);
      expect(calls()).toBeLessThan(6);
    });

    it("augmente le délai à chaque essai, avec une gigue bornée", () => {
      const opts = { baseDelayMs: 100, maxDelayMs: 100_000 };
      const err = new Error("econnreset");
      expect(computeRetryDelay(err, 0, { ...opts, random: () => 0 })).toBe(100);
      expect(computeRetryDelay(err, 1, { ...opts, random: () => 0 })).toBe(200);
      expect(computeRetryDelay(err, 2, { ...opts, random: () => 0 })).toBe(400);
      expect(computeRetryDelay(err, 2, { ...opts, random: () => 0.999 })).toBeCloseTo(499.9, 0);
      expect(computeRetryDelay(err, 10, { baseDelayMs: 100, maxDelayMs: 5_000, random: () => 0.5 })).toBe(5_000);
    });

    it("respecte retry-after (secondes, millisecondes ou date) mais le borne", () => {
      const now = Date.parse("2026-12-15T10:00:00Z");
      expect(retryAfterMs({ headers: new Headers({ "retry-after": "3" }) })).toBe(3_000);
      expect(retryAfterMs({ headers: { "Retry-After-Ms": "250" } })).toBe(250);
      expect(retryAfterMs({ headers: { "retry-after": "Tue, 15 Dec 2026 10:00:05 GMT" } }, now)).toBe(5_000);
      expect(retryAfterMs({ headers: { "retry-after": "illisible" } })).toBeNull();
      expect(retryAfterMs(new Error("sans en-tête"))).toBeNull();

      const limited = Object.assign(new Error("429"), { status: 429, headers: new Headers({ "retry-after": "4" }) });
      expect(computeRetryDelay(limited, 0, { baseDelayMs: 100, maxDelayMs: 10_000, random: () => 0 })).toBe(4_000);
      const tooLong = Object.assign(new Error("429"), { status: 429, headers: new Headers({ "retry-after": "600" }) });
      expect(computeRetryDelay(tooLong, 0, { baseDelayMs: 100, maxDelayMs: 10_000, random: () => 0 })).toBe(10_000);
    });

    it("attend le retry-after demandé avant de réessayer", async () => {
      const waits: number[] = [];
      const err = Object.assign(new Error("429"), { status: 429, headers: { "retry-after": "2" } });
      const { fn, calls } = failing(err, 1);
      await expect(withRetry(fn, { baseDelayMs: 1, sleep: async (ms) => { waits.push(ms); } })).resolves.toBe("ok");
      expect(calls()).toBe(2);
      expect(waits).toEqual([2_000]);
    });
  });
});

describe("withRetry — durée maximale de la route (maxElapsedMs)", () => {
  it("aucun nouvel essai lancé quand le temps écoulé dépasserait le plafond", async () => {
    let clock = 0;
    let calls = 0;
    const fn = async () => {
      calls++;
      clock += 20_000; // chaque appel échoue après 20 s
      throw Object.assign(new Error("Overloaded"), { status: 529 });
    };
    await expect(
      withRetry(fn, { retries: 3, baseDelayMs: 1, maxDelayMs: 1, maxElapsedMs: 30_000, now: () => clock, sleep: async () => {} })
    ).rejects.toThrow("Overloaded");
    // 1er échec à 20 s : un essai (20 s < 30 s) ; 2e échec à 40 s : arrêt.
    expect(calls).toBe(2);
  });

  it("sans plafond de durée : comportement inchangé", async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      if (calls < 3) throw Object.assign(new Error("Overloaded"), { status: 529 });
      return "ok";
    };
    expect(await withRetry(fn, { ...FAST, retries: 3 })).toBe("ok");
    expect(calls).toBe(3);
  });
});

describe("routeRetryOptions", () => {
  it("route de 60 s : nouveaux essais jusqu'à 30 s, attente cumulée 15 s", () => {
    expect(routeRetryOptions(60)).toEqual({ maxElapsedMs: 30_000, maxTotalDelayMs: 15_000 });
  });

  it("route de 300 s : attente cumulée plafonnée à 30 s", () => {
    expect(routeRetryOptions(300)).toEqual({ maxElapsedMs: 150_000, maxTotalDelayMs: 30_000 });
  });
});

describe("openStreamWithRetry", () => {
  it("réessaie l'ouverture du flux sur une surcharge, puis rend le flux ouvert", async () => {
    let opened = 0;
    const open = () => {
      opened++;
      const attempt = opened;
      return {
        attempt,
        withResponse: async () => {
          if (attempt === 1) throw Object.assign(new Error("Overloaded"), { status: 529 });
          return {};
        },
      };
    };
    const stream = await openStreamWithRetry(open, FAST);
    expect(opened).toBe(2);
    expect(stream.attempt).toBe(2);
  });

  it("erreur définitive à l'ouverture : un seul essai", async () => {
    let opened = 0;
    const open = () => {
      opened++;
      return { withResponse: async () => { throw Object.assign(new Error("bad request"), { status: 400 }); } };
    };
    await expect(openStreamWithRetry(open, FAST)).rejects.toThrow("bad request");
    expect(opened).toBe(1);
  });

  it("la lecture du flux n'est jamais relancée", async () => {
    let opened = 0;
    const open = () => {
      opened++;
      return {
        withResponse: async () => ({}),
        finalMessage: async () => { throw Object.assign(new Error("Overloaded"), { status: 529 }); },
      };
    };
    const stream = await openStreamWithRetry(open, FAST);
    await expect(stream.finalMessage()).rejects.toThrow("Overloaded");
    expect(opened).toBe(1);
  });
});
