import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { NOINDEX_METADATA } from "@/lib/seo";
import { LogoMyGestia } from "@/components/layout/logo-mygestia";

/** Connexion, inscription, mot de passe oublié : pages techniques, jamais indexées. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Connexion",
  description: "Connectez-vous à votre espace MyGestia de gestion locative et de pilotage immobilier.",
  ...NOINDEX_METADATA,
};

const features = [
  "Baux, révisions de loyer et quittances automatisées",
  "Comptabilité générale et export FEC DGFiP",
  "Portail locataire avec code OTP intégré",
  "Multi-sociétés : SCI, SARL de famille, holding",
  "Reporting consolidé et état des impayés",
];

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen bg-linear-145 from-info-soft to-background">
      {/* Panneau gauche — visible lg+ uniquement. Toujours sombre, quel que soit le thème :
          dégradé de marque en dur (les jetons --color-brand-* s'éclaircissent en mode sombre)
          et textes blancs / pastilles cyan clair (exceptions du garde-fou ui-guardrails.test.ts). */}
      <div
        className="hidden lg:flex lg:w-[460px] xl:w-[520px] shrink-0 flex-col justify-between p-12"
        style={{
          background: "linear-gradient(160deg, #0C2340 0%, #1B4F8A 65%, #1a6fa8 100%)",
        }}
      >
        {/* Logo */}
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-mygestia.svg"
            alt="MyGestia"
            className="h-9 brightness-0 invert"
            width={140}
            height={36}
          />
          <p className="text-sm text-white/70 mt-2">Gestion locative multi-sociétés</p>
        </div>

        {/* Pitch */}
        <div>
          {/* Accroche décorative : le titre H1 est porté par chaque page (visible aussi sur mobile). */}
          <p className="text-3xl font-bold text-white mb-4 leading-tight">
            Pilotez votre patrimoine immobilier
          </p>
          <p className="text-white/70 text-sm leading-relaxed mb-8">
            La plateforme tout-en-un pour les gestionnaires de SCI, holdings
            patrimoniales et foncières privées.
          </p>
          <ul className="space-y-3">
            {features.map((f) => (
              <li key={f} className="flex items-center gap-2.5 text-sm text-white/80">
                <CheckCircle2 className="h-4 w-4 text-cyan-400 shrink-0" />
                {f}
              </li>
            ))}
          </ul>
        </div>

        {/* Pied de page */}
        <div className="space-y-1">
          <p className="text-xs text-white/70">
            Essai gratuit 14 jours &middot; Sans carte bancaire
          </p>
          <Link
            href="/portal"
            className="text-xs text-white/70 hover:text-white transition-colors"
          >
            Accès espace locataire &rarr;
          </Link>
        </div>
      </div>

      {/* Panneau droit — formulaire */}
      <div className="flex flex-1 items-center justify-center p-4 lg:p-12">
        <div className="w-full max-w-sm">
          {/* Logo mobile uniquement */}
          <div className="flex flex-col items-center gap-3 mb-8 lg:hidden">
            {/* Version claire du logo en mode sombre (« Gestia » bleu marine illisible sur fond sombre). */}
            <LogoMyGestia className="h-10" width={156} height={40} />
            <p className="text-sm text-muted-foreground mt-0.5">
              Gestion locative multi-sociétés
            </p>
          </div>

          {/* Carte avec verre givré */}
          {/* Fond de carte = jeton du thème : en mode sombre, la carte s'assombrit avec le texte
              (une carte blanche fixe rendait titres et libellés presque invisibles). */}
          <div className="w-full rounded-xl border border-border/40 bg-card/90 p-8 text-card-foreground shadow-brand-lg backdrop-blur-2xl backdrop-saturate-200">
            {children}
          </div>

          {/* Mobile uniquement : le lien du panneau de marque (masqué sous lg) reste accessible. */}
          <p className="mt-6 text-center text-sm lg:hidden">
            <Link
              href="/portal"
              className="text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
            >
              Accès espace locataire &rarr;
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
