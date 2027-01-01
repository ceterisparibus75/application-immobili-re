"use server";

import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { prisma } from "@/lib/prisma";
import { requireSuperAdmin, ForbiddenError } from "@/lib/permissions";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  createValuationSchema,
  runAiAnalysisSchema,
  uploadExpertReportSchema,
  searchComparablesSchema,
  updateValuationResultsSchema,
  type CreateValuationInput,
  type RunAiAnalysisInput,
  type SearchComparablesInput,
  type UpdateValuationResultsInput,
} from "@/validations/valuation";
import { collectBuildingData } from "@/lib/valuation/data-collector";
import { searchDvfTransactions } from "@/lib/valuation/dvf-service";
import { callClaude, callOpenAI, extractReportData } from "@/lib/valuation/ai-service";
import { ReportReviewError, reportWarning } from "@/lib/valuation/report-review";
import type { AiValuationResult } from "@/lib/valuation/types";
import { consumeAiQuota } from "@/lib/ai-quota";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

// ============================================================
// Création d'une évaluation
// ============================================================

export async function createValuation(
  societyId: string,
  input: CreateValuationInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = createValuationSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    // Vérifier que l'immeuble appartient à la société
    const building = await prisma.building.findFirst({
      where: { id: parsed.data.buildingId, societyId },
    });
    if (!building) return { success: false, error: "Immeuble introuvable" };

    // Limite : 2 avis de valeur par an et par immeuble
    const yearStart = new Date(new Date().getFullYear(), 0, 1);
    const valuationsThisYear = await prisma.propertyValuation.count({
      where: {
        buildingId: parsed.data.buildingId,
        societyId,
        createdAt: { gte: yearStart },
      },
    });
    if (valuationsThisYear >= 2) {
      return { success: false, error: "Limite atteinte : 2 avis de valeur maximum par an et par immeuble" };
    }

    const valuation = await prisma.propertyValuation.create({
      data: {
        buildingId: parsed.data.buildingId,
        societyId,
        createdBy: context.userId,
        status: "DRAFT",
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "PropertyValuation",
      entityId: valuation.id,
      details: { buildingId: building.id, buildingName: building.name },
    });

    revalidatePath(`/patrimoine/immeubles/${building.id}/valorisation`);
    return { success: true, data: { id: valuation.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createValuation]", error);
    return { success: false, error: "Erreur lors de la création de l'évaluation" };
  }
}

// ============================================================
// Lancer les analyses IA
// ============================================================

export async function runAiAnalysis(
  societyId: string,
  valuationId: string,
  input: RunAiAnalysisInput
): Promise<ActionResult<{ analysisCount: number; partial?: boolean; warning?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = runAiAnalysisSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const valuation = await prisma.propertyValuation.findFirst({
      where: { id: valuationId, societyId },
    });
    if (!valuation) return { success: false, error: "Évaluation introuvable" };
    const aiQuotaError = await consumeAiQuota(societyId, Math.max(1, parsed.data.providers.length));
    if (aiQuotaError) return { success: false, error: aiQuotaError };

    // Passer en IN_PROGRESS
    await prisma.propertyValuation.update({
      where: { id: valuationId },
      data: { status: "IN_PROGRESS" },
    });

    // Récupérer les infos du building pour la recherche DVF
    const building = await prisma.building.findFirst({
      where: { id: valuation.buildingId, societyId },
      select: { postalCode: true, city: true, latitude: true, longitude: true },
    });

    // 1. Rafraîchir systématiquement les comparables DVF avant chaque analyse
    if (building) {
      try {
        const transactions = await searchDvfTransactions({
          postalCode: building.postalCode,
          city: building.city,
          latitude: building.latitude,
          longitude: building.longitude,
          radiusKm: 5,
          periodYears: 3,
        });
        // Remplacer les DVF de CETTE évaluation seulement si la recherche a rendu des
        // résultats : le service DVF rend [] en cas de panne, les anciens sont alors gardés.
        // Les comparables saisis à la main (source ≠ DVF) ne sont jamais touchés.
        const toInsert = transactions.slice(0, 50);
        if (toInsert.length > 0) {
          await prisma.comparableSale.deleteMany({ where: { valuationId, source: "DVF" } });
          await prisma.comparableSale.createMany({
            data: toInsert.map((t) => ({
              valuationId,
              source: "DVF",
              sourceReference: t.id,
              address: t.address,
              city: t.city,
              postalCode: t.postalCode,
              saleDate: new Date(t.saleDate),
              salePrice: t.salePrice,
              builtArea: t.builtArea,
              landArea: t.landArea,
              pricePerSqm: t.pricePerSqm,
              propertyType: t.propertyType,
              distanceKm: t.distanceKm,
            })),
          });
        }
      } catch (error) {
        console.error("[runAiAnalysis] DVF refresh failed (non-blocking):", error);
      }
    }

    // 2. Collecter les données du building (inclut automatiquement les comparables et rapports experts existants)
    const buildingData = await collectBuildingData(societyId, valuation.buildingId);

    // 3. Lancer les analyses IA en parallèle
    const providers = parsed.data.providers;
    const promises: Promise<{ provider: "CLAUDE" | "OPENAI"; result: AiValuationResult; rawResponse: string; durationMs: number; tokenCount: number }>[] = [];

    if (providers.includes("CLAUDE")) {
      promises.push(
        callClaude(buildingData).then((r) => ({ provider: "CLAUDE" as const, ...r }))
      );
    }
    if (providers.includes("OPENAI")) {
      promises.push(
        callOpenAI(buildingData).then((r) => ({ provider: "OPENAI" as const, ...r }))
      );
    }

    const results = await Promise.allSettled(promises);
    let analysisCount = 0;
    // Analyses de CETTE campagne uniquement (audit A53) : une relance ne mélange
    // jamais ses résultats avec ceux des campagnes précédentes de l'évaluation.
    const campaignAnalyses: AggregatableAnalysis[] = [];
    const failedProviders: string[] = [];

    for (const settled of results) {
      if (settled.status === "fulfilled") {
        const { provider, result, rawResponse, durationMs, tokenCount } = settled.value;
        await prisma.aiValuationAnalysis.create({
          data: {
            valuationId,
            provider,
            modelVersion: provider === "CLAUDE" ? "claude-sonnet-4-20250514" : "gpt-4o-mini",
            inputPayload: buildingData as object,
            rawResponse,
            structuredResult: result as object,
            estimatedValue: result.summary.estimatedValueMid,
            rentalValue: result.summary.rentalValue,
            pricePerSqm: result.summary.pricePerSqm,
            capRate: result.summary.capitalizationRate,
            methodology: [
              result.methodology.comparisonMethod.applied ? "Comparaison" : null,
              result.methodology.incomeMethod.applied ? "Capitalisation" : null,
              result.methodology.costMethod.applied ? "Coût de remplacement" : null,
            ]
              .filter(Boolean)
              .join(", "),
            strengths: result.swot.strengths,
            weaknesses: result.swot.weaknesses,
            opportunities: result.swot.opportunities,
            threats: result.swot.threats,
            confidence: result.summary.confidence,
            durationMs,
            tokenCount,
          },
        });
        campaignAnalyses.push({
          estimatedValue: result.summary.estimatedValueMid,
          rentalValue: result.summary.rentalValue,
          pricePerSqm: result.summary.pricePerSqm,
          capRate: result.summary.capitalizationRate,
        });
        analysisCount++;
      } else {
        const reason = settled.reason instanceof Error ? settled.reason.message : String(settled.reason);
        console.error("[runAiAnalysis] Provider failed:", reason, settled.reason);
        failedProviders.push(PROVIDER_LABELS[providerAt(providers, results.indexOf(settled))]);
      }
    }

    const aggregate = aggregateCampaign(campaignAnalyses);

    // Aucune analyse exploitable (audit A52) : l'évaluation ne reste pas « En cours »,
    // elle repasse en brouillon (pas de statut d'échec dans ValuationStatus) et
    // l'action renvoie une erreur ; la valeur de marché de l'immeuble est conservée.
    if (!aggregate) {
      await prisma.propertyValuation.update({
        where: { id: valuationId },
        data: { status: "DRAFT" },
      });
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "CREATE",
        entity: "AiValuationAnalysis",
        entityId: valuationId,
        details: { providers: parsed.data.providers, analysisCount, failedProviders },
      });
      revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation`);
      return {
        success: false,
        error:
          analysisCount === 0
            ? `Aucune analyse IA n'a abouti (${failedProviders.join(" et ")} indisponible${failedProviders.length > 1 ? "s" : ""}). L'évaluation reste en brouillon et la valeur de marché de l'immeuble est inchangée. Réessayez plus tard.`
            : "Les analyses IA n'ont fourni aucune valeur exploitable. L'évaluation reste en brouillon et la valeur de marché de l'immeuble est inchangée.",
      };
    }

    await prisma.propertyValuation.update({
      where: { id: valuationId },
      data: { status: "COMPLETED", ...aggregate },
    });

    // Mettre à jour la valeur vénale de l'immeuble (impacte LTV et ratios financiers)
    await prisma.building.update({
      where: { id: valuation.buildingId },
      data: { marketValue: aggregate.estimatedValueMid },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "AiValuationAnalysis",
      entityId: valuationId,
      details: failedProviders.length > 0
        ? { providers: parsed.data.providers, analysisCount, failedProviders }
        : { providers: parsed.data.providers, analysisCount },
    });

    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation`);
    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}`);
    revalidatePath("/dashboard");
    revalidatePath("/proprietaire");
    revalidateSocietyAnalytics(societyId);
    // Succès partiel (une seule IA sur deux) : signalé à l'utilisateur
    const warning = failedProviders.length > 0
      ? `Évaluation partielle : ${failedProviders.join(" et ")} n'a pas répondu, résultat établi sur ${analysisCount} analyse${analysisCount > 1 ? "s" : ""}.`
      : undefined;
    return { success: true, data: warning ? { analysisCount, partial: true, warning } : { analysisCount } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[runAiAnalysis]", error);
    return { success: false, error: "Erreur lors de l'analyse IA" };
  }
}

// ============================================================
// Upload rapport d'expertise PDF
// ============================================================

export async function uploadExpertReport(
  societyId: string,
  valuationId: string,
  formData: FormData
): Promise<ActionResult<{ id: string; warning?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const file = formData.get("file") as File | null;
    if (!file) return { success: false, error: "Aucun fichier fourni" };

    const metaParsed = uploadExpertReportSchema.safeParse({
      expertName: formData.get("expertName"),
      reportDate: formData.get("reportDate"),
      reportReference: formData.get("reportReference") ?? undefined,
    });
    if (!metaParsed.success) {
      return { success: false, error: metaParsed.error.errors.map((e) => e.message).join(", ") };
    }

    const valuation = await prisma.propertyValuation.findFirst({
      where: { id: valuationId, societyId },
    });
    if (!valuation) return { success: false, error: "Évaluation introuvable" };

    // Lire le buffer du fichier
    const buffer = Buffer.from(await file.arrayBuffer());

    // Stocker le fichier (URL temporaire locale en attendant Supabase)
    const fileUrl = `/api/storage/valuations/${valuationId}/${file.name}`;

    // Extraire les données via IA
    let extractedData: object = {};
    let estimatedValue: number | null = null;
    let rentalValue: number | null = null;
    let pricePerSqm: number | null = null;
    let capRate: number | null = null;
    let usableArea: number | null = null;
    let methodology: string | null = null;

    let warning: string | null = null;
    try {
      // La lecture locale doit réussir avant le décompte. Aucun appel IA sans accord.
      const { result } = await extractReportData(buffer, () => consumeAiQuota(societyId));
      const { valuation: values, property } = result;
      const numbers = [values.estimatedValue, values.rentalValue, values.pricePerSqm, values.capRate, property.totalArea];
      if (numbers.some((value) => value !== null && !Number.isFinite(value)) ||
          !Array.isArray(values.methodsUsed) || !values.methodsUsed.every((m) => typeof m === "string")) {
        throw new ReportReviewError("failed");
      }
      // Affecter les valeurs ensemble pour que tout échec laisse la fiche sans estimation.
      methodology = values.methodsUsed.join(", ") || null;
      extractedData = result;
      estimatedValue = values.estimatedValue;
      rentalValue = values.rentalValue;
      pricePerSqm = values.pricePerSqm;
      capRate = values.capRate;
      usableArea = property.totalArea;
    } catch (error) {
      const issue = error instanceof ReportReviewError ? error : new ReportReviewError("failed");
      extractedData = {
        error: "Extraction automatique échouée",
        reviewReason: issue.reason,
        ...(issue.pages.length && { reviewPages: issue.pages }),
      };
      warning = reportWarning(extractedData);
    }

    const report = await prisma.expertReport.create({
      data: {
        valuationId,
        expertName: metaParsed.data.expertName,
        reportDate: new Date(metaParsed.data.reportDate),
        reportReference: metaParsed.data.reportReference ?? null,
        fileUrl,
        fileName: file.name,
        fileSize: file.size,
        extractedData,
        estimatedValue,
        rentalValue,
        pricePerSqm,
        capRate,
        usableArea,
        methodology,
      },
    });

    // Mettre à jour la valeur vénale de l'immeuble si l'expert fournit une estimation
    if (estimatedValue) {
      await prisma.building.update({
        where: { id: valuation.buildingId },
        data: { marketValue: estimatedValue },
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ExpertReport",
      entityId: report.id,
      details: { expertName: metaParsed.data.expertName, fileName: file.name },
    });

    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation`);
    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation/${valuationId}`);
    return { success: true, data: { id: report.id, ...(warning && { warning }) } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[uploadExpertReport]", error);
    return { success: false, error: "Erreur lors de l'import du rapport" };
  }
}

// ============================================================
// Recherche de comparables DVF
// ============================================================

export async function searchComparables(
  societyId: string,
  valuationId: string,
  input: SearchComparablesInput
): Promise<ActionResult<{ count: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "read" });

    const parsed = searchComparablesSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const valuation = await prisma.propertyValuation.findFirst({
      where: { id: valuationId, societyId },
      include: { building: { select: { latitude: true, longitude: true, city: true, postalCode: true } } },
    });
    if (!valuation) return { success: false, error: "Évaluation introuvable" };

    const transactions = await searchDvfTransactions({
      postalCode: valuation.building.postalCode,
      city: valuation.building.city,
      latitude: valuation.building.latitude,
      longitude: valuation.building.longitude,
      radiusKm: parsed.data.radiusKm,
      periodYears: parsed.data.periodYears,
      propertyTypes: parsed.data.propertyTypes,
    });

    // Remplacer les comparables DVF de cette évaluation (max 50) seulement après une
    // recherche fructueuse : une panne DVF (résultat vide ou erreur) garde les anciens.
    // Les comparables saisis à la main (source ≠ DVF) ne sont jamais touchés.
    const toInsert = transactions.slice(0, 50);
    if (toInsert.length > 0) {
      await prisma.comparableSale.deleteMany({
        where: { valuationId, source: "DVF" },
      });
      await prisma.comparableSale.createMany({
        data: toInsert.map((t) => ({
          valuationId,
          source: "DVF",
          sourceReference: t.id,
          address: t.address,
          city: t.city,
          postalCode: t.postalCode,
          saleDate: new Date(t.saleDate),
          salePrice: t.salePrice,
          builtArea: t.builtArea,
          landArea: t.landArea,
          pricePerSqm: t.pricePerSqm,
          propertyType: t.propertyType,
          distanceKm: t.distanceKm,
        })),
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ComparableSale",
      entityId: valuationId,
      details: { count: toInsert.length, radiusKm: parsed.data.radiusKm },
    });

    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation`);
    return { success: true, data: { count: toInsert.length } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[searchComparables]", error);
    return { success: false, error: "Erreur lors de la recherche de comparables" };
  }
}

// ============================================================
// Mise à jour des résultats synthétiques
// ============================================================

export async function updateValuationResults(
  societyId: string,
  valuationId: string,
  input: UpdateValuationResultsInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateValuationResultsSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const valuation = await prisma.propertyValuation.findFirst({
      where: { id: valuationId, societyId },
    });
    if (!valuation) return { success: false, error: "Évaluation introuvable" };

    await prisma.propertyValuation.update({
      where: { id: valuationId },
      data: parsed.data,
    });

    // Mettre à jour la valeur vénale de l'immeuble si estimatedValueMid est modifié
    if (parsed.data.estimatedValueMid != null) {
      await prisma.building.update({
        where: { id: valuation.buildingId },
        data: { marketValue: parsed.data.estimatedValueMid },
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "PropertyValuation",
      entityId: valuationId,
      details: { updatedFields: Object.keys(parsed.data) },
    });

    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation`);
    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}`);
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateValuationResults]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

// ============================================================
// Évaluation en lot (batch)
// ============================================================

export async function batchCreatePropertyValuations(
  societyId: string,
  buildingIds: string[]
): Promise<ActionResult<{ created: number; skipped: number; errors: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    if (buildingIds.length === 0) return { success: false, error: "Aucun immeuble sélectionné" };
    if (buildingIds.length > 20) return { success: false, error: "Maximum 20 immeubles à la fois" };

    const yearStart = new Date(new Date().getFullYear(), 0, 1);
    let created = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const buildingId of buildingIds) {
      try {
        const building = await prisma.building.findFirst({ where: { id: buildingId, societyId } });
        if (!building) { errors.push(`Immeuble introuvable`); continue; }

        const count = await prisma.propertyValuation.count({
          where: { buildingId, societyId, createdAt: { gte: yearStart } },
        });
        if (count >= 2) { skipped++; continue; }

        const valuation = await prisma.propertyValuation.create({
          data: { buildingId, societyId, createdBy: context.userId, status: "DRAFT" },
        });

        // Lancer l'analyse IA automatiquement ; un échec (aucune IA) est compté (A52)
        const analysis = await runAiAnalysis(societyId, valuation.id, { providers: ["CLAUDE", "OPENAI"] });
        if (!analysis.success) {
          errors.push(`${building.name} : ${analysis.error ?? "analyse IA en échec"}`);
          continue;
        }
        created++;
      } catch (err) {
        console.error(`[batchValuation] ${buildingId}:`, err);
        errors.push(`Erreur pour un immeuble`);
      }
    }

    revalidatePath("/patrimoine");
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { created, skipped, errors } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[batchCreatePropertyValuations]", error);
    return { success: false, error: "Erreur lors de l'évaluation en lot" };
  }
}

// ============================================================
// Lecture
// ============================================================

export async function getValuation(societyId: string, valuationId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" }))) return null;

  return prisma.propertyValuation.findFirst({
    where: { id: valuationId, societyId },
    include: {
      building: { select: { id: true, name: true, addressLine1: true, city: true, postalCode: true, buildingType: true, totalArea: true, latitude: true, longitude: true } },
      aiAnalyses: { orderBy: { executedAt: "desc" } },
      expertReports: { orderBy: { reportDate: "desc" } },
      comparableSales: { orderBy: { saleDate: "desc" } },
      consolidatedReport: true,
    },
  });
}

export async function getValuations(societyId: string, buildingId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" }))) return [];

  return prisma.propertyValuation.findMany({
    where: { societyId, buildingId },
    include: {
      _count: { select: { aiAnalyses: true, expertReports: true, comparableSales: true } },
    },
    orderBy: { valuationDate: "desc" },
  });
}

// ============================================================
// Suppression
// ============================================================

export async function deleteValuation(
  societyId: string,
  valuationId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "delete" });

    const valuation = await prisma.propertyValuation.findFirst({
      where: { id: valuationId, societyId },
    });
    if (!valuation) return { success: false, error: "Évaluation introuvable" };

    await prisma.propertyValuation.delete({ where: { id: valuationId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "PropertyValuation",
      entityId: valuationId,
    });

    revalidatePath(`/patrimoine/immeubles/${valuation.buildingId}/valorisation`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteValuation]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

// ============================================================
// Helpers
// ============================================================

const PROVIDER_LABELS: Record<"CLAUDE" | "OPENAI", string> = { CLAUDE: "Claude", OPENAI: "OpenAI" };

/** Fournisseur de la i-ème promesse lancée (ordre : Claude puis OpenAI, s'ils sont demandés). */
function providerAt(providers: readonly string[], index: number): "CLAUDE" | "OPENAI" {
  const launched = (["CLAUDE", "OPENAI"] as const).filter((p) => providers.includes(p));
  return launched[index] ?? "CLAUDE";
}

type AggregatableAnalysis = {
  estimatedValue: number | null;
  rentalValue: number | null;
  pricePerSqm: number | null;
  capRate: number | null;
};

/**
 * Valeurs synthétiques d'une campagne d'analyses (fourchette basse/haute,
 * moyenne). `null` si aucune analyse ne fournit de valeur vénale.
 */
function aggregateCampaign(analyses: AggregatableAnalysis[]) {
  const values = analyses.filter((a) => a.estimatedValue != null).map((a) => a.estimatedValue!);
  if (values.length === 0) return null;
  return {
    estimatedValueLow: Math.min(...values),
    estimatedValueMid: values.reduce((a, b) => a + b, 0) / values.length,
    estimatedValueHigh: Math.max(...values),
    estimatedRentalValue: average(analyses.map((a) => a.rentalValue)),
    pricePerSqm: average(analyses.map((a) => a.pricePerSqm)),
    capitalizationRate: average(analyses.map((a) => a.capRate)),
  };
}

function average(values: (number | null)[]): number | null {
  const valid = values.filter((v): v is number => v != null);
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

// ============================================================
// Relancer les évaluations IA pour tous les immeubles
// ============================================================
//
// Réservé au super-administrateur. Ne supprime RIEN (audit A51, 17/12/2026) :
// chaque immeuble reçoit une NOUVELLE évaluation ; les évaluations antérieures,
// leurs analyses IA, rapports d'experts, comparables et rapports consolidés
// restent intacts (historique). La valeur de marché de l'immeuble n'est mise à
// jour qu'après le succès de sa nouvelle évaluation ; en cas d'échec, elle est
// conservée et l'évaluation créée reste en brouillon (DRAFT), comptée en échec.

export type RerunAllValuationsResult = {
  /** Immeubles dont la nouvelle évaluation a abouti (valeur de marché mise à jour). */
  created: number;
  /** Immeubles en échec (valeur de marché conservée). */
  failed: number;
  /** Détail des échecs : « Nom de l'immeuble : raison ». */
  errors: string[];
  /** Bilan lisible : « 3 biens réévalués, 2 en échec : … ». */
  message: string;
};

function pluralBiens(n: number): string {
  return `${n} bien${n > 1 ? "s" : ""}`;
}

export async function rerunAllValuations(): Promise<ActionResult<RerunAllValuationsResult>> {
  try {
    const context = await requireAuthenticatedActionContext();

    await requireSuperAdmin(context.userId);

    // 1. Récupérer toutes les sociétés de l'utilisateur
    const userSocieties = await prisma.userSociety.findMany({
      where: { userId: context.userId },
      select: { societyId: true },
    });
    const societyIds = userSocieties.map((us) => us.societyId);

    // 2. Récupérer tous les immeubles (aucune suppression, aucune remise à zéro)
    const buildings = await prisma.building.findMany({
      where: { societyId: { in: societyIds } },
      select: { id: true, societyId: true, name: true },
    });

    let created = 0;
    const errors: string[] = [];

    // 3. Pour chaque immeuble, créer une NOUVELLE évaluation + lancer l'analyse IA
    for (const building of buildings) {
      let valuationId: string | null = null;
      // Interrupteur IA et quota de la société de l'immeuble (revue du 20/12/2026) :
      // deux analyses (Claude et OpenAI). Société à l'IA désactivée = immeuble sauté.
      const aiRefusal = await consumeAiQuota(building.societyId, 2);
      if (aiRefusal) {
        errors.push(`${building.name} : ${aiRefusal}`);
        continue;
      }
      try {
        const valuation = await prisma.propertyValuation.create({
          data: {
            buildingId: building.id,
            societyId: building.societyId,
            createdBy: context.userId,
            status: "IN_PROGRESS",
          },
        });
        valuationId = valuation.id;

        // Recherche DVF (non bloquante) : comparables rattachés à la nouvelle évaluation
        try {
          const buildingFull = await prisma.building.findFirst({
            where: { id: building.id },
            select: { city: true, postalCode: true, buildingType: true },
          });
          if (buildingFull) {
            const transactions = await searchDvfTransactions({
              city: buildingFull.city,
              postalCode: buildingFull.postalCode,
              radiusKm: 10,
              periodYears: 3,
              propertyTypes: [buildingFull.buildingType],
            });
            const toInsert = transactions.slice(0, 50);
            if (toInsert.length > 0) {
              await prisma.comparableSale.createMany({
                data: toInsert.map((t) => ({
                  valuationId: valuation.id,
                  source: "DVF",
                  sourceReference: t.id,
                  address: t.address,
                  city: t.city,
                  postalCode: t.postalCode,
                  saleDate: new Date(t.saleDate),
                  salePrice: t.salePrice,
                  builtArea: t.builtArea,
                  landArea: t.landArea,
                  pricePerSqm: t.pricePerSqm,
                  propertyType: t.propertyType,
                  distanceKm: t.distanceKm,
                })),
              });
            }
          }
        } catch (error) {
          console.error("[rerunAllValuations] Recherche DVF échouée (non bloquante) :", error);
        }

        // Collecter les données et lancer les analyses
        const buildingData = await collectBuildingData(building.societyId, building.id);
        const promises = [
          callClaude(buildingData).then((r) => ({ provider: "CLAUDE" as const, ...r })),
          callOpenAI(buildingData).then((r) => ({ provider: "OPENAI" as const, ...r })),
        ];

        const results = await Promise.allSettled(promises);
        // Seules les analyses de CETTE campagne sont agrégées (jamais l'historique)
        const analyses: AggregatableAnalysis[] = [];
        const providerErrors: string[] = [];

        for (const settled of results) {
          if (settled.status === "fulfilled") {
            const { provider, result, rawResponse, durationMs, tokenCount } = settled.value;
            await prisma.aiValuationAnalysis.create({
              data: {
                valuationId: valuation.id,
                provider,
                modelVersion: provider === "CLAUDE" ? "claude-sonnet-4-20250514" : "gpt-4o-mini",
                inputPayload: buildingData as object,
                rawResponse,
                structuredResult: result as object,
                estimatedValue: result.summary.estimatedValueMid,
                rentalValue: result.summary.rentalValue,
                pricePerSqm: result.summary.pricePerSqm,
                capRate: result.summary.capitalizationRate,
                confidence: result.summary.confidence,
                methodology: [
                  result.methodology.comparisonMethod.applied ? "Comparaison" : null,
                  result.methodology.incomeMethod.applied ? "Capitalisation" : null,
                  result.methodology.costMethod.applied ? "Coût de remplacement" : null,
                ].filter(Boolean).join(", "),
                strengths: result.swot.strengths,
                weaknesses: result.swot.weaknesses,
                opportunities: result.swot.opportunities,
                threats: result.swot.threats,
                durationMs,
                tokenCount,
              },
            });
            analyses.push({
              estimatedValue: result.summary.estimatedValueMid,
              rentalValue: result.summary.rentalValue,
              pricePerSqm: result.summary.pricePerSqm,
              capRate: result.summary.capitalizationRate,
            });
          } else {
            const reason = settled.reason instanceof Error ? settled.reason.message : String(settled.reason);
            console.error("[rerunAllValuations] Fournisseur IA en échec :", reason);
            providerErrors.push(reason);
          }
        }

        // Agréger les résultats
        const aggregate = aggregateCampaign(analyses);
        if (aggregate) {
          await prisma.propertyValuation.update({
            where: { id: valuation.id },
            data: { status: "COMPLETED", ...aggregate },
          });
          // Valeur de marché mise à jour seulement après le succès de la nouvelle évaluation
          await prisma.building.update({
            where: { id: building.id },
            data: { marketValue: aggregate.estimatedValueMid },
          });
          created++;
        } else {
          await prisma.propertyValuation.update({
            where: { id: valuation.id },
            data: { status: "DRAFT" },
          });
          errors.push(
            `${building.name} : aucune analyse IA n'a abouti${providerErrors.length > 0 ? ` (${providerErrors.join(" ; ")})` : ""}, valeur de marché conservée`
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[rerunAllValuations] ${building.id}:`, err);
        // Une évaluation créée mais interrompue ne doit pas rester « En cours »
        if (valuationId) {
          await prisma.propertyValuation
            .update({ where: { id: valuationId }, data: { status: "DRAFT" } })
            .catch(() => undefined);
        }
        errors.push(`${building.name} : ${msg}, valeur de marché conservée`);
      }
    }

    const failed = errors.length;
    const message =
      `${pluralBiens(created)} réévalué${created > 1 ? "s" : ""}` +
      (failed > 0 ? `, ${failed} en échec : ${errors.join(" ; ")}` : "");

    revalidatePath("/proprietaire");
    revalidatePath("/patrimoine/immeubles");
    societyIds.forEach(revalidateSocietyAnalytics);

    if (created === 0 && failed > 0) {
      return { success: false, error: message, data: { created, failed, errors, message } };
    }
    return { success: true, data: { created, failed, errors, message } };
  } catch (error) {
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[rerunAllValuations]", error);
    return { success: false, error: "Erreur lors de la réévaluation" };
  }
}
