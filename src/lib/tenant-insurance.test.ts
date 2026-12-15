import { describe, expect, it } from "vitest";
import { insuranceStatus, isTenantInsurancePath, parseInsuranceExpiry } from "./tenant-insurance";

const NOW = new Date("2026-12-17T10:00:00.000Z");

describe("parseInsuranceExpiry (A168)", () => {
  it("exige la date", () => {
    expect(parseInsuranceExpiry(null, NOW)).toMatchObject({ ok: false });
    expect(parseInsuranceExpiry("  ", NOW)).toMatchObject({ ok: false });
  });
  it("accepte une échéance future, stockée à minuit UTC du jour saisi", () => {
    expect(parseInsuranceExpiry("2027-06-30", NOW)).toEqual({ ok: true, date: new Date("2027-06-30T00:00:00.000Z") });
  });
  it("accepte aujourd'hui (heure de Paris), refuse une attestation échue", () => {
    expect(parseInsuranceExpiry("2026-12-17", NOW).ok).toBe(true);
    // 31/12 à 23h30 UTC = 01/01 à Paris : le 31/12 est déjà échu.
    expect(parseInsuranceExpiry("2026-12-31", new Date("2026-12-31T23:30:00.000Z")).ok).toBe(false);
    expect(parseInsuranceExpiry("2026-12-16", NOW)).toMatchObject({ ok: false, error: expect.stringMatching(/échue/) });
  });
  it("refuse une date impossible ou trop lointaine", () => {
    expect(parseInsuranceExpiry("2027-02-30", NOW).ok).toBe(false);
    expect(parseInsuranceExpiry("30/06/2027", NOW).ok).toBe(false);
    expect(parseInsuranceExpiry("2029-12-17", NOW).ok).toBe(true);
    expect(parseInsuranceExpiry("2029-12-18", NOW).ok).toBe(false);
  });
});

describe("isTenantInsurancePath (A171)", () => {
  it("n'accepte que les fichiers du dossier du locataire", () => {
    expect(isTenantInsurancePath("insurance/t-1/1766_att.pdf", "t-1")).toBe(true);
    expect(isTenantInsurancePath("insurance/t-2/1766_att.pdf", "t-1")).toBe(false);
    expect(isTenantInsurancePath("insurance/t-1/../t-2/att.pdf", "t-1")).toBe(false);
    expect(isTenantInsurancePath("insurance/t-1/sous/att.pdf", "t-1")).toBe(false);
    expect(isTenantInsurancePath("insurance/t-1/", "t-1")).toBe(false);
    expect(isTenantInsurancePath("documents/soc-1/att.pdf", "t-1")).toBe(false);
    expect(isTenantInsurancePath(null, "t-1")).toBe(false);
  });
});

describe("insuranceStatus", () => {
  it("attestation déposée sans échéance : « Échéance à renseigner » pour le gestionnaire", () => {
    expect(insuranceStatus({ insuranceUploadedAt: NOW, insuranceExpiresAt: null }, NOW)).toEqual({
      label: "Échéance à renseigner",
      variant: "warning",
    });
    expect(insuranceStatus({ insuranceUploadedAt: null, insuranceExpiresAt: null }, NOW).label).toBe("Non renseignée");
  });
  it("valide, bientôt échue, expirée", () => {
    expect(insuranceStatus({ insuranceExpiresAt: new Date("2027-06-30") }, NOW).label).toBe("Valide");
    expect(insuranceStatus({ insuranceExpiresAt: new Date("2027-01-06") }, NOW).label).toBe("Expire dans 20j");
    expect(insuranceStatus({ insuranceExpiresAt: new Date("2026-12-01") }, NOW).label).toBe("Expirée");
  });
});
