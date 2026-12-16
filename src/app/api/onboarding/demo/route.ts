import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { createDemoData, DemoAlreadyExistsError } from "@/lib/onboarding-demo";
import { LeaseCreationError } from "@/lib/lease-creation";

/**
 * POST /api/onboarding/demo
 * Crée des données de démonstration pour le guide de démarrage, en une seule
 * transaction et par le service commun de création de bail
 * (`src/lib/onboarding-demo.ts`, A214 et A215).
 */
export async function POST() {
  const context = await requireActiveSocietyRouteContext({ minRole: "GESTIONNAIRE" });
  if (context instanceof NextResponse) return context;

  try {
    const data = await createDemoData(context.societyId, context.userId);
    return NextResponse.json({ data: { message: "Données de démonstration créées", ...data } });
  } catch (error) {
    if (error instanceof DemoAlreadyExistsError) {
      return NextResponse.json({ data: { message: "Des données existent déjà" } });
    }
    if (error instanceof LeaseCreationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[onboarding/demo]", error);
    return NextResponse.json(
      { error: "Les données de démonstration n'ont pas pu être créées. Aucune donnée partielle n'a été enregistrée : réessayez." },
      { status: 500 },
    );
  }
}
