import { describe, expect, it } from "vitest";
import { dataroomPasswordUpdate } from "./dataroom-password-input";

describe("dataroomPasswordUpdate", () => {
  it("champ laissé vide : mot de passe conservé (undefined)", () => {
    expect(dataroomPasswordUpdate("", false)).toBeUndefined();
  });
  it("nouveau mot de passe saisi : envoyé", () => {
    expect(dataroomPasswordUpdate("secret", false)).toBe("secret");
  });
  it("retrait demandé explicitement : chaîne vide, même si un mot de passe est saisi", () => {
    expect(dataroomPasswordUpdate("", true)).toBe("");
    expect(dataroomPasswordUpdate("secret", true)).toBe("");
  });
});
