/// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { LeaseType } from "@/generated/prisma/client";
import { isResidentialLease, statementChecklist, statementNotice } from "./charge-statement-rules";

// Vérifier le choix du texte de l'application, indépendamment de sa rédaction exacte.
const templates = {
  HABITATION: "logement", MEUBLE: "logement", ETUDIANT: "logement",
  COLOCATION: "logement", ANAH: "logement", GLISSANT: "logement", MIXTE: "logement",
  MOBILITE: "mobilité", COMMERCIAL_369: "commercial",
  SAISONNIER: "général", LOGEMENT_FONCTION: "général", CIVIL: "général", SOUS_LOCATION: "général",
  DEROGATOIRE: "général", PRECAIRE: "général", BAIL_PROFESSIONNEL: "général",
  EMPHYTEOTIQUE: "général", CONSTRUCTION: "général", REHABILITATION: "général", BRS: "général", RURAL: "général",
} as const satisfies Record<LeaseType, string>;

describe("Choix des textes du décompte de charges", () => {
  it.each(Object.entries(templates))("%s utilise le modèle %s", (type, template) => {
    const notice = statementNotice(type);
    const checklist = statementChecklist(type, 2028);
    expect(isResidentialLease(type)).toBe(template === "logement" || template === "mobilité");
    switch (template) {
      case "mobilité":
        expect(notice).toContain("charges forfaitaires");
        expect(checklist).toBe(notice);
        break;
      case "logement":
        expect(notice).toContain("récapitulatif");
        expect(checklist).toContain("provisions régularisables");
        break;
      case "commercial":
        expect(notice).toContain("code de commerce");
        expect(checklist).toContain("locaux vacants");
        break;
      case "général":
        expect(notice).toContain("votre gestionnaire");
        expect(checklist).toContain("clauses du bail");
        break;
    }
  });

  it.each([2027, 2028, 2029])("utilise l’année suivant l’exercice commercial %i", year => {
    expect(statementChecklist("COMMERCIAL_369", year)).toContain("30 septembre " + (year + 1));
  });
});
