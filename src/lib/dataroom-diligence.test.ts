import { expect, it, vi } from "vitest";
import { findings, diligence, suggestion, unmasked, type CheckInput } from "./dataroom-diligence";
import { pageRequest, verifiedCitations } from "./dataroom-citations";
import { textPdf } from "@/test/pdf-samples";
import { readPdfPages } from "./document-fulltext";
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://stockage.invalid", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
const now = new Date("2026-01-21");
const file: CheckInput = {
  id: "doc-12345678",
  fileName: "Bail.pdf",
  versionNumber: 1,
  category: null,
  createdAt: now,
  aiTags: [],
  userTags: [],
  aiMetadata: null,
  expiresAt: null,
  lot: null,
  lease: null,
  editable: true,
};
it("distingue l’absence d’une pièce, sa péremption et une pièce candidate", () => {
  const r = diligence(
    [file, { ...file, fileName: "DPE.pdf", expiresAt: now }],
    "VENTE_IMMOBILIERE",
    now,
    ["Baux en cours", "Diagnostics", "Taxe foncière"].map((label) => ({
      label,
      required: true,
      section: "Documents",
    })),
  );
  expect(r.matched).toBe(1);
  expect(r.checks.map((c) => [c.source, c.expired])).toEqual([
    ["Bail.pdf", false],
    [null, true],
    [null, false],
  ]);
});
it("rapproche les valeurs normalisées des seuls référentiels disponibles", () => {
  const doc = {
    ...file,
    aiMetadata: {
      surface: "21,2 m²",
      classe_dpe: "A",
      loyerMensuelHT: "1 310 €",
      dateDebutBail: "20/01/2026",
    },
  };
  expect(diligence([doc], null, now).pieces[0].findings).toEqual([]);
  const r = diligence(
    [
      {
        ...doc,
        lot: { area: 22, dpeClass: "C" },
        lease: {
          startDate: now,
          endDate: new Date("2030-01-01"),
          currentRentHT: 1312,
          baseRentHT: 1111,
          paymentFrequency: "MENSUEL",
        },
      },
    ],
    null,
    now,
  );
  expect(r.pieces[0].findings).toHaveLength(4);
});
it("propose sans écraser un classement ni départager plusieurs catégories", () => {
  expect(suggestion(file)).toMatchObject({ name: "Bail - 2026-01-21 - 12345678 - v1.pdf", category: "bail" });
  expect(suggestion({ ...file, category: "bail" })).toBeNull();
  expect(suggestion({ ...file, fileName: "Bail et état des lieux.pdf" })).toBeNull();
  expect(diligence([{ ...file, editable: false }], null, now).pieces[0].proposal).toBeNull();
});
it("écarte toute publication invalide et toute occultation", () => {
  expect(unmasked(null, file)).toBe(true);
  expect(unmasked({}, file)).toBe(false);
  expect(unmasked({ mode: "PAGE", masks: [{ x: 0, y: 0, w: 1, h: 1, page: 1 }] }, file)).toBe(false);
});
it("vérifie l’extrait à la page exacte, sans exposer les identifiants au fournisseur", async () => {
  const pages = await readPdfPages(textPdf(3), 12000);
  expect(pages).toHaveLength(3);
  const sources = [{ id: "idInterne", pages }];
  expect(pageRequest(sources, "Lire").payload).not.toContain("idInterne");
  const quote = { fichier: 1, page: 2, citation: "Page 2", constat: "Page trouvée" };
  expect(
    verifiedCitations(sources, JSON.stringify([quote, { ...quote, page: 3 }, { ...quote, fichier: 2 }])),
  ).toEqual([{ id: "idInterne", page: 2, quote: "Page 2", answer: "Page trouvée" }]);
}, 15000);

it("réserve la classe générique aux diagnostics DPE explicites", () => {
  const check = (type: string) => findings({
    ...file, lot: { area: 22, dpeClass: "C" },
    aiMetadata: { type_diagnostic: type, classe_ou_resultat: "A" },
  }, now).join(" ");
  expect(check("DPE")).toContain("Classe DPE");
  expect(check("amiante")).not.toContain("Classe DPE");
});
