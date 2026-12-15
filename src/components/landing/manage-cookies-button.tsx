"use client";

import { openCookieSettings } from "@/lib/cookie-consent";
import { cn } from "@/lib/utils";

/**
 * Lien « Gérer les cookies » : rouvre le bandeau de consentement (`CookieBanner`, monté par
 * `SiteVitrine`) pour accepter ou refuser de nouveau. Bouton (et non lien) : il n'ouvre pas
 * de page.
 */
export function ManageCookiesButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={openCookieSettings}
      className={cn("text-left hover:text-foreground transition-colors", className)}
    >
      Gérer les cookies
    </button>
  );
}
