// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COOKIE_CONSENT_OPEN_EVENT,
  COOKIE_CONSENT_UPDATED_EVENT,
  clearZendeskStorage,
  isZendeskStorageKey,
  openCookieSettings,
  readCookieConsent,
  saveCookieConsent,
} from "./cookie-consent";

describe("consentement aux cookies", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    delete window.zE;
    localStorage.clear();
  });

  it("reconnaît les clés de stockage de Zendesk et elles seules", () => {
    expect(isZendeskStorageKey("ZD-suid")).toBe(true);
    expect(isZendeskStorageKey("ZD-store")).toBe(true);
    expect(isZendeskStorageKey("__zlcstore")).toBe(true);
    expect(isZendeskStorageKey("cookie-consent")).toBe(false);
    expect(isZendeskStorageKey("theme")).toBe(false);
    expect(isZendeskStorageKey("mygestia-draft:v1:u:s:f")).toBe(false);
  });

  it("lit le choix enregistré et ignore une valeur inconnue", () => {
    expect(readCookieConsent()).toBeNull();
    localStorage.setItem("cookie-consent", "accepted");
    expect(readCookieConsent()).toBe("accepted");
    localStorage.setItem("cookie-consent", "peut-être");
    expect(readCookieConsent()).toBeNull();
  });

  it("efface le stockage local de Zendesk sans toucher au reste", () => {
    localStorage.setItem("ZD-suid", "1");
    localStorage.setItem("ZD-buid", "2");
    localStorage.setItem("__zlcstore", "3");
    localStorage.setItem("cookie-consent", "accepted");
    localStorage.setItem("theme", "dark");
    expect(clearZendeskStorage().sort()).toEqual(["ZD-buid", "ZD-suid", "__zlcstore"]);
    expect(localStorage.getItem("ZD-suid")).toBeNull();
    expect(localStorage.getItem("cookie-consent")).toBe("accepted");
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("retirer son accord enregistre le refus, masque la messagerie, efface son stockage et prévient les composants", () => {
    localStorage.setItem("cookie-consent", "accepted");
    localStorage.setItem("ZD-store", "conversation");
    const zE = vi.fn();
    window.zE = zE;
    const updated = vi.fn();
    window.addEventListener(COOKIE_CONSENT_UPDATED_EVENT, updated);

    saveCookieConsent("rejected");

    expect(localStorage.getItem("cookie-consent")).toBe("rejected");
    expect(localStorage.getItem("ZD-store")).toBeNull();
    expect(zE).toHaveBeenCalledWith("messenger", "hide");
    expect(updated).toHaveBeenCalledTimes(1);
    window.removeEventListener(COOKIE_CONSENT_UPDATED_EVENT, updated);
  });

  it("accepter n'efface rien", () => {
    localStorage.setItem("ZD-store", "conversation");
    saveCookieConsent("accepted");
    expect(localStorage.getItem("cookie-consent")).toBe("accepted");
    expect(localStorage.getItem("ZD-store")).toBe("conversation");
  });

  it("« Gérer les cookies » émet l'évènement d'ouverture du bandeau", () => {
    const opened = vi.fn();
    window.addEventListener(COOKIE_CONSENT_OPEN_EVENT, opened);
    openCookieSettings();
    expect(opened).toHaveBeenCalledTimes(1);
    window.removeEventListener(COOKIE_CONSENT_OPEN_EVENT, opened);
  });
});
