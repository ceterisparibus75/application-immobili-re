"use client";

import { useState, useEffect, useCallback } from "react";
import { Cookie } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  COOKIE_CONSENT_OPEN_EVENT,
  readCookieConsent,
  saveCookieConsent,
  type CookieConsentDecision,
} from "@/lib/cookie-consent";

const VISITOR_ID_KEY = "cookie-visitor-id";

function getOrCreateVisitorId(): string {
  try {
    const existing = localStorage.getItem(VISITOR_ID_KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(VISITOR_ID_KEY, id);
    return id;
  } catch {
    return "unknown";
  }
}

async function recordConsent(decision: "accepted" | "rejected", visitorId: string) {
  try {
    await fetch("/api/consent/cookie", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, visitorId }),
    });
  } catch {
    // Échec silencieux : le localStorage reste la source de vérité locale
  }
}

/**
 * Bandeau de consentement, monté par `SiteVitrine` sur toutes les pages du site vitrine.
 * Affiché tant qu'aucun choix n'est enregistré, et rouvert par le lien « Gérer les cookies »
 * (évènement `cookie-consent-open`) pour modifier un choix déjà fait.
 */
export function CookieBanner() {
  const [visible, setVisible] = useState(false);
  // Choix déjà enregistré quand le bandeau est rouvert depuis « Gérer les cookies ».
  const [current, setCurrent] = useState<CookieConsentDecision | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!readCookieConsent()) setVisible(true);
    const reopen = () => {
      setCurrent(readCookieConsent());
      setVisible(true);
    };
    window.addEventListener(COOKIE_CONSENT_OPEN_EVENT, reopen);
    return () => window.removeEventListener(COOKIE_CONSENT_OPEN_EVENT, reopen);
  }, []);

  const decide = useCallback(async (decision: CookieConsentDecision) => {
    saveCookieConsent(decision);
    setVisible(false);
    setCurrent(null);
    await recordConsent(decision, getOrCreateVisitorId());
  }, []);

  const accept = useCallback(() => decide("accepted"), [decide]);
  const reject = useCallback(() => decide("rejected"), [decide]);

  if (!visible) return null;

  // Compact sur mobile (texte court sur deux lignes, boutons côte à côte) pour ne pas
  // recouvrir le bouton principal de l'accueil.
  return (
    <div
      role="dialog"
      aria-label="Consentement aux cookies"
      className="fixed bottom-0 left-0 right-0 z-50 p-2 sm:p-4 md:p-6"
    >
      <div className="max-w-3xl mx-auto bg-white border border-border/80 rounded-xl sm:rounded-2xl shadow-lg px-3 py-2.5 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
        <div className="flex items-start gap-3 flex-1 min-w-0">
          <div className="hidden sm:flex shrink-0 mt-0.5 h-8 w-8 rounded-full bg-primary/10 items-center justify-center">
            <Cookie className="h-4 w-4 text-primary" />
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground leading-snug sm:leading-relaxed">
            {/* Ce qu'« Accepter » charge réellement (ConsentAnalytics, ZendeskWidget) : messagerie Zendesk
                (cookie et stockage local) et mesure d'audience Vercel sans cookie — détail en section 6
                de la politique de confidentialité, à tenir à jour avec ce texte. */}
            <span className="sm:hidden">
              Messagerie d&apos;assistance (cookies) et mesure d&apos;audience anonyme, seulement avec votre accord.{" "}
            </span>
            <span className="hidden sm:inline">
              Avec votre accord, nous chargeons la messagerie d&apos;assistance Zendesk, qui dépose ses propres cookies,
              et une mesure d&apos;audience anonyme sans cookie. Aucun cookie publicitaire.{" "}
            </span>
            {current && (
              <span className="block sm:inline">
                Choix actuel : {current === "accepted" ? "accepté" : "refusé"}.{" "}
              </span>
            )}
            <a href="/politique-confidentialite" className="underline hover:text-foreground transition-colors">
              En savoir plus
            </a>
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={reject}
            className="flex-1 sm:flex-none rounded-lg h-8 sm:h-9 text-sm"
          >
            Refuser
          </Button>
          <Button
            size="sm"
            onClick={accept}
            className="flex-1 sm:flex-none rounded-lg h-8 sm:h-9 text-sm bg-brand-gradient-soft hover:opacity-90 text-white"
          >
            Accepter
          </Button>
        </div>
      </div>
    </div>
  );
}
