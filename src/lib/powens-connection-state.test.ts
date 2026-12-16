import { describe, expect, it } from "vitest";
import { assessPowensConnections } from "./powens-connection-state";

const OK = { id: 1, state: null };
const SCA = { id: 2, state: "SCARequired" };

describe("assessPowensConnections (A246)", () => {
  const accounts = [
    { id: "acc-bnp", powensAccountId: "101" }, // porté par la connexion 1 (saine)
    { id: "acc-lcl", powensAccountId: "202" }, // porté par la connexion 2 (SCA requise)
  ];
  const accountConnections = new Map<string, number>([["101", 1], ["202", 2]]);

  it("rattache chaque compte à sa connexion, quel que soit l'ordre de la réponse", () => {
    for (const states of [[OK, SCA], [SCA, OK]]) {
      const result = assessPowensConnections({ powensConnectionId: null, states, accounts, accountConnections });
      expect([...result.degradedAccountIds]).toEqual(["acc-lcl"]);
      expect(result.expireConnection).toBe(false);
      expect(result.detectedStates).toEqual(["SCARequired"]);
    }
  });

  it("passe la connexion en « expired » seulement si tous ses comptes sont écartés", () => {
    const result = assessPowensConnections({
      powensConnectionId: null,
      states: [OK, SCA],
      accounts: [accounts[1]],
      accountConnections,
    });
    expect(result.expireConnection).toBe(true);
  });

  it("sans rattachement ni identifiant : n'écarte le compte que si toutes les connexions sont dégradées", () => {
    const noLink = new Map<string, number>();
    for (const states of [[OK, SCA], [SCA, OK]]) {
      const result = assessPowensConnections({ powensConnectionId: null, states, accounts, accountConnections: noLink });
      expect(result.degradedAccountIds.size).toBe(0);
      expect(result.expireConnection).toBe(false);
    }
    const allBad = assessPowensConnections({
      powensConnectionId: null,
      states: [SCA, { id: 3, state: "wrongpass" }],
      accounts,
      accountConnections: noLink,
    });
    expect(allBad.expireConnection).toBe(true);
  });

  it("avec un identifiant enregistré : seule cette connexion compte pour les comptes non rattachés", () => {
    const result = assessPowensConnections({
      powensConnectionId: "1",
      states: [SCA, OK],
      accounts,
      accountConnections: new Map(),
    });
    expect(result.degradedAccountIds.size).toBe(0);
  });

  it("propose d'enregistrer l'identifiant de connexion quand tous les comptes ont la même", () => {
    const result = assessPowensConnections({
      powensConnectionId: null,
      states: [OK],
      accounts: [accounts[0]],
      accountConnections,
    });
    expect(result.linkPowensConnectionId).toBe("1");
    const mixed = assessPowensConnections({ powensConnectionId: null, states: [OK, SCA], accounts, accountConnections });
    expect(mixed.linkPowensConnectionId).toBeNull();
  });
});
