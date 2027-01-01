import { getPortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import Link from "next/link";
import { Building2, LogOut } from "lucide-react";
import { PortalNavigation } from "./portal-navigation";
import "../globals.css";

import { APP_NAME } from "@/lib/constants";
import type { Metadata } from "next";
import { NOINDEX_METADATA } from "@/lib/seo";

/** Portail locataire : jamais indexé. */
export const metadata: Metadata = NOINDEX_METADATA;

function PortalNav({ tenantName, initials }: { tenantName: string; initials: string }) {
  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-brand-gradient shadow-brand-lg">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        {/* Brand */}
        <Link aria-label="Accueil de l’espace locataire" href="/portal/dashboard" className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/20 backdrop-blur">
            <Building2 className="h-4.5 w-4.5 text-white" />
          </div>
          <div className="min-w-0 truncate">
            <span className="text-sm font-bold text-white">{APP_NAME}</span>
            <span className="hidden sm:block text-xs text-white/80 -mt-0.5">Espace locataire</span>
          </div>
        </Link>

        {/* Right side */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="hidden min-w-0 sm:flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/20 text-white text-xs font-bold">
              {initials}
            </div>
            <span className="text-sm text-white/80 max-w-[200px] truncate">{tenantName}</span>
          </div>
          <form action="/api/portal/logout" method="POST">
            <button
              type="submit"
              aria-label="Déconnexion"
              className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="text-sm">Déconnexion</span>
            </button>
          </form>
        </div>
      </div>

      <PortalNavigation />
    </header>
  );
}

/* ------------------------------------------------------------------ */
/*  Layout                                                             */
/* ------------------------------------------------------------------ */

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Session valide ET accès portail actif (une session révoquée n'affiche plus l'espace).
  const portal = await getPortalTenant();

  if (!portal) {
    return (
      <html lang="fr" suppressHydrationWarning>
        <body className="min-h-screen bg-background font-sans antialiased">
          <div className="flex min-h-screen flex-col items-center justify-center p-4">
            <div className="mb-8 flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-gradient text-white">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <span className="text-lg font-bold text-[var(--color-brand-deep)]">{APP_NAME}</span>
                <span className="text-xs text-muted-foreground block">Espace locataire</span>
              </div>
            </div>
            {children}
          </div>
        </body>
      </html>
    );
  }

  const tenant = await prisma.tenant.findFirst({
    where: { id: portal.tenantId, societyId: portal.societyId },
    select: {
      entityType: true,
      companyName: true,
      firstName: true,
      lastName: true,
    },
  });

  const tenantName = tenant
    ? tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyName ?? "Locataire")
      : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "Locataire"
    : "Locataire";

  const initials = tenant
    ? tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyName ?? "L").slice(0, 2).toUpperCase()
      : `${(tenant.firstName ?? "L")[0]}${(tenant.lastName ?? "")[0] ?? ""}`.toUpperCase()
    : "L";

  return (
    <html lang="fr" suppressHydrationWarning>
      <body className="min-h-screen bg-background font-sans antialiased">
        <a href="#contenu-portail" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-background focus:p-3">
          Aller au contenu
        </a>
        <PortalNav tenantName={tenantName} initials={initials} />
        <main id="contenu-portail" tabIndex={-1} className="scroll-mt-32 mx-auto max-w-6xl p-4 sm:p-6 lg:p-8">{children}</main>
        <footer className="border-t mt-12 py-6 text-center text-xs text-muted-foreground">
          <a className="inline-flex min-h-11 items-center underline" href="#contenu-portail">Revenir au début du contenu</a>
          <p>&copy; {new Date().getFullYear()} {APP_NAME} &middot; Espace locataire sécurisé</p>
        </footer>
      </body>
    </html>
  );
}

export const dynamic = "force-dynamic";
