import { describe, it, expect } from "vitest";
import { completeManagementReportSchema, createManagementReportSchema, updateManagementReportSchema } from "./management-report";

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t";

const validReport = {
  leaseId: VALID_CUID,
  periodStart: "2025-01-01",
  periodEnd: "2025-01-31",
  grossRent: 1200,
  feeAmountHT: 120,
  feeAmountTTC: 144,
  netTransfer: 1056,
};

describe("createManagementReportSchema", () => {
  it("accepte un relevé de gestion valide", () => {
    expect(createManagementReportSchema.safeParse(validReport).success).toBe(true);
  });

  it("accepte avec chargesAmount et notes optionnels", () => {
    const result = createManagementReportSchema.safeParse({
      ...validReport,
      chargesAmount: 80,
      notes: "RAS ce mois-ci",
    });
    expect(result.success).toBe(true);
  });

  it("rejette un leaseId non CUID", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, leaseId: "bad" });
    expect(result.success).toBe(false);
  });

  it("rejette periodStart vide", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, periodStart: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toMatch(/date de début est requise/);
    }
  });

  it("rejette periodEnd vide", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, periodEnd: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toMatch(/date de fin est requise/);
    }
  });

  it("rejette grossRent négatif", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, grossRent: -1 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toMatch(/loyer brut doit être positif/);
    }
  });

  it("rejette feeAmountHT négatif", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, feeAmountHT: -1 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toMatch(/honoraires HT/);
    }
  });

  it("accepte un virement net négatif à la saisie manuelle, comme à l'import", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, netTransfer: "-120.5" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.netTransfer).toBe(-120.5);
  });

  it("rejette un virement net non numérique", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, netTransfer: "abc" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toMatch(/montant net/);
  });

  it("coerce grossRent depuis une chaîne", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, grossRent: "1350.00" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.grossRent).toBe(1350);
  });

  it("accepte grossRent = 0", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, grossRent: 0 });
    expect(result.success).toBe(true);
  });

  it("rejette notes trop longues (> 5000 chars)", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, notes: "X".repeat(5001) });
    expect(result.success).toBe(false);
  });

  it("accepte chargesAmount null", () => {
    const result = createManagementReportSchema.safeParse({ ...validReport, chargesAmount: null });
    expect(result.success).toBe(true);
  });
});

describe("updateManagementReportSchema", () => {
  it("accepte une mise à jour partielle avec id", () => {
    expect(updateManagementReportSchema.safeParse({ id: VALID_CUID, grossRent: 1300 }).success).toBe(true);
  });

  it("rejette si id absent", () => {
    expect(updateManagementReportSchema.safeParse({ grossRent: 1300 }).success).toBe(false);
  });

  it("accepte id seul (partial)", () => {
    expect(updateManagementReportSchema.safeParse({ id: VALID_CUID }).success).toBe(true);
  });
});

describe("completeManagementReportSchema — virement net", () => {
  it("accepte un virement net négatif (somme due à l'agence)", () => {
    const parsed = completeManagementReportSchema.safeParse({ netTransfer: "-50.25" });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.netTransfer).toBe(-50.25);
  });
  it("les autres montants restent positifs", () => {
    for (const field of ["grossRent", "chargesAmount", "feeAmountHT", "feeAmountTTC"]) {
      expect(completeManagementReportSchema.safeParse({ [field]: "-1" }).success).toBe(false);
    }
  });
  it("une saisie illisible reste refusée", () => {
    expect(completeManagementReportSchema.safeParse({ netTransfer: "abc" }).success).toBe(false);
  });
});
