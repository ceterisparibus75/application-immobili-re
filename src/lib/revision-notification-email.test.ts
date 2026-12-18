import { describe, expect, it, vi } from "vitest";

vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));
vi.mock("@/lib/email-delivery-proof", () => ({ createEmailDeliveryProof: vi.fn() }));

import { buildRevisionNotificationEmail } from "./email";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

const base = {
  to: "t@x.fr",
  tenantName: "Jean Dupont",
  societyName: "SCI Atlas",
  lotLabel: "Les Pins — Lot A1",
  effectiveDate: "01/01/2027",
  effectiveDateValue: d(2027, 1, 1),
  previousRentHT: 800,
  newRentHT: 819.2,
  indexType: "IRL",
  formula: "800 × 145.47/142.06",
  now: d(2026, 12, 8),
};

describe("buildRevisionNotificationEmail (M8)", () => {
  it("habitation : cite l'art. 17-1, jamais L145-37", () => {
    const { html, subject } = buildRevisionNotificationEmail({ ...base, regime: "LOI_1989" });
    expect(html).toContain("17-1");
    expect(html).not.toContain("L. 145-37");
    expect(subject).toContain("Révision de votre loyer");
    expect(html).toContain("sera applicable à compter du 01/01/2027");
  });

  it("effet passé : n'annonce pas une application sur les prochains appels", () => {
    const { html } = buildRevisionNotificationEmail({
      ...base,
      regime: "ECHELLE_MOBILE",
      effectiveDate: "01/10/2026",
      effectiveDateValue: d(2026, 10, 1),
    });
    expect(html).toContain("applicable depuis le 01/10/2026");
    expect(html).not.toContain("prochains appels");
    expect(html).not.toContain("L. 145-37");
  });

  it("triennale : L145-37/38 et mention LRAR / acte", () => {
    const { html, subject } = buildRevisionNotificationEmail({ ...base, regime: "REVISION_TRIENNALE", indexType: "ILC" });
    expect(subject).toContain("Demande de révision triennale");
    expect(html).toContain("L. 145-37");
    expect(html).toContain("lettre recommandée");
  });

  it("triennale avant la demande formelle : courriel d'information sans date d'effet chiffrée", () => {
    const { html, subject } = buildRevisionNotificationEmail({
      ...base, regime: "REVISION_TRIENNALE", indexType: "ILC", effectiveDate: "10/09/2026", triennialInformation: true,
    });
    expect(subject).toContain("Information de révision triennale");
    expect(subject).not.toContain("Demande");
    expect(html).not.toContain("notre demande");
    expect(html).not.toContain("10/09/2026");
    expect(html).toContain("à compter de la demande formée par lettre recommandée avec demande d'avis de réception ou par acte extrajudiciaire");
  });

  it("effet imposé par le courrier (R14) : ni date passée ni régularisation", () => {
    const { html } = buildRevisionNotificationEmail({
      ...base, regime: "LOI_1989", indexType: "IRL", effectiveDate: "01/09/2026", effectiveDateValue: d(2026, 9, 1),
      effectOverride: { row: "À compter de la demande", sentence: "La révision du loyer prend effet à compter de sa demande." },
    });
    expect(html).not.toContain("01/09/2026");
    expect(html).not.toContain("applicable depuis");
    expect(html).not.toContain("régularisation");
  });

  it("habitation, nouvelle demande datée (décision B du 17/12/2026) : titre « Demande », effet à la date de la demande", () => {
    const { subject, html } = buildRevisionNotificationEmail({
      ...base, regime: "LOI_1989", indexType: "IRL", effectiveDate: "10/09/2026", effectiveDateValue: d(2026, 9, 10),
      now: d(2026, 9, 10),
      datedDemand: true,
      effectOverride: {
        row: "10/09/2026 (date de la présente demande)",
        sentence: "En application de l'article 17-1, I de la loi du 6 juillet 1989, la révision prend effet à compter de la présente demande, soit le 10/09/2026.",
      },
    });
    expect(subject).toContain("Demande de révision de votre loyer");
    expect(html).toContain("nous vous demandons la révision annuelle");
    expect(html).toContain("10/09/2026 (date de la présente demande)");
    expect(html).not.toContain("à titre d'information");
    expect(html).not.toContain("régularisation");
    expect(html).not.toContain("applicable depuis");
  });

  it("échelle mobile > +25 % : mention L145-39", () => {
    const { html } = buildRevisionNotificationEmail({
      ...base,
      regime: "ECHELLE_MOBILE",
      indexType: "ILC",
      newRentHT: 1300,
      previousRentHT: 1200,
      lastFixationRentHT: 1000,
    });
    expect(html).toContain("L. 145-39");
  });

  it("pièce jointe annoncée", () => {
    const { html } = buildRevisionNotificationEmail({
      ...base,
      regime: "LOI_1989",
      pdfAttachment: { filename: "c.pdf", content: Buffer.from("x") },
    });
    expect(html).toContain("pièce jointe");
  });
});
