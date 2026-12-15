import Link from "next/link";
import { Shield, ArrowRight, TrendingUp, TrendingDown, CheckCircle, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { assets } from "./data";
import { PhotoArchitecture } from "./photo-architecture";

function DashboardMockup() {
  return (
    <div className="relative w-full max-w-4xl mx-auto mt-16">
      {/* Glow derrière le mockup */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_60%_40%_at_50%_80%,rgba(27,79,138,0.12),transparent)] -z-10 blur-2xl scale-110" />

      <div className="rounded-xl border border-border/60 shadow-[0_32px_80px_rgba(27,79,138,0.15)] overflow-hidden bg-white ring-1 ring-black/5">
        {/* Barre titre navigateur */}
        <div className="flex items-center gap-2 px-4 py-3 bg-[#F9FAFB] border-b border-border/60">
          <div className="flex gap-1.5">
            <div className="w-3 h-3 rounded-full bg-[#FF5F57]" />
            <div className="w-3 h-3 rounded-full bg-[#FEBC2E]" />
            <div className="w-3 h-3 rounded-full bg-[#28C840]" />
          </div>
          <div className="flex-1 mx-4">
            <div className="bg-white border border-border/60 rounded-md h-6 flex items-center px-3 max-w-xs mx-auto">
              <span className="text-[10px] text-muted-foreground">app.mygestia.immo/dashboard</span>
            </div>
          </div>
        </div>

        {/* Interface app */}
        <div className="flex h-[340px] sm:h-[400px]">
          <div className="flex-1 flex flex-col overflow-hidden bg-[#F9FAFB]">
            {/* Header interne */}
            <div className="flex items-center justify-between px-4 sm:px-6 py-3 bg-white border-b border-border/60">
              <div>
                <p className="text-xs text-muted-foreground">Portefeuille consolidé</p>
                <p className="text-sm font-semibold text-[var(--color-brand-deep)]">SCI Dupont & Associés</p>
              </div>
              <div className="hidden items-center gap-3 text-[10px] font-medium text-muted-foreground sm:flex">
                <span className="text-[var(--color-brand-deep)]">Tableau de bord</span>
                <span>Patrimoine</span>
                <span>Location</span>
                <span>Finances</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-6 w-6 rounded-full bg-brand-gradient-soft text-white flex items-center justify-center text-[10px] font-bold">
                  MD
                </div>
              </div>
            </div>

            {/* KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-4 sm:px-6 py-4">
              {[
                { label: "Loyers du mois", value: "18 420 €", delta: "+2,1%", positive: true },
                { label: "Taux d'occupation", value: "94,1 %", delta: "+1,5pt", positive: true },
                { label: "Encours impayés", value: "1 240 €", delta: "-38%", positive: true },
                { label: "Lots actifs", value: "34 / 36", delta: "", positive: true },
              ].map((kpi) => (
                <div key={kpi.label} className="bg-white rounded-lg border border-border/60 p-3">
                  <p className="text-[10px] text-muted-foreground truncate">{kpi.label}</p>
                  <p className="text-sm sm:text-base font-bold text-[var(--color-brand-deep)] mt-0.5">{kpi.value}</p>
                  {kpi.delta && (
                    <p className="text-[10px] font-medium text-[var(--color-status-positive)] mt-0.5 flex items-center gap-0.5">
                      {kpi.delta.startsWith("-") ? (
                        <TrendingDown className="h-2.5 w-2.5" aria-hidden="true" />
                      ) : (
                        <TrendingUp className="h-2.5 w-2.5" aria-hidden="true" />
                      )}
                      {kpi.delta}
                    </p>
                  )}
                </div>
              ))}
            </div>

            {/* Table baux */}
            <div className="flex-1 px-4 sm:px-6 pb-4 overflow-hidden">
              <div className="bg-white rounded-lg border border-border/60 overflow-hidden h-full">
                <div className="px-3 py-2 border-b border-border/60 flex items-center justify-between">
                  <p className="text-[11px] font-semibold text-[var(--color-brand-deep)]">Baux actifs</p>
                  <span className="text-[10px] text-[var(--color-brand-cyan)] font-medium">Voir tout →</span>
                </div>
                <div className="divide-y divide-border/40">
                  {[
                    { lot: "Apt. 4B — Rue de Rivoli", tenant: "M. Lefebvre", rent: "1 250 €", status: "À jour", ok: true },
                    { lot: "Local 1 — Av. Kléber", tenant: "Société ABC", rent: "3 200 €", status: "À jour", ok: true },
                    { lot: "Apt. 2A — Bd Haussmann", tenant: "Mme Moreau", rent: "890 €", status: "Relance J+5", ok: false },
                    { lot: "Apt. 7C — Rue du Bac", tenant: "M. & Mme Petit", rent: "1 550 €", status: "À jour", ok: true },
                  ].map((row) => (
                    <div key={row.lot} className="grid grid-cols-[1fr_auto_auto] gap-2 px-3 py-2 text-[10px] items-center hover:bg-[#F9FAFB]">
                      <div className="min-w-0">
                        <p className="font-medium text-[var(--color-brand-deep)] truncate">{row.lot}</p>
                        <p className="text-muted-foreground truncate">{row.tenant}</p>
                      </div>
                      <p className="font-semibold text-[var(--color-brand-deep)] tabular-nums">{row.rent}</p>
                      <span className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-semibold whitespace-nowrap ${
                        row.ok
                          ? "bg-[var(--color-status-positive-bg)] text-[var(--color-status-positive)]"
                          : "bg-[var(--color-status-caution-bg)] text-[var(--color-status-caution)]"
                      }`}>
                        {row.ok ? <CheckCircle className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
                        {row.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Hero() {
  return (
    <section className="relative overflow-hidden bg-[var(--vitrine-nuit)] text-white">
      {/* Emplacement photo « accueil-hero » (src/components/landing/photo-architecture.tsx) */}
      <PhotoArchitecture emplacement="accueil-hero" priority />

      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-24 sm:pt-28 sm:pb-32">
        <div className="max-w-4xl mx-auto text-center">
          <div className="inline-flex items-center gap-2 bg-white/5 text-[var(--vitrine-cuivre-pale)] text-sm font-semibold px-5 py-2 rounded-full mb-8 border border-[var(--vitrine-cuivre)]/60">
            <Shield className="h-4 w-4 text-[var(--vitrine-cuivre-clair)]" />
            Pour SCI, holdings patrimoniales, family offices et foncières privées
          </div>

          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-[1.08] mb-5 text-white">
            Logiciel de gestion immobilière et locative pour SCI et foncières{" "}
            <span className="text-[var(--vitrine-cuivre-clair)]">multi-sociétés</span>
          </h1>
          <p className="text-2xl sm:text-3xl font-semibold tracking-tight text-white mb-6">
            Pilotez votre patrimoine immobilier comme un portefeuille.
          </p>

          <div aria-hidden="true" className="vitrine-filet-cuivre max-w-xs mx-auto mb-6" />

          <p className="text-lg sm:text-xl text-[var(--vitrine-sur-nuit)] mb-10 max-w-2xl mx-auto leading-relaxed">
            MyGestia unifie gestion locative, banque, comptabilité, documents et reporting pour les patrimoines immobiliers multi-sociétés qui dépassent les limites des tableurs et des outils par bien.
          </p>

          <div className="flex flex-col sm:flex-row justify-center gap-4 mb-4">
            <Link href="/contact">
              <Button size="lg" className="vitrine-bouton-cuivre w-full sm:w-auto text-base px-8 h-13 gap-2 rounded-lg shadow-brand-lg font-semibold">
                Demander une démonstration
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link href="#fonctionnalites">
              <Button size="lg" variant="outline" className="w-full sm:w-auto text-base px-8 h-13 rounded-lg bg-transparent border-white/40 text-white hover:bg-white/10 hover:text-white">
                Découvrir la plateforme
              </Button>
            </Link>
          </div>
          <p className="text-sm text-[var(--vitrine-sur-nuit)]">
            Offre Enterprise : sociétés et lots illimités, consolidation au niveau du propriétaire, accompagnement personnalisé à la prise en main
          </p>
        </div>

        {/* Mockup dashboard */}
        <DashboardMockup />

        {/* Atouts : ligne de taille normale (icône + libellé), pas des chiffres */}
        <ul className="mt-12 max-w-5xl mx-auto grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {assets.map(({ icon: Icon, label }) => (
            <li
              key={label}
              className="flex items-center gap-3 rounded-lg border border-border/60 bg-white px-4 py-3 text-sm font-medium text-[var(--color-brand-deep)] shadow-brand"
            >
              <Icon className="h-5 w-5 shrink-0 text-[var(--color-brand-cyan)]" aria-hidden="true" />
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
