import { describe, it, expect } from "vitest";
import { stepDemo, initialDemo, demoFiles, type DemoRole } from "./dataroom-demo";

describe("Démonstration dataroom", () => {
  it("écarte toute tentative d’accès avant le code et la signature, y compris après un refus", () => {
    const draft = initialDemo();
    const sent = stepDemo(draft, { type: "invite", role: 0 });
    expect(stepDemo(sent, { type: "sign", role: 0 })).toBe(sent);
    expect(stepDemo(sent, { type: "verify", code: "999999", role: 0 })).toBe(sent);
    const verified = stepDemo(sent, { type: "verify", code: "000123", role: 0 });
    const refused = stepDemo(verified, { type: "refuse", role: 0 });
    for (const state of [draft, sent, verified, refused]) {
      expect(stepDemo(state, { type: "read", id: 0, role: 0 })).toBe(state);
      expect(demoFiles(state.visits[0], 0)).toEqual([]);
    }
    expect(stepDemo(refused, { type: "sign", role: 0 })).toBe(refused);
  });
  it.each([
    [0, [0, 1]],
    [1, [0, 1, 2]],
    [2, [0, 3]],
  ] as const)("filtre les pièces du profil %i et ferme après révocation", (index, allowed) => {
    const role: DemoRole = index;
    let room = stepDemo(initialDemo(), { role, type: "invite" });
    room = stepDemo(room, { role, type: "verify", code: "000123" });
    room = stepDemo(room, { role, type: "sign" });
    expect(demoFiles(room.visits[role], role).map((d) => d.id)).toEqual(allowed);
    for (let id = 0; id < 4; id++) room = stepDemo(room, { role, type: "read", id });
    expect(room.visits[role].views).toEqual(allowed);
    room = stepDemo(room, { role, type: "revoke" });
    expect(demoFiles(room.visits[role], role)).toEqual([]);
    expect(initialDemo().events).toEqual([]);
  });
});
