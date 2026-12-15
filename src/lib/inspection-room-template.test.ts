import { describe, expect, it } from "vitest";
import {
  INITIAL_ROOM_NAMES,
  blankRooms,
  hasRoomEntry,
  mergeTemplateRooms,
  templateRoomNames,
} from "./inspection-room-template";

describe("modèle de pièces d'un état des lieux (A62)", () => {
  it("détecte une saisie : observation, état modifié, pièce ajoutée", () => {
    const initial = blankRooms(INITIAL_ROOM_NAMES);
    expect(hasRoomEntry(initial, INITIAL_ROOM_NAMES)).toBe(false);
    expect(hasRoomEntry([initial[0]!, { ...initial[1]!, notes: "Tache" }], INITIAL_ROOM_NAMES)).toBe(true);
    expect(hasRoomEntry([initial[0]!, { ...initial[1]!, condition: "DEGRADE" }], INITIAL_ROOM_NAMES)).toBe(true);
    expect(hasRoomEntry([...initial, { name: "Véranda", condition: "BON", notes: "" }], INITIAL_ROOM_NAMES)).toBe(true);
  });

  it("la fusion garde la saisie, les pièces personnalisées et n'ajoute que les pièces absentes", () => {
    const rooms = [
      { name: "entree / couloir", condition: "DEGRADE", notes: "Porte abîmée" },
      { name: "Véranda", condition: "BON", notes: "Vitre fêlée" },
    ];
    const merged = mergeTemplateRooms(rooms, ["Entrée / Couloir", "Cuisine", "WC"]);
    expect(merged).toEqual([
      ...rooms,
      { name: "Cuisine", condition: "BON", notes: "" },
      { name: "WC", condition: "BON", notes: "" },
    ]);
  });

  it("modèle du type de bail, pièces génériques à défaut", () => {
    expect(templateRoomNames("HABITATION")).toContain("Cuisine");
    expect(templateRoomNames("INCONNU")).toEqual(["Entrée / Couloir", "Pièce principale"]);
    expect(templateRoomNames(null)).toEqual(["Entrée / Couloir", "Pièce principale"]);
  });
});
