"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { plans } from "./data";

/**
 * Cartes d'offres (bascule mensuel / annuel) lues dans `plans` de `./data` :
 * source unique des prix, limites et fonctions pour l'accueil et /pricing.
 */
export function PricingPlans({ planHeading = "h3" }: { planHeading?: "h2" | "h3" }) {
  const [isYearly, setIsYearly] = useState(false);
  const PlanHeading = planHeading;

  return (
    <>
      <div className="text-center mb-12">
        {/* Toggle mensuel / annuel */}
        <div className="inline-flex items-center gap-4 bg-muted rounded-full px-2 py-2 border border-border/60">
          <button
            onClick={() => setIsYearly(false)}
            className={`px-5 py-2 rounded-full text-sm font-semibold transition-all duration-200 ${
              !isYearly
                ? "bg-white shadow-sm text-[var(--color-brand-deep)] ring-1 ring-border/60"
                : "text-muted-foreground hover:text-[var(--color-brand-deep)]"
            }`}
          >
            Mensuel
          </button>
          <button
            onClick={() => setIsYearly(true)}
            className={`px-5 py-2 rounded-full text-sm font-semibold transition-all duration-200 flex items-center gap-2 ${
              isYearly
                ? "bg-white shadow-sm text-[var(--color-brand-deep)] ring-1 ring-border/60"
                : "text-muted-foreground hover:text-[var(--color-brand-deep)]"
            }`}
          >
            Annuel
            <span className="text-xs font-bold text-[var(--color-brand-cyan)] bg-[var(--color-brand-light)] px-2 py-0.5 rounded-full">
              -2 mois
            </span>
          </button>
        </div>
      </div>

      <div className="grid md:grid-cols-3 gap-6 max-w-5xl mx-auto items-start">
        {plans.map((plan) => {
          const displayPrice = isYearly
            ? Math.round(plan.priceYearly / 12)
            : plan.price;
          const savingPct = Math.round((1 - plan.priceYearly / (plan.price * 12)) * 100);

          return (
            <div
              key={plan.name}
              className={`rounded-xl border p-8 flex flex-col bg-white transition-all duration-300 ${
                plan.highlighted
                  ? "border-[var(--color-brand-cyan)] shadow-brand-lg ring-2 ring-[var(--color-brand-cyan)]/30 relative md:-mt-4 md:mb-4"
                  : "border-border/60 shadow-brand hover:shadow-brand-lg"
              }`}
            >
              {plan.highlighted && (
                <div className="absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap bg-brand-gradient-soft text-white text-xs font-bold px-5 py-1.5 rounded-full shadow-brand">
                  Recommandé · grands patrimoines
                </div>
              )}

              <div className="mb-6">
                <PlanHeading className="text-xl font-bold text-[var(--color-brand-deep)]">{plan.name}</PlanHeading>
                <p className="text-sm text-muted-foreground mt-1">{plan.description}</p>
              </div>

              <div className="mb-6">
                <div className="flex items-baseline gap-1">
                  <span className="text-5xl font-bold text-[var(--color-brand-deep)]">{displayPrice}</span>
                  <span className="text-xl font-semibold text-muted-foreground">&euro;/mois</span>
                </div>
                {isYearly ? (
                  <p className="text-xs text-muted-foreground mt-2">
                    {plan.priceYearly}&euro; facturé annuellement{" "}
                    <span className="text-[var(--color-brand-cyan)] font-semibold">(-{savingPct}%)</span>
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground mt-2">
                    ou {Math.round(plan.priceYearly / 12)}&euro;/mois en annuel{" "}
                    <span className="text-[var(--color-brand-cyan)] font-semibold">(-{savingPct}%)</span>
                  </p>
                )}
              </div>

              <p className="text-xs font-semibold text-muted-foreground mb-5 pb-5 border-b border-border/60">
                {plan.limits}
              </p>

              <ul className="space-y-3 flex-1 mb-8">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2.5 text-sm">
                    <Check className="h-4 w-4 text-[var(--color-brand-cyan)] mt-0.5 flex-shrink-0" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>

              <Link
                href={
                  plan.name === "Enterprise"
                    ? "/contact"
                    : `/signup?plan=${plan.name.toLowerCase()}&billing=${isYearly ? "yearly" : "monthly"}`
                }
                className="block"
              >
                <Button
                  className={`w-full h-12 text-sm font-semibold rounded-lg ${
                    plan.highlighted
                      ? "bg-brand-gradient-soft hover:opacity-90 text-white shadow-brand"
                      : "border-[var(--color-brand-blue)]/20 text-[var(--color-brand-deep)] hover:bg-[var(--color-brand-light)]"
                  }`}
                  variant={plan.highlighted ? "default" : "outline"}
                >
                  {plan.name === "Enterprise"
                    ? "Demander une démonstration"
                    : "Démarrer l\u2019essai gratuit"}
                  <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              </Link>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function Pricing() {
  return (
    <section id="tarifs" className="py-24 sm:py-32 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-8">
          <p className="text-[var(--color-brand-cyan)] font-semibold text-sm tracking-wide uppercase mb-3">Offres</p>
          <h2 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-[var(--color-brand-deep)] mb-5">
            Des offres pensées pour les patrimoines structurés
          </h2>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            MyGestia devient vraiment utile quand vous devez consolider plusieurs lots, sociétés, flux bancaires et obligations comptables. L&apos;offre Enterprise réunit sociétés et lots illimités, consolidation au niveau du propriétaire et accompagnement personnalisé. 14 jours d&apos;essai gratuit, sans carte bancaire.
          </p>
        </div>

        <PricingPlans />

        <p className="text-center text-sm text-muted-foreground mt-10">
          Pour un seul logement, un outil bailleur léger peut suffire. MyGestia est conçu pour reprendre la main quand la gestion devient multi-lots, multi-sociétés et comptable.
        </p>
      </div>
    </section>
  );
}
