import { NextRequest, NextResponse } from "next/server";
import { getFullSession } from "@/lib/auth-session";
import { ACTIVE_SOCIETY_COOKIE, ACTIVE_SOCIETY_COOKIE_OPTIONS } from "@/lib/active-society-cookie";
import { deleteDemoSociety, DemoSocietyNotFoundError, openDemoSociety } from "@/lib/demo-society-service";
import { LeaseCreationError } from "@/lib/lease-creation";

/**
 * POST /api/onboarding/demo — « Explorer une démo » (audit A264, A265).
 *
 * Ouvre la société de démonstration de l'utilisateur (créée au besoin, une par
 * utilisateur, données chargées en une transaction par `createDemoData`) et la
 * sélectionne comme société active. Ne crée plus rien dans la société active.
 *
 * Réponse : `{ data: { status: "creee" | "existante", societyId, message } }`,
 * ou `{ error }` avec un statut d'erreur — l'assistant distingue ainsi
 * « déjà prête » d'un échec.
 */
export async function POST() {
  const session = await getFullSession();
  if (!session?.user?.id) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });

  try {
    const result = await openDemoSociety(session.user.id);
    const message =
      result.status === "creee"
        ? "Société de démonstration créée : vous pouvez explorer l'application."
        : "Votre société de démonstration est déjà prête : vous y êtes.";
    const response = NextResponse.json({ data: { status: result.status, societyId: result.societyId, message } });
    response.cookies.set(ACTIVE_SOCIETY_COOKIE, result.societyId, ACTIVE_SOCIETY_COOKIE_OPTIONS);
    return response;
  } catch (error) {
    if (error instanceof LeaseCreationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[onboarding/demo]", error);
    return NextResponse.json(
      { error: "La démonstration n'a pas pu être préparée. Aucune donnée partielle n'a été enregistrée : réessayez." },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/onboarding/demo?societyId=… — « Supprimer la démo ».
 *
 * Supprime la société de démonstration de l'utilisateur et toutes ses données,
 * puis resélectionne sa société réelle.
 */
export async function DELETE(request: NextRequest) {
  const session = await getFullSession();
  if (!session?.user?.id) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });

  const societyId = request.nextUrl.searchParams.get("societyId");
  if (!societyId) return NextResponse.json({ error: "Société de démonstration non précisée." }, { status: 400 });

  try {
    const { nextSocietyId } = await deleteDemoSociety(session.user.id, societyId);
    const response = NextResponse.json({
      data: { message: "La société de démonstration et ses données ont été supprimées.", nextSocietyId },
    });
    if (nextSocietyId) {
      response.cookies.set(ACTIVE_SOCIETY_COOKIE, nextSocietyId, ACTIVE_SOCIETY_COOKIE_OPTIONS);
    } else {
      response.cookies.delete(ACTIVE_SOCIETY_COOKIE);
    }
    return response;
  } catch (error) {
    if (error instanceof DemoSocietyNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error("[onboarding/demo DELETE]", error);
    return NextResponse.json(
      { error: "La société de démonstration n'a pas pu être supprimée. Rien n'a été effacé : réessayez." },
      { status: 500 },
    );
  }
}
