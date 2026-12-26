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
  const check = (type: string) =>
    findings(
      {
        ...file,
        lot: { area: 22, dpeClass: "C" },
        aiMetadata: { type_diagnostic: type, classe_ou_resultat: "A" },
      },
      now,
    ).join(" ");
  expect(check("DPE")).toContain("Classe DPE");
  expect(check("amiante")).not.toContain("Classe DPE");
});

it("repère les cases cochées sans justificatif et distingue le DPE de l’amiante", () => {
  const report = diligence(
    [
      { ...file, fileName: "Diagnostic amiante.pdf", expiresAt: new Date("2026-02-03") },
      {
        ...file,
        fileName: "Diagnostic amiante 2.pdf",
        createdAt: new Date("2026-01-20"),
        expiresAt: new Date("2026-02-08"),
      },
    ],
    null,
    now,
    ["Diagnostic amiante", "Diagnostic DPE"].map((label) => ({
      label,
      section: "Technique",
      required: true,
      done: true,
    })),
  );
  expect(report.checks[0]).toMatchObject({
    source: "Diagnostic amiante.pdf",
    count: 2,
    review: false,
    renewing: true,
  });
  expect(report.checks[1]).toMatchObject({ source: null, review: true, renewing: false });
});

it("respecte les centimes et le calendrier parisien pour un bail annuel", () => {
  const lease = {
    paymentFrequency: "ANNUEL",
    currentRentHT: 12000,
    baseRentHT: 11000,
    startDate: new Date("2025-03-31T22:00:00Z"),
    endDate: new Date("2029-01-01"),
  };
  const data = { date_debut_bail: "01/04/2025", loyer_mensuel_ht: "1 000,01 €" };
  expect(findings({ ...file, lease, aiMetadata: data }, now)).toEqual([]);
  expect(findings({ ...file, lease, aiMetadata: { ...data, loyer_mensuel_ht: 1000.02 } }, now)).toHaveLength(
    1,
  );
  expect(
    findings(
      { ...file, lease, aiMetadata: { ...data, loyer_mensuel_ht: 500, date_etat: "2035-09-10" } },
      now,
    ).join(),
  ).not.toContain("500");
});

it("classe les nouveaux types sans traiter comme bail une annexe ou une attestation", () => {
  expect(suggestion({ ...file, fileName: "Extrait KBIS.pdf" })?.category).toBe("kbis");
  expect(suggestion({ ...file, fileName: "Procès verbal d’assemblée générale.pdf" })?.category).toBe("pv_ag");
  expect(suggestion({ ...file, fileName: "annexe au bail.pdf" })).toBeNull();
  expect(suggestion({ ...file, fileName: "attestation de bail.pdf" })).toBeNull();
});

it("ne valide pas une demande de bail initial avec un avenant seul", () => {
  const report = diligence(
    [{ ...file, category: "avenant", fileName: "Avenant au bail.pdf" }],
    null,
    now,
    ["Bail initial", "Baux en cours", "Avenant au bail"].map((label) => ({
      label,
      section: "Location",
      required: true,
    })),
  );
  expect(report.checks.map((c) => c.source)).toEqual([null, null, "Avenant au bail.pdf"]);
});

it("classe les scans grâce au type extrait sans confondre avis, bail et diagnostic", () => {
  const scan = { ...file, fileName: "scan-003.pdf", aiMetadata: { type_document: "avis d’indexation" } };
  expect(suggestion(scan)?.category).toBe("courrier");
  expect(suggestion({ ...scan, fileName: "Bail.pdf" })).toBeNull();
  const diagnostic = { ...scan, id: "dpe", aiMetadata: { type_diagnostic: "DPE" } };
  expect(suggestion(diagnostic)?.category).toBe("diagnostic");
  const report = diligence(
    [diagnostic, scan],
    null,
    now,
    ["DPE", "Bail", "Avis d’indexation"].map((label) => ({ label, section: "Pièces", required: true })),
  );
  expect(report.checks.map((item) => !!item.source)).toEqual([true, false, true]);
});

it("distingue la clause du bail initial, un avenant daté et le loyer actuel", () => {
  const lease = {
    paymentFrequency: "MENSUEL",
    indexType: "ILC",
    initialIndexQuarter: "T2 2024",
    revisionFrequency: 12,
    startDate: new Date("2024-01-01"),
    endDate: new Date("2031-01-01"),
    baseRentHT: 900,
    currentRentHT: 1100,
    rentAt: (at: Date) => (at < new Date("2026-01-01") ? 1000 : 1100),
  };
  const aiMetadata = {
    type_indice: "ILAT",
    periodicite_mois: 36,
    trimestre_reference: "T1",
    annee_reference: 2023,
    loyer_mensuel_ht: 900,
  };
  const initial = findings({ ...file, category: "bail", aiMetadata, lease }, now);
  expect(initial).toHaveLength(3);
  expect(initial.join(" ")).toContain("Bail initial · Indice relevé ILAT, indice enregistré ILC");
  const amendment = { ...file, fileName: "Avenant.pdf", category: "avenant", lease };
  const atDate = findings(
    { ...amendment, aiMetadata: { ...aiMetadata, loyer_mensuel_ht: 1000, date_effet: "01/07/2025" } },
    now,
  );
  expect(atDate).toHaveLength(2);
  expect(atDate.join(" ")).toContain("Avenant · Indice relevé ILAT");
  expect(findings({ ...amendment, aiMetadata: { loyer_mensuel_ht: 1000 } }, now).join(" ")).toContain(
    "sans date",
  );
  expect(findings({ ...file, category: "bail", aiMetadata }, now)).toEqual([]);
});

it("signale le taux fixe avec la page indiquée sans afficher une valeur extraite libre", () => {
  const lease = {
    paymentFrequency: "MENSUEL",
    indexType: "ICC",
    startDate: now,
    endDate: new Date("2031-01-01"),
    baseRentHT: 900,
    currentRentHT: 900,
  };
  const check = (index: string) =>
    findings(
      { ...file, category: "bail", aiMetadata: { type_indice: index, page_indexation: 7 }, lease },
      now,
    );
  expect(check("POURCENTAGE_FIXE").join()).toContain("page indiquée 7");
  expect(check("autre valeur")).toEqual([]);
});
