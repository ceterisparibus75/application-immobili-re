import { describe, expect, it, vi } from "vitest";
import { decide, execute, type Plan } from "./check";
const p: Plan = {
  society: "s",
  document: "d",
  from: "a@a.example",
  to: "b@b.example",
  subject: "Re: Test de toiture",
  keywords: ["toiture"],
  sent: "2026-01-10T09:00:00Z",
  due: "2026-01-17T09:00:00Z",
  text: "test",
  enabled: true,
  original: "<id@a.example>",
  notice: "<out@b.example>",
};
const msg = {
  id: p.original,
  time: Date.parse(p.sent) + 59000,
  from: [p.from],
  to: [p.to],
  subject: p.subject,
  refs: "",
  sent: true,
};
const auto = {
  ...msg,
  id: p.notice!,
  time: msg.time + 15000,
  from: [p.to],
  to: [p.from],
  subject: "Réponse automatique : Test de toiture",
  refs: "Auto-Submitted: auto-generated\r\n",
  sent: false,
};
describe("Suivi d’un courrier", () => {
  it("ne neutralise que l’accusé identifié", () => {
    expect(decide(p, [msg, auto])).toBe(p.original);
    expect(decide(p, [msg, { ...auto, refs: "" }])).toBeNull();
    expect(decide(p, [msg, { ...auto, id: "other" }])).toBeNull();
  });
  it("refuse un historique incomplet ou ambigu", () => {
    expect(() => decide(p, [])).toThrow();
    expect(() => decide(p, [msg, msg])).toThrow();
    expect(() => decide(p, [msg, { ...auto, time: NaN }])).toThrow();
  });
  it.each([
    { ...msg, id: "new", time: msg.time + 60000, subject: "Relance" },
    { ...auto, id: "new", subject: "Autre", from: ["c@b.example"] },
    {
      ...auto,
      id: "new",
      subject: "Autre",
      from: ["c@d.example"],
      refs: p.original,
    },
    { ...auto, id: "new", subject: "TOITURE", from: ["c@d.example"] },
  ])("bloque une réponse ou un nouvel envoi", (r) =>
    expect(decide(p, [msg, r])).toBeNull(),
  );
  function deps() {
    let claimed = false;
    return {
      now: () => Date.parse(p.due),
      scan: vi.fn<() => Promise<string | null>>().mockResolvedValue(p.original),
      claim: vi.fn(async () => {
        if (claimed) return false;
        claimed = true;
        return true;
      }),
      deliver: vi.fn(async () => {}),
    };
  }
  it("réserve une seule fois même en parallèle", async () => {
    const d = deps();
    await Promise.all([execute(p, d), execute(p, d)]);
    expect(d.deliver).toHaveBeenCalledTimes(1);
  });
  it("ne rejoue pas un résultat incertain", async () => {
    const d = deps();
    d.deliver.mockRejectedValueOnce(Error("timeout"));
    await expect(execute(p, d)).rejects.toThrow();
    await execute(p, d);
    expect(d.deliver).toHaveBeenCalledTimes(1);
  });
  it("aucun envoi en cas de réponse même déplacée ensuite", async () => {
    const d = deps();
    d.scan.mockResolvedValueOnce(null);
    await execute(p, d);
    await execute(p, d);
    expect(d.deliver).not.toHaveBeenCalled();
  });
  it("aucun envoi sur erreur IMAP", async () => {
    const d = deps();
    d.scan.mockRejectedValueOnce(Error("timeout"));
    await expect(execute(p, d)).rejects.toThrow();
    expect(d.claim).not.toHaveBeenCalled();
  });
  it("respecte la désactivation et la fenêtre unique", async () => {
    const d = deps();
    await execute({ ...p, enabled: false }, d);
    for (const offset of [-1, 3600000, 365 * 86400000])
      await execute(p, { ...d, now: () => d.now() + offset });
    expect(d.scan).not.toHaveBeenCalled();
  });
});
