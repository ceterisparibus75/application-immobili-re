"use client";

import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useSociety } from "@/providers/society-provider";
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

/** Le visiteur a-t-il accepté les cookies (bandeau) ? Suit les changements en direct. */
export function useCookieConsentAccepted(): boolean {
  const [accepted, setAccepted] = useState(false);
  useEffect(() => {
    // Stockage local `cookie-consent`, partagé avec le bandeau et `ConsentAnalytics`.
    const check = () => setAccepted(readCookieConsent() === "accepted");
    check();
    window.addEventListener(COOKIE_CONSENT_UPDATED_EVENT, check);
    return () => window.removeEventListener(COOKIE_CONSENT_UPDATED_EVENT, check);
  }, []);
  return accepted;
}

/**
 * Widget Zendesk Messaging.
 *
 * - Chargé seulement après acceptation des cookies (le script Zendesk dépose
 *   des cookies tiers) : sans consentement, aucune requête vers Zendesk.
 * - Sur les pages publiques : widget anonyme (pas de session).
 * - Dans l'application : identifie automatiquement l'utilisateur
 *   (nom, email, société) pour que le support ait le contexte.
 */
export function ZendeskWidget() {
  const { data: session } = useSession();
  const { activeSociety } = useSociety();
  const identifiedRef = useRef(false);
  const consented = useCookieConsentAccepted();

  // 1. Charger le script Zendesk une seule fois, après consentement. Sans accord (refus ou
  //    accord retiré par « Gérer les cookies ») : script non chargé et stockage local laissé
  //    par une visite précédente effacé (rien ne le réécrit, le script étant absent).
  useEffect(() => {
    if (!consented && !document.getElementById("ze-snippet")) clearZendeskStorage();
    if (!ZENDESK_KEY || !consented) return;
    if (document.getElementById("ze-snippet")) return;

    // Pré-configuration avant chargement du script
    window.zESettings = {
      webWidget: {
        color: { theme: "#1B4F8A" },
        launcher: { label: { "fr": "Aide" } },
        contactForm: {
          title: { "fr": "Contactez-nous" },
          fields: [
            { id: "description", prefill: { "*": "" } },
          ],
        },
      },
    };

    const script = document.createElement("script");
    script.id = "ze-snippet";
    script.src = `https://static.zdassets.com/ekr/snippet.js?key=${ZENDESK_KEY}`;
    script.async = true;
    document.head.appendChild(script);
  }, [consented]);

  // 2. Identifier l'utilisateur connecté auprès de Zendesk
  useEffect(() => {
    if (!ZENDESK_KEY || !consented || !session?.user) return;

    const identify = () => {
      if (!window.zE) return;

      try {
        // Identification de l'utilisateur via Zendesk Messaging
        window.zE("messenger", "loginUser", function (callback: (jwt: string) => void) {
          // Sans JWT : on utilise le prefill à la place
          void callback;
        });
      } catch {
        // loginUser peut échouer sans JWT — pas grave
      }

      try {
        // Pré-remplir le nom et l'email dans le formulaire de contact
        window.zE("messenger:set", "conversationFields", [
          { id: "name", value: session.user.name ?? "" },
          { id: "email", value: session.user.email ?? "" },
        ]);
      } catch {
        // Fallback silencieux
      }

      try {
        // Tags pour identifier la société et le contexte dans les tickets
        const tags: string[] = ["mygestia"];
        if (activeSociety) {
          tags.push(`societe:${activeSociety.name?.replace(/\s+/g, "_")}`);
          if (activeSociety.legalForm) {
            tags.push(`forme:${activeSociety.legalForm}`);
          }
        }
        window.zE("messenger:set", "conversationTags", tags);
      } catch {
        // Fallback silencieux
      }

      identifiedRef.current = true;
    };

    // Le script peut ne pas être encore chargé — on réessaie
    if (window.zE) {
      identify();
    } else {
      const timer = setInterval(() => {
        if (window.zE) {
          identify();
          clearInterval(timer);
        }
      }, 500);

      // Timeout : arrêter après 15s si le script ne charge pas
      const timeout = setTimeout(() => clearInterval(timer), 15000);

      return () => {
        clearInterval(timer);
        clearTimeout(timeout);
      };
    }
  }, [session, activeSociety, consented]);

  // Pas de clé = pas de widget
  if (!ZENDESK_KEY) return null;

  return null;
}
