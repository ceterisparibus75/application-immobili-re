import { describe, it, expect, vi, beforeEach } from "vitest";

const mockEmailsSend = vi.hoisted(() => vi.fn());
const mockCreateEmailDeliveryProof = vi.hoisted(() => vi.fn().mockResolvedValue({ id: "proof-1" }));
const mockMarkSent = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockMarkFailed = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockMarkUncertain = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockFillReserved = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock("resend", () => {
  const send = mockEmailsSend;
  return {
    Resend: class {
      emails = { send };
    },
  };
});
vi.mock("@/lib/email-delivery-proof", () => ({
  createEmailDeliveryProof: mockCreateEmailDeliveryProof,
  markEmailDeliveryProofSent: mockMarkSent,
  markEmailDeliveryProofFailed: mockMarkFailed,
  markEmailDeliveryProofUncertain: mockMarkUncertain,
  fillReservedEmailDeliveryProof: mockFillReserved,
  EMAIL_PROOF_TAG: "mygestia_proof",
}));

import {
  sendMail,
  sendReminderEmail,
  sendInvoiceEmail,
  sendReceiptEmail,
  sendSignupCodeEmail,
  sendPasswordResetEmail,
  sendNewUserEmail,
  sendNewUserInviteEmail,
  sendWelcomeEmail,
  sendPortalActivationEmail,
  sendPortalLoginCodeEmail,
  sendInsuranceReminderEmail,
  sendInsuranceExpiryMissingEmail,
  sendDataroomDocumentAddedEmail,
  sendDataroomAccessEmail,
  sendInvoiceReminderEmail,
  sendConsolidatedReportEmail,
  sendLetterEmail,
  sendWelcomeTrialEmail,
  sendChargeStatementEmail,
  sendNewTicketEmail,
  sendDraftsReadyEmail,
} from "./email";

// Réseau interdit dans les tests (règle du 17/12/2026) : si la simulation de « resend » ne
// s'appliquait pas (node_modules en lien symbolique), le SDK réel échouerait ici sans sortir.
vi.stubGlobal("fetch", async (input: unknown) => {
  throw new Error(`Appel réseau interdit dans les tests : ${String(input)}`);
});
process.env.RESEND_BASE_URL = "http://resend.invalid";

beforeEach(() => {
  vi.clearAllMocks();
  mockEmailsSend.mockResolvedValue({ data: { id: "email-123" }, error: null });
  mockCreateEmailDeliveryProof.mockResolvedValue({ id: "proof-1" });
  mockFillReserved.mockResolvedValue(true);
});

// ── Société et adresses de démonstration (audit A264) ─────────

describe("sendMail — démonstration", () => {
  it("n'envoie rien vers une adresse de démonstration", async () => {
    const result = await sendMail("demo-locataire@mygestia.example", "Appel de loyer", "<p>x</p>");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/démonstration/);
    expect(mockEmailsSend).not.toHaveBeenCalled();
  });

  it("n'envoie rien depuis la société de démonstration, même vers une vraie adresse, et ne crée aucune preuve", async () => {
    const { prismaMock } = await import("@/test/mocks/prisma");
    prismaMock.society.findFirst.mockResolvedValueOnce({ id: "demo-soc" } as never);
    const result = await sendMail("vrai@locataire.fr", "Appel de loyer", "<p>x</p>", undefined, undefined, undefined, {
      societyId: "demo-soc",
    } as never);
    expect(result.success).toBe(false);
    expect(mockEmailsSend).not.toHaveBeenCalled();
    expect(mockCreateEmailDeliveryProof).not.toHaveBeenCalled();
    expect(prismaMock.society.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "demo-soc", isDemo: true } })
    );
  });
});

// ── sendMail ───────────────────────────────────────────────────

describe("sendMail", () => {
  it("retourne success:true avec l'emailId en cas de succès", async () => {
    const result = await sendMail("to@example.com", "Sujet test", "<p>Contenu</p>");
    expect(result.success).toBe(true);
    expect(result.emailId).toBe("email-123");
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "to@example.com",
        subject: "Sujet test",
        html: "<p>Contenu</p>",
      })
    );
  });

  it("retourne success:false si Resend retourne une erreur", async () => {
    mockEmailsSend.mockResolvedValue({ data: null, error: { message: "Invalid API key" } });

    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>");
    expect(result.success).toBe(false);
    expect(result.error).toBe("Invalid API key");
  });

  it("crée une preuve d'échec si Resend refuse l'envoi avec un contexte juridique", async () => {
    mockEmailsSend.mockResolvedValue({ data: null, error: { message: "Invalid API key" } });

    const result = await sendMail(
      "to@example.com",
      "Sujet échec",
      "<p>Test</p>",
      undefined,
      undefined,
      undefined,
      {
        societyId: "soc-1",
        sentById: "user-1",
        entityType: "INVOICE",
        entityId: "invoice-1",
        invoiceId: "invoice-1",
      }
    );

    expect(result.success).toBe(false);
    expect(result.proofId).toBe("proof-1");
    // A230 : preuve créée « en cours d'envoi » avant l'appel, puis passée en échec.
    expect(mockCreateEmailDeliveryProof).toHaveBeenCalledWith(
      expect.objectContaining({ status: "SENDING", providerMessageId: null })
    );
    expect(mockMarkFailed).toHaveBeenCalledWith("proof-1", "Invalid API key");
  });

  it("retourne success:false si une exception est levée", async () => {
    mockEmailsSend.mockRejectedValue(new Error("Network error"));

    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Network error");
  });

  it("exception sans réponse de la messagerie : issue signalée incertaine (relecture R13)", async () => {
    mockEmailsSend.mockRejectedValue(new Error("délai dépassé"));
    const ctx = { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1" };
    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, undefined, ctx);
    expect(result).toMatchObject({ success: false, uncertain: true, proofId: "proof-1" });
    // Sans option : comportement historique, preuve en échec.
    expect(mockMarkFailed).toHaveBeenCalled();
    expect(mockMarkUncertain).not.toHaveBeenCalled();
  });

  it("option keepProofPendingWhenUncertain : la preuve reste en cours d'envoi (pas d'échec terminal)", async () => {
    mockEmailsSend.mockRejectedValue(new Error("délai dépassé"));
    mockMarkFailed.mockClear();
    const ctx = { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1" };
    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, undefined, ctx, undefined, {
      keepProofPendingWhenUncertain: true,
    });
    expect(result.uncertain).toBe(true);
    expect(mockMarkFailed).not.toHaveBeenCalled();
    expect(mockMarkUncertain).toHaveBeenCalledWith("proof-1", expect.stringContaining("Issue incertaine"));
  });

  // Décision A du 17/12/2026 : preuve de réservation complétée, jamais de seconde preuve.
  it("preuve réservée : complétée avec le courriel, puis envoi sous sa clé d'idempotence", async () => {
    const ctx = { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1" };
    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, undefined, ctx, undefined, {
      keepProofPendingWhenUncertain: true,
      reservedProofId: "res-1",
    });
    expect(result).toMatchObject({ success: true, proofId: "res-1", emailId: "email-123" });
    expect(mockCreateEmailDeliveryProof).not.toHaveBeenCalled();
    expect(mockFillReserved).toHaveBeenCalledWith("res-1", expect.objectContaining({ subject: "Sujet", html: "<p>Test</p>" }));
    expect(mockEmailsSend.mock.calls[0][1]).toEqual({ idempotencyKey: "mygestia-proof-res-1" });
    expect(mockMarkSent).toHaveBeenCalledWith("res-1", "email-123", { keepSentAt: false });
  });

  it("preuve réservée impossible à compléter : rien n'est envoyé (notSent)", async () => {
    for (const failure of [() => mockFillReserved.mockResolvedValueOnce(false), () => mockFillReserved.mockRejectedValueOnce(new Error("base"))]) {
      mockEmailsSend.mockClear();
      failure();
      const ctx = { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1" };
      const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, undefined, ctx, undefined, {
        reservedProofId: "res-1",
      });
      expect(result).toMatchObject({ success: false, notSent: true });
      expect(result.uncertain).toBeUndefined();
      expect(mockEmailsSend).not.toHaveBeenCalled();
      expect(mockCreateEmailDeliveryProof).not.toHaveBeenCalled();
    }
  });

  // Relecture R15 : « Renvoyer » un envoi incertain dans les 24 h = même preuve, même clé.
  it("reprise d'un envoi incertain : même clé d'idempotence, aucune preuve créée ni complétée", async () => {
    const { resendUncertainEmailDeliveryProof } = await import("./email");
    const result = await resendUncertainEmailDeliveryProof({
      proofId: "pu", societyId: "soc-1", to: "to@example.com", subject: "Sujet", html: "<p>Origine</p>", replyTo: "r@example.com",
    });
    expect(result).toMatchObject({ success: true, proofId: "pu", emailId: "email-123" });
    expect(mockCreateEmailDeliveryProof).not.toHaveBeenCalled();
    expect(mockFillReserved).not.toHaveBeenCalled();
    expect(mockEmailsSend.mock.calls[0][0]).toMatchObject({ subject: "Sujet", html: "<p>Origine</p>", replyTo: "r@example.com" });
    expect(mockEmailsSend.mock.calls[0][1]).toEqual({ idempotencyKey: "mygestia-proof-pu" });
    expect(mockMarkSent).toHaveBeenCalledWith("pu", "email-123", { keepSentAt: true });
  });

  it("reprise d'un envoi incertain : un conflit d'idempotence (409) ou un refus reste incertain, jamais en échec", async () => {
    const { resendUncertainEmailDeliveryProof } = await import("./email");
    for (const error of [
      { name: "invalid_idempotent_request", message: "Clé déjà utilisée", statusCode: 409 },
      { name: "concurrent_idempotent_requests", message: "En cours", statusCode: 409 },
      { name: "validation_error", message: "Invalide", statusCode: 422 },
    ]) {
      mockMarkFailed.mockClear();
      mockEmailsSend.mockResolvedValueOnce({ data: null, error });
      const result = await resendUncertainEmailDeliveryProof({ proofId: "pu", societyId: "soc-1", to: "to@example.com", subject: "S", html: "<p>x</p>" });
      expect(result).toMatchObject({ success: false, uncertain: true, proofId: "pu" });
      expect(mockMarkFailed).not.toHaveBeenCalled();
    }
  });

  // Relecture R16.
  it("I1 : seule l'écriture conditionnelle SENDING → SENT de cet appel donne proofTransitioned", async () => {
    const { resendUncertainEmailDeliveryProof } = await import("./email");
    mockMarkSent.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const first = await resendUncertainEmailDeliveryProof({ proofId: "pu", societyId: "soc-1", to: "to@example.com", subject: "S", html: "<p>x</p>" });
    const second = await resendUncertainEmailDeliveryProof({ proofId: "pu", societyId: "soc-1", to: "to@example.com", subject: "S", html: "<p>x</p>" });
    expect(first.proofTransitioned).toBe(true);
    expect(second.proofTransitioned).toBe(false);
    // m1 : une reprise garde la date d'envoi d'origine.
    expect(mockMarkSent).toHaveBeenCalledWith("pu", "email-123", { keepSentAt: true });
  });

  it("m2 : la reprise réutilise l'expéditeur inscrit sur la preuve ; l'envoi réservé l'y inscrit", async () => {
    const { resendUncertainEmailDeliveryProof } = await import("./email");
    await resendUncertainEmailDeliveryProof({
      proofId: "pu", societyId: "soc-1", to: "to@example.com", subject: "S", html: "<p>x</p>", sender: "\"SCI\" <sci@exemple.fr>",
    });
    expect(mockEmailsSend.mock.calls[0][0].from).toBe("\"SCI\" <sci@exemple.fr>");
    const ctx = { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1", evidence: { isDemand: true } };
    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, undefined, ctx, undefined, { reservedProofId: "res-1" });
    expect(mockFillReserved).toHaveBeenCalledWith("res-1", expect.objectContaining({ evidence: { isDemand: true, sender: result.sender } }));
    expect(mockEmailsSend.mock.calls[1][0].from).toBe(result.sender);
  });

  it("m2 : le code du conflit d'idempotence est rendu à l'appelant", async () => {
    const { resendUncertainEmailDeliveryProof } = await import("./email");
    mockEmailsSend.mockResolvedValueOnce({ data: null, error: { name: "invalid_idempotent_request", message: "Contenu différent", statusCode: 409 } });
    const result = await resendUncertainEmailDeliveryProof({ proofId: "pu", societyId: "soc-1", to: "to@example.com", subject: "S", html: "<p>x</p>" });
    expect(result).toMatchObject({ success: false, uncertain: true, errorCode: "invalid_idempotent_request" });
  });

  it("refus explicite de la messagerie : jamais incertain", async () => {
    mockEmailsSend.mockResolvedValue({ data: null, error: { message: "Invalid API key" } });
    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>");
    expect(result.success).toBe(false);
    expect(result.uncertain).toBeUndefined();
  });

  it("chemin d'archive d'une pièce jointe inscrit sur la preuve dès sa création (A537)", async () => {
    mockEmailsSend.mockResolvedValue({ data: { id: "em-1" }, error: null });
    await sendMail(
      "to@example.com", "Sujet", "<p>Test</p>",
      [{ filename: "c.pdf", content: Buffer.from("%PDF"), storagePath: "leases/soc-1/revisions/2026/x_c.pdf" }],
      undefined, undefined, { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1" },
    );
    expect(mockCreateEmailDeliveryProof).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [expect.objectContaining({ storagePath: "leases/soc-1/revisions/2026/x_c.pdf" })],
      }),
    );
  });

  it("inclut les pièces jointes si fournies", async () => {
    const attachment = { filename: "test.pdf", content: Buffer.from("pdf content") };

    await sendMail("to@example.com", "Sujet", "<p>Test</p>", [attachment]);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [expect.objectContaining({ filename: "test.pdf" })],
      })
    );
  });

  it("inclut les BCC si fournis", async () => {
    await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, ["bcc@example.com"]);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ bcc: ["bcc@example.com"] })
    );
  });

  it("normalise bcc string (non-array) en tableau → B15 arm0 arm1 (Array.isArray false)", async () => {
    await sendMail("to@example.com", "Sujet", "<p>Test</p>", undefined, undefined, "bcc@example.com");
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ bcc: ["bcc@example.com"] })
    );
  });

  it("retourne success:false si l'erreur Resend n'a pas de .message → B20 arm1 L237", async () => {
    mockEmailsSend.mockResolvedValue({ data: null, error: { code: "RATE_LIMIT" } });
    const result = await sendMail("to@example.com", "Sujet", "<p>Test</p>");
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("crée une preuve d'envoi si un contexte juridique est fourni", async () => {
    const attachment = { filename: "facture.pdf", content: Buffer.from("pdf") };

    const result = await sendMail(
      "to@example.com",
      "Sujet preuve",
      "<p>Contenu exact</p>",
      [attachment],
      "reply@example.com",
      ["bcc@example.com"],
      {
        societyId: "soc-1",
        sentById: "user-1",
        entityType: "INVOICE",
        entityId: "invoice-1",
        invoiceId: "invoice-1",
        recipientName: "Jean Dupont",
        evidence: { source: "test" },
      }
    );

    expect(result.success).toBe(true);
    expect(result.proofId).toBe("proof-1");
    expect(mockCreateEmailDeliveryProof).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "soc-1",
        sentById: "user-1",
        entityType: "INVOICE",
        entityId: "invoice-1",
        invoiceId: "invoice-1",
        recipientEmail: "to@example.com",
        recipientName: "Jean Dupont",
        subject: "Sujet preuve",
        html: "<p>Contenu exact</p>",
        providerMessageId: null,
        status: "SENDING",
        replyTo: "reply@example.com",
        bcc: ["bcc@example.com"],
        attachments: [expect.objectContaining({ filename: "facture.pdf" })],
        evidence: { source: "test" },
      })
    );
    expect(mockMarkSent).toHaveBeenCalledWith("proof-1", "email-123", { keepSentAt: false });
  });

  it("A230 — la preuve existe avant l'appel à Resend et son identifiant part en tag : un événement immédiat la retrouve", async () => {
    const result = await sendMail("to@example.com", "Sujet", "<p>x</p>", undefined, undefined, undefined, {
      societyId: "soc-1",
      entityType: "INVOICE",
      invoiceId: "invoice-1",
    });

    expect(result).toMatchObject({ success: true, proofId: "proof-1", emailId: "email-123" });
    expect(mockCreateEmailDeliveryProof.mock.invocationCallOrder[0]).toBeLessThan(mockEmailsSend.mock.invocationCallOrder[0]);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [{ name: "mygestia_proof", value: "proof-1" }] }),
      { idempotencyKey: "mygestia-proof-proof-1" },
    );
    expect(mockMarkSent).toHaveBeenCalledWith("proof-1", "email-123", { keepSentAt: false });
  });

  it("A230 — si la preuve ne peut pas être créée avant, l'envoi part quand même et la preuve est créée après", async () => {
    mockCreateEmailDeliveryProof.mockRejectedValueOnce(new Error("base indisponible")).mockResolvedValueOnce({ id: "proof-2" });

    const result = await sendMail("to@example.com", "Sujet", "<p>x</p>", undefined, undefined, undefined, {
      societyId: "soc-1",
      entityType: "INVOICE",
    });

    expect(result).toMatchObject({ success: true, proofId: "proof-2" });
    expect(mockCreateEmailDeliveryProof).toHaveBeenLastCalledWith(expect.objectContaining({ providerMessageId: "email-123", status: "SENT" }));
  });
});

describe("sendConsolidatedReportEmail — clé d'idempotence stable (A362)", () => {
  const params = {
    to: "a@test.fr",
    scheduleName: "Suivi",
    frequencyLabel: "Mensuel",
    reportLabels: ["Suivi mensuel"],
    societyName: "SCI",
    attachment: { filename: "r.pdf", content: Buffer.from("pdf") },
    proofContext: { societyId: "soc-1", entityType: "REPORT_SCHEDULE", entityId: "s1:M:2026-04" },
    idempotencyKey: "report:s1:M:2026-04:a@test.fr",
  };

  it("envoie avec la clé fournie, pas la clé par preuve", async () => {
    await sendConsolidatedReportEmail(params);
    expect(mockEmailsSend).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: "report:s1:M:2026-04:a@test.fr" });
  });

  it("réponse perdue (aucun code HTTP) : preuve laissée en cours d'envoi, résultat incertain", async () => {
    mockEmailsSend.mockResolvedValueOnce({ data: null, error: { name: "application_error", statusCode: null, message: "Unable to fetch data" } });
    const result = await sendConsolidatedReportEmail(params);
    expect(result).toMatchObject({ success: false, uncertain: true, proofId: "proof-1" });
    expect(mockMarkFailed).not.toHaveBeenCalled();
  });

  it("refus explicite (code HTTP) : preuve en échec, résultat certain", async () => {
    mockEmailsSend.mockResolvedValueOnce({ data: null, error: { name: "validation_error", statusCode: 422, message: "Adresse invalide" } });
    const result = await sendConsolidatedReportEmail(params);
    expect(result.success).toBe(false);
    expect(result).not.toHaveProperty("uncertain");
    expect(mockMarkFailed).toHaveBeenCalledWith("proof-1", "Adresse invalide");
  });

  it("sans clé stable, une réponse perdue reste un échec (autres envois inchangés)", async () => {
    mockEmailsSend.mockResolvedValueOnce({ data: null, error: { name: "application_error", statusCode: null, message: "Unable to fetch data" } });
    const result = await sendConsolidatedReportEmail({ ...params, idempotencyKey: undefined });
    expect(result).not.toHaveProperty("uncertain");
    expect(mockMarkFailed).toHaveBeenCalled();
  });
});

// ── sendReminderEmail ──────────────────────────────────────────

describe("sendReminderEmail", () => {
  const baseParams = {
    to: "locataire@example.com",
    tenantName: "Jean Dupont",
    amount: 850,
    dueDate: "05/01/2025",
    invoiceRef: "FAC-2025-001",
    societyName: "SCI Test",
    reminderLevel: 1 as const,
  };

  it("envoie un rappel amiable (niveau 1)", async () => {
    const result = await sendReminderEmail(baseParams);
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "locataire@example.com",
        subject: expect.stringContaining("FAC-2025-001"),
      })
    );
  });

  it("envoie une mise en demeure (niveau 3)", async () => {
    const result = await sendReminderEmail({ ...baseParams, reminderLevel: 3 });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ subject: expect.stringContaining("Mise en demeure") })
    );
  });

  it("retourne success:false si Resend échoue", async () => {
    mockEmailsSend.mockResolvedValue({ data: null, error: { message: "Rate limit" } });

    const result = await sendReminderEmail(baseParams);
    expect(result.success).toBe(false);
  });

  it("envoie une relance formelle (niveau 2) → B22 arm0 + B25 arm0 (badge amber, para relance)", async () => {
    const result = await sendReminderEmail({ ...baseParams, reminderLevel: 2 });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining("Relance formelle") })
    );
  });

  it("inclut le contactEmail dans le corps si fourni → B26 arm0 L285", async () => {
    const result = await sendReminderEmail({ ...baseParams, contactEmail: "contact@sci.fr" });
    expect(result.success).toBe(true);
    const html: string = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0].html;
    expect(html).toContain("contact@sci.fr");
  });
});

// ── sendInvoiceEmail ───────────────────────────────────────────

describe("sendDraftsReadyEmail — périodes à générer à la main (relecture R13, 16/12/2026)", () => {
  const gaps = [
    { tenantName: "Locataire A", lotLabel: "Essai - Lot 1", from: new Date(2025, 0, 1), to: new Date(2026, 0, 31), kind: "sans-appel" as const },
    { tenantName: "Locataire B", lotLabel: "Essai - Lot 2", from: new Date(2026, 11, 1), to: new Date(2026, 11, 31), kind: "partiel" as const },
  ];

  it("sans brouillon : alerte seule, objet et titre dédiés, aucun tableau ni texte de reprise", async () => {
    await sendDraftsReadyEmail({ to: "gestion@example.org", recipientName: null, societyName: "SCI Essai", drafts: [], gaps, resend: true });
    const sent = mockEmailsSend.mock.calls[0]![0] as { subject: string; html: string };
    expect(sent.subject).toBe("Appels de loyer à générer à la main — SCI Essai");
    expect(sent.html).toContain("Sans appel de loyer depuis plus de 3 mois");
    expect(sent.html).toContain("Partiellement facturées");
    expect(sent.html).not.toContain("<table width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" role=\"presentation\" style=\"border:1px solid");
    expect(sent.html).not.toContain("courriel précédent");
    expect(sent.html).not.toContain("0 brouillon");
  });

  it("brouillon automatique supprimé (décision du 16/12/2026) : rubrique « À vérifier » avec la date de suppression", async () => {
    await sendDraftsReadyEmail({
      to: "gestion@example.org", recipientName: null, societyName: "SCI Essai", drafts: [],
      deleted: [{ tenantName: "Locataire D", lotLabel: "Essai - Lot 4", from: new Date(2027, 0, 1), to: new Date(2027, 0, 31), deletedAt: new Date("2026-12-17T14:00:00Z") }],
    });
    const sent = mockEmailsSend.mock.calls[0]![0] as { subject: string; html: string };
    expect(sent.subject).toBe("Appels de loyer à vérifier — SCI Essai");
    expect(sent.html).toContain("À vérifier.");
    expect(sent.html).toContain("brouillon supprimé le 17/12/2026");
    expect(sent.html).toContain("ne seront plus créées automatiquement");
  });

  it("brouillon à échéance passée (décision du 16/12/2026, « Échéance d'origine ») : signalé déjà échu, relances habituelles annoncées", async () => {
    await sendDraftsReadyEmail({
      to: "gestion@example.org", recipientName: null, societyName: "SCI Essai",
      drafts: [{ invoiceNumber: null, tenantName: "Locataire E", lotLabel: "Essai - Lot 5", dueDate: new Date(2026, 2, 1), totalTTC: 1200, retroactive: true }],
    });
    const sent = mockEmailsSend.mock.calls[0]![0] as { html: string };
    expect(sent.html).toContain("déjà échu");
    expect(sent.html).toContain("échéance d'origine");
    expect(sent.html).toContain("scénario de relance habituel");
  });

  it("avec brouillons : les deux rubriques accompagnent le tableau", async () => {
    await sendDraftsReadyEmail({
      to: "gestion@example.org", recipientName: null, societyName: "SCI Essai", gaps: [gaps[1]!],
      drafts: [{ invoiceNumber: null, tenantName: "Locataire C", lotLabel: "Essai - Lot 3", dueDate: new Date(2027, 0, 1), totalTTC: 1200 }],
    });
    const sent = mockEmailsSend.mock.calls[0]![0] as { subject: string; html: string };
    expect(sent.subject).toBe("1 brouillon à valider — SCI Essai");
    expect(sent.html).toContain("Partiellement facturées");
    expect(sent.html).not.toContain("Sans appel de loyer depuis plus de 3 mois");
  });

  it("relecture R16 — la clé d'idempotence fournie part à Resend (alerte seule comme courriel avec brouillons) ; sans clé, aucun 2e argument", async () => {
    await sendDraftsReadyEmail({ to: "gestion@example.org", recipientName: null, societyName: "SCI Essai", drafts: [], gaps, idempotencyKey: "mygestia-brouillons-abc" });
    await sendDraftsReadyEmail({
      to: "gestion@example.org", recipientName: null, societyName: "SCI Essai", idempotencyKey: "mygestia-brouillons-def",
      drafts: [{ invoiceNumber: null, tenantName: "Locataire C", lotLabel: "Essai - Lot 3", dueDate: new Date(2027, 0, 1), totalTTC: 1200 }],
    });
    await sendDraftsReadyEmail({ to: "gestion@example.org", recipientName: null, societyName: "SCI Essai", drafts: [], gaps });
    expect(mockEmailsSend.mock.calls[0]![1]).toEqual({ idempotencyKey: "mygestia-brouillons-abc" });
    expect(mockEmailsSend.mock.calls[1]![1]).toEqual({ idempotencyKey: "mygestia-brouillons-def" });
    expect(mockEmailsSend.mock.calls[2]![1]).toBeUndefined();
  });
});

describe("sendInvoiceEmail", () => {
  it("envoie la facture avec succès", async () => {
    const result = await sendInvoiceEmail({
      to: "locataire@example.com",
      tenantName: "Jean Dupont",
      invoiceRef: "FAC-2025-001",
      amount: 850,
      dueDate: "05/01/2025",
      period: "janvier 2025",
      societyName: "SCI Test",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "locataire@example.com",
        subject: expect.stringContaining("FAC-2025-001"),
      })
    );
  });

  it("inclut la pièce jointe PDF si pdfAttachment fourni → B28 arm0 L336", async () => {
    const result = await sendInvoiceEmail({
      to: "locataire@example.com",
      tenantName: "Jean Dupont",
      invoiceRef: "FAC-2025-002",
      amount: 850,
      dueDate: "05/01/2025",
      period: "janvier 2025",
      societyName: "SCI Test",
      pdfAttachment: { filename: "fac-2025-002.pdf", content: Buffer.from("fake-pdf") },
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: expect.arrayContaining([expect.objectContaining({ filename: "fac-2025-002.pdf" })]),
      })
    );
  });
});

// ── sendChargeStatementEmail ──────────────────────────────────

describe("sendChargeStatementEmail", () => {
  it("envoie le décompte de charges avec les textes accentués et l'apostrophe lisible", async () => {
    const result = await sendChargeStatementEmail({
      to: "locataire@example.com",
      tenantName: "Locataire test",
      societyName: "SCI Test",
      fiscalYear: 2026,
      balance: 160.75,
      pdfBuffer: Buffer.from("fake-pdf"),
    });

    expect(result.success).toBe(true);
    const payload = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0];
    const html = String(payload.html);

    expect(payload.subject).toBe("Décompte annuel de charges 2026 — Locataire test");
    expect(html).toContain("Décompte de charges 2026");
    expect(html).toContain("Votre décompte annuel de charges pour l'exercice");
    expect(html).toContain("pièce jointe");
    expect(html).toContain("Complément calculé");
    expect(html).toContain("Le détail des charges récupérables et des provisions appelées");
    expect(html).not.toContain("&apos;");
  });
});

// ── sendReceiptEmail ───────────────────────────────────────────

describe("sendReceiptEmail", () => {
  it("envoie la quittance avec succès", async () => {
    const result = await sendReceiptEmail({
      to: "locataire@example.com",
      tenantName: "Jean Dupont",
      invoiceRef: "QUI-2025-001",
      amount: 850,
      period: "janvier 2025",
      paidAt: "10/01/2025",
      societyName: "SCI Test",
    });
    expect(result.success).toBe(true);
  });

  it("inclut la pièce jointe PDF si pdfAttachment fourni → B29 arm0 L370 + B30 arm0 L379", async () => {
    const result = await sendReceiptEmail({
      to: "locataire@example.com",
      tenantName: "Jean Dupont",
      invoiceRef: "QUI-2025-002",
      amount: 850,
      period: "janvier 2025",
      paidAt: "10/01/2025",
      societyName: "SCI Test",
      pdfAttachment: { filename: "qui-2025-002.pdf", content: Buffer.from("fake-pdf") },
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: expect.arrayContaining([expect.objectContaining({ filename: "qui-2025-002.pdf" })]),
      })
    );
  });
});

// ── sendSignupCodeEmail ────────────────────────────────────────

describe("sendSignupCodeEmail", () => {
  it("envoie le code d'inscription avec succès", async () => {
    const result = await sendSignupCodeEmail({
      to: "nouveau@example.com",
      name: "Jean Dupont",
      code: "123456",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "nouveau@example.com" })
    );
  });
});

// ── sendPasswordResetEmail ─────────────────────────────────────

describe("sendPasswordResetEmail", () => {
  it("envoie l'email de réinitialisation avec succès", async () => {
    const result = await sendPasswordResetEmail({
      to: "user@example.com",
      name: "Dupont",
      resetUrl: "https://app.example.com/reset-password?token=reset-token-abc",
    });
    expect(result.success).toBe(true);
  });
});

// ── sendNewUserEmail ───────────────────────────────────────────

describe("sendNewUserEmail", () => {
  it("envoie les identifiants au nouvel utilisateur avec succès", async () => {
    const result = await sendNewUserEmail({
      to: "user@example.com",
      name: "Alice Martin",
      email: "user@example.com",
      password: "Passw0rd!",
      appUrl: "https://app.example.com",
      societyName: "SCI Test",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "user@example.com" })
    );
  });

  it("fonctionne sans societyName (optionnel) → B31 arm1 L424", async () => {
    const result = await sendNewUserEmail({
      to: "user@example.com",
      name: "Alice Martin",
      email: "user@example.com",
      password: "Passw0rd!",
      appUrl: "https://app.example.com",
    });
    expect(result.success).toBe(true);
  });
});

// ── sendNewUserInviteEmail ─────────────────────────────────────

describe("sendNewUserInviteEmail", () => {
  it("envoie l'invitation avec lien de création de mot de passe", async () => {
    const result = await sendNewUserInviteEmail({
      to: "invite@example.com",
      name: "Bob Dupont",
      email: "invite@example.com",
      resetUrl: "https://app.example.com/set-password?token=abc",
      appUrl: "https://app.example.com",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "invite@example.com",
        subject: expect.stringContaining("Activez votre compte"),
      })
    );
  });

  it("inclut la société si societyName fourni → B32 arm0 L455", async () => {
    const result = await sendNewUserInviteEmail({
      to: "invite@example.com",
      name: "Bob Dupont",
      email: "invite@example.com",
      resetUrl: "https://app.example.com/set-password?token=abc",
      appUrl: "https://app.example.com",
      societyName: "SCI Test",
    });
    expect(result.success).toBe(true);
    const html: string = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0].html;
    expect(html).toContain("SCI Test");
  });
});

// ── sendWelcomeEmail ───────────────────────────────────────────

describe("sendWelcomeEmail", () => {
  it("envoie l'email de bienvenue locataire avec succès", async () => {
    const result = await sendWelcomeEmail({
      to: "locataire@example.com",
      tenantName: "Marie Curie",
      propertyAddress: "12 rue de la Paix, Paris",
      leaseStart: "01/02/2026",
      monthlyRent: 900,
      societyName: "SCI Patrimoine",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "locataire@example.com" })
    );
  });

  it("inclut le contactEmail dans le corps si fourni → B33 arm0 L494", async () => {
    const result = await sendWelcomeEmail({
      to: "locataire@example.com",
      tenantName: "Marie Curie",
      propertyAddress: "12 rue de la Paix, Paris",
      leaseStart: "01/02/2026",
      monthlyRent: 900,
      societyName: "SCI Patrimoine",
      contactEmail: "gestion@sci.fr",
    });
    expect(result.success).toBe(true);
    const html: string = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0].html;
    expect(html).toContain("gestion@sci.fr");
  });

  it("inclut le lien permanent vers le portail locataire", async () => {
    await sendWelcomeEmail({
      to: "locataire@example.com",
      tenantName: "Marie Curie",
      propertyAddress: "12 rue de la Paix, Paris",
      leaseStart: "01/02/2026",
      monthlyRent: 900,
      societyName: "SCI Patrimoine",
    });
    const html: string = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0].html;
    expect(html).toContain("/portal");
  });
});

// ── sendPortalActivationEmail ──────────────────────────────────

describe("sendPortalActivationEmail", () => {
  it("envoie le code d'activation du portail locataire", async () => {
    const result = await sendPortalActivationEmail({
      to: "tenant@example.com",
      tenantName: "Jean Valjean",
      activationCode: "A1B2C3",
      portalUrl: "https://portal.example.com",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining("espace locataire"),
      })
    );
  });
});

// ── sendPortalLoginCodeEmail ───────────────────────────────────

describe("sendPortalLoginCodeEmail", () => {
  it("envoie le code de connexion OTP au portail", async () => {
    const result = await sendPortalLoginCodeEmail({
      to: "tenant@example.com",
      tenantName: "Jean Valjean",
      code: "748291",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining("Code de connexion"),
      })
    );
  });
});

// ── sendInsuranceReminderEmail ─────────────────────────────────

describe("sendInsuranceReminderEmail", () => {
  it("envoie le rappel d'attestation d'assurance", async () => {
    const result = await sendInsuranceReminderEmail({
      to: "tenant@example.com",
      tenantName: "Sophie Martin",
      societyName: "SCI Test",
      portalUrl: "https://portal.example.com",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining("assurance"),
      })
    );
  });
});

describe("sendInsuranceExpiryMissingEmail", () => {
  it("invite à redéposer l'attestation avec sa date, avec le texte du portail", async () => {
    const result = await sendInsuranceExpiryMissingEmail({
      to: "tenant@example.com",
      tenantName: "Sophie Martin",
      societyName: "SCI Test",
      portalUrl: "https://portal.example.com",
    });
    expect(result.success).toBe(true);
    const sent = mockEmailsSend.mock.calls.at(-1)?.[0] as { subject: string; html: string };
    expect(sent.subject).toContain("échéance");
    expect(sent.html).toContain("Échéance à renseigner : déposez à nouveau votre attestation en indiquant sa date d&#39;échéance.");
    expect(sent.html).toContain("https://portal.example.com/portal/assurance");
  });
});

// ── sendDataroomDocumentAddedEmail ─────────────────────────────

describe("sendDataroomDocumentAddedEmail", () => {
  it("notifie l'ajout d'un document dans une dataroom", async () => {
    const result = await sendDataroomDocumentAddedEmail({
      to: "investor@example.com",
      recipientName: "Paul Investor",
      dataroomName: "SCI Patrimoine — Due Diligence",
      documentName: "Bilan 2025.pdf",
      documentCount: 5,
      dataroomUrl: "https://app.example.com/dataroom/dr-1",
      societyName: "SCI Patrimoine",
      sharedByName: "Maxime Langet",
      sharedByEmail: "maxime@example.com",
    });
    expect(result.success).toBe(true);
    const lastEmail = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0];
    expect(lastEmail.subject).toContain("nouveau document");
    const html: string = lastEmail.html;
    expect(html).toContain("SCI Patrimoine — Due Diligence");
    expect(html).toContain("Maxime Langet");
    expect(html).toContain("maxime@example.com");
  });

  it("fonctionne sans recipientName (null)", async () => {
    const result = await sendDataroomDocumentAddedEmail({
      to: "anon@example.com",
      recipientName: null,
      dataroomName: "Dataroom",
      documentName: "doc.pdf",
      documentCount: 1,
      dataroomUrl: "https://app.example.com/dataroom/dr-2",
      societyName: "SCI Test",
    });
    expect(result.success).toBe(true);
  });
});

// ── sendDataroomAccessEmail ────────────────────────────────────

describe("sendDataroomAccessEmail", () => {
  it("notifie l'accès à une dataroom avec email et IP", async () => {
    const result = await sendDataroomAccessEmail({
      to: "owner@example.com",
      dataroomName: "Due Diligence 2026",
      viewerIp: "192.168.1.1",
      viewerEmail: "viewer@example.com",
      accessedAt: "25/04/2026 à 10h30",
      dataroomUrl: "https://app.example.com/dataroom/dr-1",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining("Dataroom"),
      })
    );
  });

  it("fonctionne sans viewerIp ni viewerEmail (null) → B35 arm1 L649 + B36 arm1 L650", async () => {
    const result = await sendDataroomAccessEmail({
      to: "owner@example.com",
      dataroomName: "Due Diligence 2026",
      viewerIp: null,
      viewerEmail: null,
      accessedAt: "25/04/2026 à 10h30",
      dataroomUrl: "https://app.example.com/dataroom/dr-1",
    });
    expect(result.success).toBe(true);
  });
});

// ── sendInvoiceReminderEmail ───────────────────────────────────

describe("sendInvoiceReminderEmail", () => {
  it("envoie le rappel de facture impayée", async () => {
    const result = await sendInvoiceReminderEmail({
      to: "client@example.com",
      tenantName: "Entreprise Dupont",
      invoiceNumber: "F-2026-042",
      amount: 1200,
      dueDate: "30/04/2026",
      societyName: "SCI Test",
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining("F-2026-042"),
      })
    );
  });
});

// ── sendConsolidatedReportEmail ────────────────────────────────

describe("sendConsolidatedReportEmail", () => {
  it("envoie le rapport consolidé avec pièce jointe", async () => {
    const result = await sendConsolidatedReportEmail({
      to: "manager@example.com",
      scheduleName: "Rapport mensuel avril",
      frequencyLabel: "Mensuel",
      reportLabels: ["Situation locative", "Impayés"],
      societyName: "SCI Test",
      attachment: { filename: "rapport-avril.pdf", content: Buffer.from("pdf") },
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: expect.arrayContaining([
          expect.objectContaining({ filename: "rapport-avril.pdf" }),
        ]),
      })
    );
  });

  it("A71 — signale explicitement les sections qui n'ont pas pu être générées", async () => {
    await sendConsolidatedReportEmail({
      to: "manager@example.com",
      scheduleName: "Rapport mensuel",
      frequencyLabel: "Mensuel",
      reportLabels: ["Situation locative"],
      failedReportLabels: ["État des impayés"],
      societyName: "SCI Test",
      attachment: { filename: "rapport.pdf", content: Buffer.from("pdf") },
    });
    const html = mockEmailsSend.mock.calls[0][0].html as string;
    expect(html).toContain("La section <strong>État des impayés</strong> n'a pas pu être générée");
    expect(html).toContain("Situation locative");
  });
});

// ── sendLetterEmail ────────────────────────────────────────────

describe("sendLetterEmail", () => {
  it("envoie un courrier type avec pièce jointe PDF", async () => {
    const result = await sendLetterEmail({
      to: "tenant@example.com",
      tenantName: "Jean Dupont",
      subject: "Mise en demeure",
      societyName: "SCI Test",
      attachment: { filename: "mise-en-demeure.pdf", content: Buffer.from("pdf") },
    });
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: expect.arrayContaining([
          expect.objectContaining({ filename: "mise-en-demeure.pdf" }),
        ]),
      })
    );
  });
});

// ── sendWelcomeTrialEmail ──────────────────────────────────────

describe("sendWelcomeTrialEmail", () => {
  it("envoie l'email de bienvenue à l'inscription avec les étapes de démarrage", async () => {
    const result = await sendWelcomeTrialEmail("new@example.com", "Alice", "Starter");
    expect(result.success).toBe(true);
    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "new@example.com",
        subject: expect.stringContaining("essai"),
      })
    );
  });

  it("inclut le lien permanent de connexion gestionnaire", async () => {
    await sendWelcomeTrialEmail("new@example.com", "Alice", "Starter");
    const html: string = mockEmailsSend.mock.calls[mockEmailsSend.mock.calls.length - 1][0].html;
    expect(html).toContain("/login");
  });
});

// ── Échappement HTML des valeurs saisies ──────────────────────

describe("échappement HTML des valeurs interpolées", () => {
  const payload = '<img src=x onerror="alert(1)">';

  function sentHtml(): string {
    return mockEmailsSend.mock.calls[0][0].html as string;
  }

  it("échappe les valeurs saisies dans les paragraphes et le tableau d'informations", async () => {
    await sendNewTicketEmail({
      to: "gestion@example.com",
      managerName: payload,
      tenantName: "Dupont & Fils",
      ticketNumber: "T-1",
      ticketSubject: payload,
      category: "<b>Plomberie</b>",
      ticketId: "ticket-1",
      societyName: "SCI <script>",
    });

    const html = sentHtml();
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>Plomberie</b>");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("Dupont &amp; Fils");
    expect(html).toContain("SCI &lt;script&gt;");
  });

  it("conserve le HTML voulu par le gabarit et échappe le mot de passe", async () => {
    await sendNewUserEmail({
      to: "user@example.com",
      name: payload,
      email: "user@example.com",
      password: "a<b>c",
      appUrl: "https://app.example.com/login",
    });

    const html = sentHtml();
    expect(html).toContain("<strong>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</strong>");
    expect(html).toContain("a&lt;b&gt;c</span>");
    expect(html).not.toContain("a<b>c");
  });
});

it("utilise la preuve réservée et un libellé de facture pour un rappel hors bail", async () => {
  await sendInvoiceReminderEmail({
    to: "client@example.org", tenantName: "Client", invoiceNumber: "TEST-0055",
    amount: 1200, dueDate: "21/07/2026", societyName: "Test",
    reservation: { proofId: "refact-proof", context: { entityType: "RefacturationReminder", entityId: "i" } },
  });
  expect(mockFillReserved).toHaveBeenCalledWith("refact-proof", expect.objectContaining({
    subject: expect.stringContaining("Rappel — Facture TEST-0055"), html: expect.not.stringContaining("Loyer impayé"),
  }));
  expect(mockEmailsSend).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: "mygestia-proof-refact-proof" });
});
