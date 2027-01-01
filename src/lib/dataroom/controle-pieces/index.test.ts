// @vitest-environment node
import { describe, expect, it } from "vitest";
import { simuler, type Incident } from "./index";

const refus: [Incident, string][] = [
  ["absent", "Référence absente"],
  ["indisponible", "Contenu indisponible"],
  ["taille", "Taille différente"],
  ["empreinte", "Empreinte différente"],
  ["version", "Version différente"],
  ["identite", "Identité différente"],
  ["dossier", "Mauvais rattachement"],
  ["origine", "Provenance différente"],
  ["expire", "Pièce périmée"],
  ["revoque", "Accès révoqué"],
  ["masque", "Pièce masquée"],
  ["societe", "Hors société"],
  ["substitution", "Identité différente"],
  ["filiation", "Rattachement à l’original incorrect"],
  ["doublon", "Copie identique"],
];

describe.each(["A", "B"] as const)("Société %s", (societe) => {
  it("prépare une preuve reproductible sans partage ni confusion des pièces", async () => {
    const resultat = await simuler(societe, "intact");
    expect(resultat).toEqual(await simuler(societe, "intact"));
    expect(resultat.preuvePrete).toBe(true);
    expect(resultat.partage).toBe(false);
    const [a, b] = resultat.pieces;
    expect(a.ref.id).not.toBe(b.ref.id);
    expect(a.observation?.empreinte).not.toBe(b.observation?.empreinte);
    expect(b.observation?.source).toBe(`${a.ref.id} v2`);
  });

  it.each(refus)("refuse %s", async (incident, motif) => {
    const resultat = await simuler(societe, incident);
    expect(resultat.partage).toBe(false);
    expect(resultat.preuvePrete).toBe(false);
    const [a, b] = resultat.pieces;
    expect([a.motif, b.motif].join(" ")).toContain(motif);
    if (incident === "version") expect(a.observation?.version).toBe(1);
    if (incident === "empreinte") expect(a.observation?.taille).toBe(a.ref.taille);
    if (["societe", "revoque", "masque", "dossier"].includes(incident)) {
      expect(a.observation).toBeNull();
      expect(JSON.stringify(resultat)).not.toContain(societe === "A" ? "B-original" : "A-original");
    }
  });
});
