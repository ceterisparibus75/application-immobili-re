"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { MessageCircle } from "lucide-react";
import {
  COOKIE_CONSENT_UPDATED_EVENT,
  clearZendeskStorage,
  readCookieConsent,
} from "@/lib/cookie-consent";

declare global {
  interface Window {
    zE?: (...args: unknown[]) => void;
    zESettings?: Record<string, unknown>;
  }
}

const ZENDESK_KEY = process.env.NEXT_PUBLIC_ZENDESK_KEY;
// Une clé de script valide ne garantit pas que le compte existe encore.
// En attendant la validation du compte, l'aide reste accessible sans tiers.
const ENABLED = process.env.NEXT_PUBLIC_ZENDESK_ENABLED === "true";

/** Le visiteur a-t-il accepté les cookies (bandeau) ? Suit les changements en direct. */
export function useCookieConsentAccepted(): boolean {
  const [accepted, setAccepted] = useState(false);
  useEffect(() => {
    // Stockage local `cookie-consent`, partagé avec le bandeau et `ConsentAnalytics`.
    const check = () => {
      const allowed = readCookieConsent() === "accepted";
      if (!allowed && !document.getElementById("ze-snippet")) clearZendeskStorage();
      setAccepted(allowed);
    };
    check();
    window.addEventListener(COOKIE_CONSENT_UPDATED_EVENT, check);
    return () => window.removeEventListener(COOKIE_CONSENT_UPDATED_EVENT, check);
  }, []);
  return accepted;
}

export function ZendeskWidget() {
  const consented = useCookieConsentAccepted();
  const pathname = usePathname();
  const marketing = ["/", "/tarifs", "/fonctionnalites", "/contact"].includes(pathname);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!marketing) {
      window.zE?.("webWidget", "hide");
      return;
    }
    if (!ZENDESK_KEY || !ENABLED || !consented || unavailable) return;
    if (document.getElementById("ze-snippet")) {
      window.zE?.("webWidget", "show");
      return;
    }

    window.zESettings = {
      webWidget: {
        color: { theme: "#1B4F8A" },
        launcher: { label: { fr: "Aide" } },
        contactForm: { title: { fr: "Contactez-nous" } },
      },
    };
    const script = document.createElement("script");
    script.id = "ze-snippet";
    script.src = `https://static.zdassets.com/ekr/snippet.js?key=${ZENDESK_KEY}`;
    script.async = true;
    const onError = () => {
      script.remove();
      setUnavailable(true);
    };
    script.addEventListener("error", onError, { once: true });
    document.head.appendChild(script);
    return () => script.removeEventListener("error", onError);
  }, [consented, unavailable, marketing]);

  if (!marketing || !ZENDESK_KEY || !consented || (ENABLED && !unavailable) || pathname === "/contact" || pathname?.startsWith("/contact/")) {
    return null;
  }

  return (
    <a
      href="/contact#demande"
      aria-label="Aide – accéder au formulaire de contact"
      className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-primary px-5 py-3 font-semibold text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-4"
    >
      <MessageCircle aria-hidden="true" size={20} />
      Aide
    </a>
  );
}
