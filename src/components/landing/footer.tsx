import Link from "next/link";
import { Shield, Lock, Globe, Linkedin, Youtube, MapPin } from "lucide-react";
import { APP_NAME, SOCIAL_LINKS } from "./data";
import { SEO_LANDINGS, SEO_LANDING_SLUGS } from "@/lib/seo-landings";
import { PUBLISHER_LEGAL_IDENTITY } from "@/lib/seo";
import { ManageCookiesButton } from "./manage-cookies-button";

const SOCIALS = [
  { ...SOCIAL_LINKS.linkedin, icon: Linkedin },
  { ...SOCIAL_LINKS.youtube, icon: Youtube },
  { ...SOCIAL_LINKS.google, icon: MapPin },
];

const TRUST_BADGES = [
  { icon: Shield, label: "Conforme RGPD" },
  { icon: Globe, label: "Hébergement UE" },
  { icon: Lock, label: "Chiffrement AES-256" },
];

export function Footer() {
  return (
    <footer className="border-t border-[var(--vitrine-cuivre,#E2E8F0)]/30 py-16 bg-[var(--vitrine-ivoire,#FFFFFF)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Grille principale */}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-8">
          {/* Logo + description + badges */}
          <div className="col-span-2 md:col-span-2">
            <div className="flex items-center gap-2 mb-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-mygestia.svg" alt={APP_NAME} className="h-8" width={124} height={32} />
            </div>
            <p className="text-sm text-muted-foreground max-w-xs leading-relaxed mb-6">
              Plateforme sécurisée de gestion d&apos;actifs immobiliers pour les foncières, les cabinets de gestion et les family offices.
            </p>
            {/* Badges de confiance */}
            <div className="flex flex-col gap-2">
              {TRUST_BADGES.map(({ icon: Icon, label }) => (
                <div key={label} className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Icon className="h-3.5 w-3.5 text-[var(--color-brand-cyan)] shrink-0" />
                  <span>{label}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Produit */}
          <div>
            <p className="font-semibold text-sm mb-4">Produit</p>
            <div className="space-y-2.5 text-sm text-muted-foreground">
              <Link href="/#fonctionnalites" className="block hover:text-foreground transition-colors">
                Fonctionnalités
              </Link>
              <Link href="/pricing" className="block hover:text-foreground transition-colors">
                Tarifs
              </Link>
              <Link href="/pricing/solutions" className="block hover:text-foreground transition-colors">Démo et simulateur</Link>
              <Link href="/securite" className="block hover:text-foreground transition-colors">
                Sécurité
              </Link>
              <Link href="/contact" className="block hover:text-foreground transition-colors">
                Démonstration
              </Link>
            </div>
          </div>

          {/* Solutions : pages de référencement (src/lib/seo-landings.ts) */}
          <div>
            <p className="font-semibold text-sm mb-4">Solutions</p>
            <div className="space-y-2.5 text-sm text-muted-foreground">
              {SEO_LANDING_SLUGS.map((slug) => (
                <Link key={slug} href={`/${slug}`} className="block hover:text-foreground transition-colors">
                  {SEO_LANDINGS[slug].label}
                </Link>
              ))}
              <Link href="/locaux" className="block hover:text-foreground transition-colors">
                Locaux disponibles
              </Link>
            </div>
          </div>

          {/* Ressources */}
          <div>
            <p className="font-semibold text-sm mb-4">Ressources</p>
            <div className="space-y-2.5 text-sm text-muted-foreground">
              <Link href="/a-propos" className="block hover:text-foreground transition-colors">
                À propos
              </Link>
              <Link href="/blog" className="block hover:text-foreground transition-colors">
                Blog
              </Link>
              <Link href="/contact" className="block hover:text-foreground transition-colors">
                Contact
              </Link>
              <Link href="/aide" className="block hover:text-foreground transition-colors">
                Documentation
              </Link>
            </div>
          </div>

          {/* Légal */}
          <div>
            <p className="font-semibold text-sm mb-4">Légal</p>
            <div className="space-y-2.5 text-sm text-muted-foreground">
              <Link href="/mentions-legales" className="block hover:text-foreground transition-colors">
                Mentions légales
              </Link>
              <Link href="/cgu" className="block hover:text-foreground transition-colors">
                CGU
              </Link>
              <Link href="/politique-confidentialite" className="block hover:text-foreground transition-colors">
                Politique de confidentialité
              </Link>
              <Link href="/dpa" className="block hover:text-foreground transition-colors">
                DPA / RGPD
              </Link>
              <ManageCookiesButton className="block" />
            </div>
          </div>
        </div>

        {/* Copyright et présence en ligne */}
        <div className="mt-12 pt-8 border-t flex flex-col-reverse sm:flex-row gap-4 justify-between items-center text-sm text-muted-foreground">
          <p>&copy; {new Date().getFullYear()} {APP_NAME} — {PUBLISHER_LEGAL_IDENTITY}. Tous droits réservés.</p>
          {/* Badge FranceSaaS : condition du référencement gratuit, ne pas masquer ni passer en nofollow. */}
          <a
            href="https://francesaas.fr/saas/mygestia?utm_source=site-editeur&utm_medium=referral&utm_campaign=badges-partenaires&utm_content=svg"
            target="_blank"
            rel="noopener"
            title="Profil du SaaS MyGestia sur FranceSaaS.fr"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://francesaas.fr/badge-francesaas.svg"
              alt="Badge FranceSaaS"
              width={200}
              height={44}
              style={{ height: "auto" }}
            />
          </a>
          <nav aria-label="MyGestia sur les réseaux" className="flex items-center gap-2">
            {SOCIALS.map(({ label, title, url, icon: Icon }) => (
              <a
                key={label}
                href={url}
                target="_blank"
                rel="noopener noreferrer me"
                aria-label={title}
                title={title}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border/60 hover:text-foreground hover:border-foreground/40 transition-colors"
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </a>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}
