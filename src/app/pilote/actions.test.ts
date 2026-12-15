import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSend = vi.hoisted(() => vi.fn());
const mockLimit = vi.hoisted(() => vi.fn());
const mockHeaders = vi.hoisted(() => vi.fn());

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mockSend };
  },
}));
vi.mock("next/headers", () => ({ headers: mockHeaders }));
vi.mock("@/lib/rate-limit", () => ({
  getPortalRatelimit: () => ({ limit: mockLimit }),
}));
vi.mock("@/lib/env", () => ({
  env: { RESEND_API_KEY: "re_test", EMAIL_FROM: "noreply@example.com", EMAIL_CONTACT: "contact@example.com" },
}));

import { envoyerCandidaturePilote } from "./actions";

function form(overrides: Record<string, string | null> = {}): FormData {
  const fd = new FormData();
  const values: Record<string, string | null> = {
    groupe: "sci",
    nom: "Jeanne Martin",
    email: "jeanne@example.com",
    telephone: "06 12 34 56 78",
    nombreSocietes: "1",
    nombreLots: "8",
    outilActuel: "aucun",
    message: "",
    rgpd: "on",
    utm_source: "facebook",
    utm_campaign: "pilote-sci",
    utm_term: "gestion sci",
    ...overrides,
  };
  for (const [k, v] of Object.entries(values)) if (v !== null) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHeaders.mockResolvedValue(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }));
  mockLimit.mockResolvedValue({ success: true, reset: Date.now() + 1000 });
  mockSend.mockResolvedValue({ data: { id: "e1" }, error: null });
});

describe("envoyerCandidaturePilote", () => {
  it("envoie la candidature au destinataire du contact, objet distinct, UTM transmis", async () => {
    const result = await envoyerCandidaturePilote({ success: false }, form());

    expect(result).toEqual({ success: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
    const envoi = mockSend.mock.calls[0][0];
    expect(envoi.to).toBe("contact@example.com");
    expect(envoi.replyTo).toBe("jeanne@example.com");
    expect(envoi.subject).toBe("Candidature pilote — SCI (offre Pro) · Jeanne Martin");
    expect(envoi.text).toContain("Groupe : SCI de 3 à 20 lots (offre Pro gratuite pendant le pilote");
    expect(envoi.text).toContain("Source (utm_source) : facebook");
    expect(envoi.text).toContain("Campagne (utm_campaign) : pilote-sci");
    expect(envoi.text).toContain("Terme (utm_term) : gestion sci");
    expect(envoi.text).toContain("Téléphone : 06 12 34 56 78");
  });

  it("objet « Entreprise » pour le groupe des grands patrimoines", async () => {
    await envoyerCandidaturePilote({ success: false }, form({ groupe: "entreprise" }));
    expect(mockSend.mock.calls[0][0].subject).toBe("Candidature pilote — Entreprise (offre Enterprise) · Jeanne Martin");
  });

  it("refuse sans consentement et garde les valeurs saisies", async () => {
    const result = await envoyerCandidaturePilote({ success: false }, form({ rgpd: null }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("Vous devez accepter le traitement de votre candidature");
    expect(result.valeurs?.nom).toBe("Jeanne Martin");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("limite les envois par adresse IP (compteur propre au pilote)", async () => {
    mockLimit.mockResolvedValue({ success: false, reset: Date.now() + 60_000 });
    const result = await envoyerCandidaturePilote({ success: false }, form());
    expect(mockLimit).toHaveBeenCalledWith("pilote:203.0.113.7");
    expect(result.error).toMatch(/Trop de messages/);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("ignore silencieusement un envoi dont le champ piège est rempli", async () => {
    const result = await envoyerCandidaturePilote({ success: false }, form({ website: "http://spam.example" }));
    expect(result.success).toBe(true);
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it("signale clairement un refus de Resend", async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: "domaine non vérifié" } });
    const result = await envoyerCandidaturePilote({ success: false }, form());
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Erreur lors de l'envoi/);
  });
});
