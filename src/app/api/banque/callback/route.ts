import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE, ACTIVE_SOCIETY_COOKIE_OPTIONS } from "@/lib/active-society-cookie";
import { consumePowensState } from "@/lib/powens-state";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedRouteContext } from "@/lib/api-auth";
import { requireSocietyAccess } from "@/lib/permissions";

/**
 * Callback Powens Open Banking (PSD2).
 * Powens redirige ici apres que l'utilisateur a autorise l'acces a sa banque.
 * URL : ?connection_id=XXX&state=identifiant.nonce
 *
 * Sécurisé : l'utilisateur authentifié doit être au moins GESTIONNAIRE de la
 * société propriétaire de la connexion.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const state = searchParams.get("state");
  const powensConnectionId = searchParams.get("connection_id");

  if (!state) {
    redirect("/banque?error=missing_state");
  }

  // Vérifier l'authentification
  const context = await requireAuthenticatedRouteContext();
  if (context instanceof Response) {
    redirect("/login?callbackUrl=" + encodeURIComponent(request.url));
  }

  // Vérifier que la connexion appartient à une société où l'utilisateur est au
  // moins gestionnaire (les redirections sont faites hors du try : redirect()
  // lève une exception interne qui ne doit pas être interceptée).
  const connectionId = await consumePowensState(context.userId, state);
  if (!connectionId) redirect("/banque?error=invalid_state");
  const bankConnection = await prisma.bankConnection.findUnique({
    where: { id: connectionId },
    select: { societyId: true },
  });
  if (!bankConnection) {
    redirect("/banque?error=connection_not_found");
  }

  let authorized = true;
  try {
    await requireSocietyAccess(context.userId, bankConnection.societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "read" });
  } catch {
    authorized = false;
  }
  if (!authorized) {
    redirect("/banque?error=unauthorized");
  }

  let updated = true;
  try {
    await prisma.bankConnection.update({
      where: { id: connectionId },
      data: {
        status: "active",
        powensConnectionId: powensConnectionId ?? null,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        // Reset du suivi d'alertes : la connexion vient d'être renouvelée,
        // le prochain cycle de notifications (D-15 → EXPIRED) partira à zéro.
        lastExpiryNoticeStage: null,
        lastExpiryNoticeAt: null,
      },
    });
  } catch (err) {
    console.error("[callback] Erreur mise a jour connexion:", err);
    updated = false;
  }
  if (!updated) {
    redirect("/banque?error=callback_failed");
  }

  // Après reconnexion, l’amorçage générique perdrait la référence de synchronisation.
  // Seule la société autorisée de cette connexion peut initialiser le choix manquant.
  const store = await cookies();
  if (!store.get(ACTIVE_SOCIETY_COOKIE)?.value) {
    store.set(ACTIVE_SOCIETY_COOKIE, bankConnection.societyId, ACTIVE_SOCIETY_COOKIE_OPTIONS);
  }
  redirect("/banque/connexion?ref=" + connectionId);
}
