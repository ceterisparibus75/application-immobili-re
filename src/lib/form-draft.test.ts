import { beforeEach, describe, expect, it } from "vitest";
import {
  DRAFT_MAX_AGE_MS,
  buildDraftKey,
  clearAllDrafts,
  isSensitiveKey,
  parseDraft,
  purgeExpiredDrafts,
  readDraft,
  serializeDraft,
  stripSensitive,
  writeDraft,
} from "./form-draft";

const NOW = new Date("2026-12-15T10:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

describe("form-draft", () => {
  beforeEach(() => localStorage.clear());

  it("construit une clé par utilisateur, société et formulaire", () => {
    const a = buildDraftKey({ userId: "u1", societyId: "s1", formId: "bail-complet" });
    const b = buildDraftKey({ userId: "u2", societyId: "s1", formId: "bail-complet" });
    const c = buildDraftKey({ userId: "u1", societyId: "s2", formId: "bail-complet" });
    const d = buildDraftKey({ userId: "u1", societyId: "s1", formId: "facture-ponctuelle" });
    expect(new Set([a, b, c, d]).size).toBe(4);
  });

  it("retire les données sensibles, y compris imbriquées", () => {
    const cleaned = stripSensitive({
      name: "Dupont",
      iban: "FR7630006000011234567890189",
      bank: { BIC: "AGRIFRPP", label: "Compte" },
      lines: [{ label: "Loyer", ribKey: "12" }],
      password: "x",
    });
    expect(cleaned).toEqual({ name: "Dupont", bank: { label: "Compte" }, lines: [{ label: "Loyer" }] });
    expect(serializeDraft({ tenantIban: "FR76" }, NOW)).not.toContain("FR76");
  });

  it("ne prend pas pour sensibles des champs ordinaires", () => {
    expect(isSensitiveKey("attribution")).toBe(false);
    expect(isSensitiveKey("isPublic")).toBe(false);
    expect(isSensitiveKey("tenantWorksClauses")).toBe(false);
    expect(isSensitiveKey("tenantIban")).toBe(true);
    expect(isSensitiveKey("bank_bic")).toBe(true);
  });

  it("relit un brouillon récent et rejette un brouillon expiré", () => {
    const raw = serializeDraft({ a: 1 }, new Date(NOW.getTime() - 29 * DAY));
    expect(parseDraft<{ a: number }>(raw, NOW)?.data).toEqual({ a: 1 });
    const old = serializeDraft({ a: 1 }, new Date(NOW.getTime() - DRAFT_MAX_AGE_MS - 1000));
    expect(parseDraft(old, NOW)).toBeNull();
  });

  it("rejette un contenu illisible ou d'une autre version", () => {
    expect(parseDraft("pas du json", NOW)).toBeNull();
    expect(parseDraft(JSON.stringify({ v: 2, savedAt: NOW.toISOString(), data: {} }), NOW)).toBeNull();
    expect(parseDraft(null, NOW)).toBeNull();
  });

  it("supprime à la lecture un brouillon expiré", () => {
    const key = buildDraftKey({ userId: "u", societyId: "s", formId: "f" });
    writeDraft(localStorage, key, { a: 1 }, new Date(NOW.getTime() - 31 * DAY));
    expect(readDraft(localStorage, key, NOW)).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("purge les brouillons expirés et les anciennes clés, garde les récents et le reste du stockage", () => {
    const fresh = buildDraftKey({ userId: "u", societyId: "s", formId: "frais" });
    const stale = buildDraftKey({ userId: "u", societyId: "s", formId: "ancien" });
    writeDraft(localStorage, fresh, { a: 1 }, new Date(NOW.getTime() - DAY));
    writeDraft(localStorage, stale, { a: 1 }, new Date(NOW.getTime() - 40 * DAY));
    localStorage.setItem("mygestia-draft-lease-form-new", "{}");
    localStorage.setItem("autre-cle", "garde");

    expect(purgeExpiredDrafts(localStorage, NOW)).toBe(2);
    expect(localStorage.getItem(fresh)).not.toBeNull();
    expect(localStorage.getItem(stale)).toBeNull();
    expect(localStorage.getItem("mygestia-draft-lease-form-new")).toBeNull();
    expect(localStorage.getItem("autre-cle")).toBe("garde");
  });

  it("efface tous les brouillons à la déconnexion", () => {
    writeDraft(localStorage, buildDraftKey({ userId: "u", societyId: "s", formId: "f" }), { a: 1 }, NOW);
    localStorage.setItem("autre-cle", "garde");
    clearAllDrafts(localStorage);
    expect(localStorage.length).toBe(1);
  });
});
