import type { ReactNode } from "react";
import { Playfair_Display } from "next/font/google";
import { CookieBanner } from "./cookie-banner";

/**
 * Police de titrage du site vitrine (direction « Patrimoine haut de gamme », 15/12/2026).
 * Chargée ici, donc uniquement sur les pages publiques qui passent par <SiteVitrine> :
 * l'application connectée garde Inter seule.
 */
const vitrineSerif = Playfair_Display({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-vitrine-serif",
});

/**
 * Gabarit commun des pages publiques (www.mygestia.immo) : applique la classe
 * `site-vitrine`, qui redéfinit les variables de thème (bleu nuit, cuivre, ivoire)
 * dans ce seul périmètre — voir `src/app/globals.css`, section « Site vitrine ».
 * Toute page qui affiche Navbar et Footer doit être enveloppée par ce composant
 * (contrôlé par `site-vitrine.test.ts`).
 *
 * Monte aussi le bandeau de cookies : le gabarit racine charge la messagerie Zendesk et la
 * mesure d'audience sur toutes les pages après consentement, le choix doit donc pouvoir se
 * faire sur chacune, et « Gérer les cookies » (pied de page, politique de confidentialité)
 * le rouvre.
 */
export function SiteVitrine({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={`site-vitrine ${vitrineSerif.variable} min-h-screen bg-background text-foreground${className ? ` ${className}` : ""}`}>
      {children}
      <CookieBanner />
    </div>
  );
}
