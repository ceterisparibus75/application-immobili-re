import { describe, expect, it } from "vitest";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert } from "./lease-renewal-alert";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function lease(leaseType: string, endDate: string, extra: Record<string, unknown> = {}) {
  return { leaseType, status: "EN_COURS", startDate: d("2020-01-01"), endDate: d(endDate), durationMonths: 36, exitDate: null, ...extra };
}

describe("getLeaseRenewalAlert", () => {
  it("bail commercial : fenêtre ouverte à terme − 7 mois (6 mois L145-9 + 1 mois de marge)", () => {
    const l = lease("COMMERCIAL_369", "2027-06-30", { durationMonths: 108 });
    expect(getLeaseRenewalAlert(l, d("2026-11-29"))).toBeNull();
    const alert = getLeaseRenewalAlert(l, d("2026-11-30"));
    expect(alert).not.toBeNull();
    expect(alert?.alertFrom).toEqual(d("2026-11-30"));
    expect(alert?.landlordNoticeMonths).toBe(6);
    expect(alert?.tenantNoticeMonths).toBe(6);
    expect(alert?.landlordDeadline).toEqual(d("2026-12-30"));
    expect(alert?.outcome).toContain("durée indéterminée");
  });

  it("habitation vide : 6 mois côté bailleur, 3 mois côté locataire, alerte à terme − 7 mois", () => {
    const alert = getLeaseRenewalAlert(lease("HABITATION", "2027-07-31"), d("2026-12-31"));
    expect(alert?.landlordNoticeMonths).toBe(6);
    expect(alert?.tenantNoticeMonths).toBe(3);
    expect(alert?.landlordDeadline).toEqual(d("2027-01-31"));
    expect(alert?.outcome).toContain("reconduit tacitement");
    expect(getLeaseRenewalAlert(lease("HABITATION", "2027-07-31"), d("2026-12-30"))).toBeNull();
  });

  it("meublé : 3 mois côté bailleur, alerte à terme − 4 mois", () => {
    const l = lease("MEUBLE", "2027-04-30", { durationMonths: 12 });
    expect(getLeaseRenewalAlert(l, d("2026-12-29"))).toBeNull();
    expect(getLeaseRenewalAlert(l, d("2026-12-30"))?.landlordNoticeMonths).toBe(3);
  });

  it("bail mobilité : pas de congé du bailleur, fin au terme", () => {
    const alert = getLeaseRenewalAlert(lease("MOBILITE", "2027-01-31", { durationMonths: 10 }), d("2026-12-15"));
    expect(alert?.landlordNoticeMonths).toBeNull();
    expect(alert?.landlordDeadline).toBeNull();
    expect(alert?.outcome).toContain("prendra fin à son terme");
    const { message } = formatLeaseRenewalAlert(alert!, { tenantName: "Jean Dupont", lotLabel: "lot A1, Les Lilas" }, d("2026-12-15"));
    expect(message).toContain("Le bailleur ne peut pas donner congé");
    expect(message).toContain("Préavis du locataire : 1 mois.");
  });

  it("bail rural : 18 mois (art. L411-47), alerte à terme − 19 mois", () => {
    const l = lease("RURAL", "2028-07-31", { durationMonths: 108 });
    expect(getLeaseRenewalAlert(l, d("2026-12-30"))).toBeNull();
    const alert = getLeaseRenewalAlert(l, d("2026-12-31"));
    expect(alert?.landlordNoticeMonths).toBe(18);
    expect(alert?.basis).toContain("L411-47");
  });

  it("bail dérogatoire : délai de prudence de 6 mois et rappel de l'art. L145-5", () => {
    const alert = getLeaseRenewalAlert(lease("DEROGATOIRE", "2027-06-30", { durationMonths: 24 }), d("2026-12-15"));
    expect(alert?.landlordNoticeMonths).toBe(6);
    expect(alert?.outcome).toContain("L145-5");
  });

  it("bail sans préavis légal (contrat) : délai de prudence de 6 mois", () => {
    const alert = getLeaseRenewalAlert(lease("PRECAIRE", "2027-06-30"), d("2026-12-15"));
    expect(alert?.landlordNoticeMonths).toBe(6);
    expect(alert?.basis).toContain("prudence");
  });

  it("aucune alerte : saisonnier, bail résilié, locataire sorti, terme dépassé, tacite prolongation", () => {
    const now = d("2026-12-15");
    expect(getLeaseRenewalAlert(lease("SAISONNIER", "2027-01-15"), now)).toBeNull();
    expect(getLeaseRenewalAlert(lease("HABITATION", "2027-01-15", { status: "RESILIE" }), now)).toBeNull();
    expect(getLeaseRenewalAlert(lease("HABITATION", "2027-01-15", { exitDate: d("2026-12-01") }), now)).toBeNull();
    expect(getLeaseRenewalAlert(lease("ETUDIANT", "2026-09-30"), now)).toBeNull();
    expect(getLeaseRenewalAlert(lease("COMMERCIAL_369", "2024-01-01", { durationMonths: 108 }), now)).toBeNull();
  });

  it("habitation reconduite : alerte sur le terme de la période reconduite", () => {
    const alert = getLeaseRenewalAlert(lease("HABITATION", "2024-03-31"), d("2026-12-15"));
    expect(alert?.termEnd).toEqual(d("2027-03-31"));
  });
});

describe("formatLeaseRenewalAlert", () => {
  it("titre au singulier/pluriel et date limite non dépassée", () => {
    const alert = getLeaseRenewalAlert(lease("COMMERCIAL_369", "2027-06-30", { durationMonths: 108 }), d("2026-12-15"))!;
    const { title, message } = formatLeaseRenewalAlert(alert, { tenantName: "SARL Boulangerie", lotLabel: "lot 2, Centre" }, d("2026-12-15"));
    expect(title).toBe("Échéance du bail dans 197 jours");
    expect(message).toContain("Le bail de SARL Boulangerie (lot 2, Centre) arrive à échéance le 30/06/2027.");
    expect(message).toContain("au plus tard le 30/12/2026.");
    expect(message).not.toContain("date dépassée");
    const tomorrow = formatLeaseRenewalAlert(alert, { tenantName: "X", lotLabel: "Y" }, d("2027-06-29"));
    expect(tomorrow.title).toBe("Échéance du bail dans 1 jour");
  });
});
