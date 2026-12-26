import {it, expect} from "vitest";
import {incompatibleCategory, classificationIssue, syndicCategory} from "./document-classification";
import {isDocumentCategory} from "./document-categories";
it.each(["2026-02-012-FACTURE-ACOMPTE.pdf","Pacifica-123-constat.pdf","Pacifica-123-ouverture.pdf","Polyexpert-123.pdf"])("refuse une fausse attestation %s",fileName=>{
 expect(incompatibleCategory({category:"assurance", fileName})).toBeTruthy();
});
it.each(["015885_-_D8_-_Attestation_de_surface.pdf","avenant convention toiture.pdf","Avenant mandat signé.pdf"])("distingue du bail %s",fileName=>{
 expect(incompatibleCategory({category:"bail",fileName})).toBeTruthy();
});
it("n'invente pas de catégorie pour une pièce ambiguë",()=>{
 expect(classificationIssue({category:"autre"})).toBeTruthy();
 expect(incompatibleCategory({category:"assurance",fileName:"Attestation DAB.pdf"})).toBeNull();
 expect(incompatibleCategory({category:"bail",fileName:"Bail avec avenant.pdf"})).toBeNull();
});
it.each(["CALL","STATEMENT","PROOF"])("suit le classement du syndic %s",kind=>{
 const category=syndicCategory(kind);
 expect(isDocumentCategory(category)).toBe(true);
 expect(classificationIssue({category,syndicEvidence:{kind}})).toBeNull();
 expect(classificationIssue({category:"autre",syndicEvidence:{kind}})).toBeTruthy();
});
