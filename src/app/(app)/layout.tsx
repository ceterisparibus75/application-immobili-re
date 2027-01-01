import { SessionProvider } from "@/providers/session-provider";
import { getOptionalAccessibleActiveSocietyId } from "@/lib/active-society";
import { auth } from "@/lib/auth";
import { isHalfLoggedSession } from "@/lib/auth-jwt";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { getSocieties } from "@/actions/society";
import { SocietyProvider } from "@/providers/society-provider";
import { NotificationsProvider } from "@/providers/notifications-provider";
import { TopNav } from "@/components/layout/top-nav";
import { Header } from "@/components/layout/header";
import { Breadcrumb } from "@/components/layout/breadcrumb";
import { DemoSocietyBanner } from "@/components/layout/demo-society-banner";
import { SubscriptionBanner } from "@/components/layout/subscription-banner";
import { IdleTimeoutProvider } from "@/providers/idle-timeout-provider";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { PageTransition } from "@/components/ui/page-transition";
import { OnboardingWizard } from "@/components/onboarding-wizard";
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog";
import { SkipToContent, KeyboardFocusIndicator } from "@/components/ui/accessibility";
import { requiresTwoFactor } from "@/lib/plan-limits";
import { prisma } from "@/lib/prisma";

async function hasThirdPartyManagedLease(societyId: string): Promise<boolean> {
  const lease = await prisma.lease.findFirst({
    where: {
      societyId,
      deletedAt: null,
      isThirdPartyManaged: true,
    },
    select: { id: true },
  });

  return Boolean(lease);
}

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const h = await headers();
  const pathname = h.get("x-pathname") ?? "";

  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }
  // Session à moitié ouverte (second facteur en attente) : aucune page de l'espace.
  if (isHalfLoggedSession(session)) {
    redirect("/login/two-factor");
  }

  // Verifier si le 2FA est obligatoire (administrateurs) mais pas encore active
  const isSecurityPage = pathname.startsWith("/settings/security");

  // Lectures indépendantes lancées ensemble (elles s'enchaînaient : 4 à 5 allers-retours
  // vers la base avant le premier octet de chaque page). Les redirections gardent leur ordre.
  const cookieStore = await cookies();
  const activeSocietyIdFromCookie = cookieStore.get("active-society-id")?.value;
  const [user, societies, cookieSocietyHasThirdPartyLease, signatureSocietyId] = await Promise.all([
    isSecurityPage
      ? null
      : prisma.user.findUnique({
          where: { id: session.user.id },
          select: { twoFactorEnabled: true },
        }),
    getSocieties(),
    // Lu par anticipation pour la société du cookie ; utilisé seulement si l'utilisateur en est membre.
    activeSocietyIdFromCookie ? hasThirdPartyManagedLease(activeSocietyIdFromCookie) : false,
    getOptionalAccessibleActiveSocietyId(session.user.id, {
      minRole: "GESTIONNAIRE", module: "documents", permission: "read",
    }),
  ]);

  if (!isSecurityPage && !user?.twoFactorEnabled) {
    const mustEnable2FA = await requiresTwoFactor(session.user.id);
    if (mustEnable2FA) {
      redirect("/settings/security?setup2fa=required");
    }
  }

  if (societies.length === 0) {
    const isSetup =
      pathname.startsWith("/proprietaire/setup") ||
      pathname.startsWith("/societes/nouvelle") ||
      pathname.startsWith("/compte");
    if (!isSetup) {
      redirect("/proprietaire/setup");
    }
  }

  // Si l'utilisateur a des sociétés mais aucun cookie actif (première connexion,
  // cookie expiré/effacé), la plupart des pages server lisent
  // `headers().get("x-society-id")` qui est injecté par le middleware depuis
  // ce cookie — absent, elles redirigent vers /login → boucle infinie.
  // On amorce le cookie en passant par /api/society/bootstrap qui 302 sur place.
  const cookieMatchesMembership =
    !!activeSocietyIdFromCookie &&
    societies.some((society) => society.id === activeSocietyIdFromCookie);
  if (!cookieMatchesMembership && societies.length > 0) {
    const target = pathname || "/dashboard";
    redirect(`/api/society/bootstrap?redirect=${encodeURIComponent(target)}`);
  }

  // Ici, soit le cookie désigne une société de l'utilisateur, soit il n'en a aucune.
  const navigationFeatures = {
    showSignatureCenter: cookieMatchesMembership && signatureSocietyId === activeSocietyIdFromCookie,
    showThirdPartyManagement: cookieMatchesMembership ? cookieSocietyHasThirdPartyLease : false,
  };

  return (
    <SessionProvider session={{
      expires: session.expires,
      user: { id: session.user.id, email: session.user.email, name: session.user.name, image: session.user.image },
    }}>
      <SocietyProvider initialSocieties={societies}>
        <NotificationsProvider>
        <IdleTimeoutProvider>
          <KeyboardShortcutsProvider>
            <ConfirmDialogProvider>
            <SkipToContent />
            <KeyboardFocusIndicator />
            <div className="flex flex-col h-screen overflow-hidden">
              <TopNav navigationFeatures={navigationFeatures} />
              <Header navigationFeatures={navigationFeatures} />
              <SubscriptionBanner />
              <DemoSocietyBanner />
              <Breadcrumb />
              <main id="main-content" className="flex-1 overflow-y-auto px-6 py-6 lg:px-8" role="main">
                <PageTransition>{children}</PageTransition>
              </main>
            </div>
            <OnboardingWizard />
            </ConfirmDialogProvider>
          </KeyboardShortcutsProvider>
        </IdleTimeoutProvider>
        </NotificationsProvider>
      </SocietyProvider>
    </SessionProvider>
  );
}
