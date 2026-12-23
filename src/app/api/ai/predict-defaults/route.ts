import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { buildPredictionSummary, collectTenantPaymentData, predictWithAI, calculateRiskScore } from "@/lib/ai-prediction";
import { env } from "@/lib/env";
import { aiQuotaResponse } from "@/lib/ai-quota";

export async function GET() {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "facturation", permission: "read" }, alsoRead: ["locataires"], minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) return context;

    // Un profil par locataire (tous ses baux en cours regroupés).
    const profiles = await collectTenantPaymentData(context.societyId);

    // Le modèle n'est appelé (et le quota IA décompté) que s'il y a au moins un
    // profil à analyser et une clé configurée ; sinon calcul par règles.
    const callsModel = Boolean(env.ANTHROPIC_API_KEY) && profiles.length > 0;
    if (callsModel) {
      const aiQuota = await aiQuotaResponse(context.societyId);
      if (aiQuota) return aiQuota;
    }
    const predictions = callsModel ? await predictWithAI(profiles) : profiles.map(calculateRiskScore);

    // Indicateurs calculés sur les mêmes profils que les prédictions (IA + règles).
    return NextResponse.json(buildPredictionSummary(predictions));
  } catch (error) {
    console.error("[AI Prediction]", error);
    return NextResponse.json({ error: "Erreur lors de l'analyse prédictive" }, { status: 500 });
  }
}
