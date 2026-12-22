import { expect, it } from "vitest";
import { roomIndex, matchesIndex, roomStatus } from "./dataroom-index";
it("numérote uniquement les pièces fournies et conserve les numéros pendant la recherche", () => {
  const docs = ["Baux", "Privé", "État", "Baux"];
  const indexed = roomIndex(docs.filter(d => d !== "Privé"), d => d);
  expect(indexed.map(r => r.index)).toEqual(["1.1", "2.1", "1.2"]);
  expect(indexed.filter(r => matchesIndex("etat", r.section))[0].index).toBe("2.1");
});
it("distingue l’échéance proche, passée et les brouillons", () => {
  for (const [days, status] of [[0, "EXPIRE"], [7, "BIENTOT"], [8, "ACTIF"]] as const) {
    const expiresAt = new Date(days * 86400000);
    expect(roomStatus({ status: "ACTIF", expiresAt }, new Date(0))).toBe(status);
    expect(roomStatus({ status: "BROUILLON", expiresAt }, new Date(0))).toBe("BROUILLON");
  }
});
