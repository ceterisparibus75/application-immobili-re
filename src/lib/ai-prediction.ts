import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { jsonrepair } from "jsonrepair";
import { prisma } from "@/lib/prisma";
import { logAiCall } from "@/lib/ai-logger";
import { withRetry } from "@/lib/retryable";
import { monthlyEquivalent } from "@/lib/lease-periodicity";
import { fromCents, sumCents, toCents } from "@/lib/money-cents";
import {
  CREDIT_NOTE_NOT_EMITTED_STATUSES,
  INVOICE_NOT_EMITTED_STATUSES,
  invoiceCreditedAmount,
  invoiceExpectedAmount,
  type OutstandingCreditNote,
} from "@/lib/invoice-outstanding";
import {
  NON_RECEIVABLE_INVOICE_TYPES,
  SECURITY_DEPOSIT_INVOICE_TYPE,
  UNPAID_EPSILON,
  UNPAID_INVOICE_STATUSES,
  invoiceRemainingDue,
  type UnpaidCandidate,
} from "@/lib/invoice-unpaid";

/* ─── Types ─────────────────────────────────────────────────────── */

/**
 * Profil de paiement d'un LOCATAIRE (audit A260 du 16/12/2026) : tous ses baux en
 * cours de la société sont regroupés — un locataire à deux baux n'est compté
 * qu'une fois et n'a qu'une carte à l'écran.
 */
export interface TenantPaymentProfile {
  tenantId: string;
  tenantName: string;
  /**
   * Ancien titulaire (A277) : locataire qui a cédé le bail mais reste redevable de
   * factures émises à son nom. Absent pour un titulaire courant.
   */
  formerTenant?: boolean;
  /** Baux en cours regroupés dans ce profil. */
  leaseIds: string[];
  /** Lots des baux, séparés par une virgule. */
  lotLabel: string;
  /** Somme des loyers mensuels équivalents des baux. */
  monthlyRent: number;
  /**
   * Factures échues ou déjà réglées (12 derniers mois, plus les impayés plus
   * anciens encore ouverts). Une facture non échue et non soldée n'y figure pas.
   */
  paymentHistory: Array<{
    month: string;
    dueDate: string;
    /** Date du règlement complet (cumul règlements + avoirs ≥ montant). */
    paidDate: string | null;
    amount: number;
    /** Jours de l'échéance au règlement complet, ou à aujourd'hui si non soldée. */
    daysLate: number;
    status: "on_time" | "late" | "unpaid";
  }>;
  /** Reste dû des factures ÉCHUES (règle commune, avoirs déduits). */
  currentDebt: number;
  /** Lease start date (le plus ancien des baux) */
  leaseStartDate: string;
  /** Number of late payments in last 12 months */
  latePaymentCount: number;
  /** Average days late when payment is late */
  avgDaysLate: number;
}

/** Origine d'une prédiction : modèle d'IA, ou calcul déterministe par règles (secours). */
export type PredictionSource = "ia" | "regles";

export interface PredictionResult {
  tenantId: string;
  tenantName: string;
  lotLabel: string;
  /** Reste dû échu du locataire (le même que celui de l'exposition totale). */
  currentDebt: number;
  /** Origine de l'évaluation (A259). */
  source: PredictionSource;
  /** Risk score 0-100 (100 = highest risk) */
  riskScore: number;
  /** Risk level */
  riskLevel: "low" | "medium" | "high" | "critical";
  /** Probability of default next month (0-1) */
  defaultProbability: number;
  /** Predicted days late if payment is late */
  predictedDaysLate: number;
  /** Key risk factors */
  riskFactors: string[];
  /** Recommended actions */
  recommendations: string[];
}

export interface PredictionSummary {
  predictions: PredictionResult[];
  generatedAt: string;
  /**
   * Locataires distincts évalués (IA + règles) : titulaires des baux en cours, plus
   * les anciens titulaires encore redevables de factures émises à leur nom (A277).
   */
  totalTenants: number;
  /** Locataires évalués par le modèle d'IA. */
  aiAnalyzedCount: number;
  /** Locataires évalués par le calcul de règles. */
  ruleBasedCount: number;
  /** Plafond de profils envoyés à l'IA par analyse. */
  aiProfileLimit: number;
  highRiskCount: number;
  /** Reste dû échu de tous les locataires évalués. */
  totalExposure: number;
}

/* ─── Data collection ───────────────────────────────────────────── */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Au-delà de 5 jours après l'échéance, un règlement complet compte comme un retard. */
export const LATE_TOLERANCE_DAYS = 5;

function daysBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS));
}

export type PredictionInvoice = Omit<UnpaidCandidate, "payments" | "creditNotes" | "dueDate"> & {
  issueDate: Date;
  dueDate: Date;
  payments: Array<{ amount: number; paidAt: Date }>;
  creditNotes?: Array<OutstandingCreditNote & { issueDate: Date }> | null;
};

/**
 * Date du règlement complet : premier jour où le cumul des règlements et des avoirs
 * émis (règle commune `invoiceCreditedAmount`) couvre le montant attendu
 * (`invoiceExpectedAmount`, net du mandataire en gestion de tiers). Calcul en centimes.
 */
export function invoiceSettlementDate(invoice: PredictionInvoice): Date | null {
  const events = [
    ...invoice.payments.map((p) => ({ at: p.paidAt, cents: toCents(p.amount ?? 0) })),
    ...(invoice.creditNotes ?? []).map((cn) => ({ at: cn.issueDate, cents: toCents(invoiceCreditedAmount({ creditNotes: [cn] })) })),
  ]
    .filter((e) => e.cents !== 0)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const target = toCents(invoiceExpectedAmount(invoice)) - toCents(UNPAID_EPSILON);
  let covered = 0;
  for (const event of events) {
    covered += event.cents;
    if (covered >= target) return event.at;
  }
  return null;
}

/**
 * Ligne d'historique d'une facture (audits A257-A258), ou `null` si elle n'est ni
 * échue ni soldée (elle ne dit encore rien du comportement du locataire) :
 * - non soldée (reste dû commun > 0,01 €) et échue : « unpaid », retard de
 *   l'échéance à aujourd'hui, reste dû compté dans la dette ;
 * - soldée : retard de l'échéance au règlement complet, « late » au-delà de 5 jours ;
 * - passée en perte (IRRECOUVRABLE) : incident « unpaid », hors dette (sortie des impayés).
 */
export function invoicePaymentRecord(invoice: PredictionInvoice, now: Date) {
  const dueDate = invoice.dueDate;
  const overdue = dueDate.getTime() < now.getTime();
  const remaining = invoiceRemainingDue(invoice);
  const base = {
    month: invoice.issueDate.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }),
    dueDate: dueDate.toISOString().split("T")[0],
    amount: invoice.totalTTC,
  };

  if (invoice.status === "IRRECOUVRABLE") {
    if (!overdue) return null;
    return { ...base, paidDate: null, daysLate: daysBetween(dueDate, now), status: "unpaid" as const, overdueDebt: 0 };
  }
  if (remaining > UNPAID_EPSILON) {
    if (!overdue) return null;
    return { ...base, paidDate: null, daysLate: daysBetween(dueDate, now), status: "unpaid" as const, overdueDebt: remaining };
  }
  // Soldée. Sans règlement ni avoir couvrant le montant (facture marquée payée sans
  // trace), aucun retard n'est imputé.
  const settledAt = invoiceSettlementDate(invoice);
  const daysLate = settledAt ? daysBetween(dueDate, settledAt) : 0;
  return {
    ...base,
    paidDate: settledAt?.toISOString().split("T")[0] ?? null,
    daysLate,
    status: daysLate > LATE_TOLERANCE_DAYS ? ("late" as const) : ("on_time" as const),
    overdueDebt: 0,
  };
}

export async function collectTenantPaymentData(
  societyId: string,
  now: Date = new Date(),
): Promise<TenantPaymentProfile[]> {
  const twelveMonthsAgo = new Date(now);
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

  const leases = await prisma.lease.findMany({
    where: {
      societyId,
      status: "EN_COURS",
      deletedAt: null,
      tenant: { deletedAt: null },
    },
    include: {
      tenant: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          companyName: true,
          entityType: true,
        },
      },
      lot: {
        select: {
          id: true,
          number: true,
          description: true,
        },
      },
      invoices: {
        where: {
          // Créances seulement : une quittance (reçu, sans paiement propre depuis le
          // 15/12/2026) passerait pour impayée, un avoir n'est pas dû par le locataire ;
          // le dépôt de garantie est suivi à part, jamais comme un impayé.
          invoiceType: { notIn: [...NON_RECEIVABLE_INVOICE_TYPES, SECURITY_DEPOSIT_INVOICE_TYPE] },
          status: { notIn: [...INVOICE_NOT_EMITTED_STATUSES] },
          // 12 derniers mois, plus les impayés plus anciens encore ouverts (dette réelle).
          OR: [{ issueDate: { gte: twelveMonthsAgo } }, { status: { in: [...UNPAID_INVOICE_STATUSES] } }],
        },
        select: {
          id: true,
          // Titulaire de la facture (A277) : après un transfert de bail, les factures
          // antérieures restent celles du cédant, pas du titulaire courant.
          tenantId: true,
          tenant: {
            select: { id: true, firstName: true, lastName: true, companyName: true, entityType: true },
          },
          issueDate: true,
          dueDate: true,
          totalTTC: true,
          status: true,
          invoiceType: true,
          isThirdPartyManaged: true,
          expectedNetAmount: true,
          payments: { select: { amount: true, paidAt: true } },
          creditNotes: {
            where: { invoiceType: "AVOIR", status: { notIn: [...CREDIT_NOTE_NOT_EMITTED_STATUSES] } },
            select: { totalTTC: true, status: true, invoiceType: true, issueDate: true },
          },
        },
        orderBy: { dueDate: "asc" },
      },
    },
    orderBy: { startDate: "asc" },
  });

  type Accumulator = {
    tenantId: string;
    tenantName: string;
    leaseIds: string[];
    lots: string[];
    rentCents: number;
    debtCents: number;
    leaseStart: Date;
    history: Array<TenantPaymentProfile["paymentHistory"][number]>;
    formerTenant: boolean;
  };
  type TenantIdentity = {
    id: string;
    firstName: string | null;
    lastName: string | null;
    companyName: string | null;
    entityType: string;
  };
  const nameOf = (tenant: TenantIdentity) => tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "Société")
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();
  const byTenant = new Map<string, Accumulator>();

  // 1er passage : un profil par titulaire COURANT d'un bail en cours (A260).
  for (const lease of leases) {
    let acc = byTenant.get(lease.tenant.id);
    if (!acc) {
      acc = {
        tenantId: lease.tenant.id,
        tenantName: nameOf(lease.tenant),
        leaseIds: [],
        lots: [],
        rentCents: 0,
        debtCents: 0,
        leaseStart: lease.startDate,
        history: [],
        formerTenant: false,
      };
      byTenant.set(lease.tenant.id, acc);
    }
    acc.leaseIds.push(lease.id);
    acc.lots.push(lease.lot.description || lease.lot.number);
    acc.rentCents += toCents(monthlyEquivalent(lease.currentRentHT ?? lease.baseRentHT, lease.paymentFrequency));
    if (lease.startDate.getTime() < acc.leaseStart.getTime()) acc.leaseStart = lease.startDate;
  }

  // 2e passage (A277) : chaque facture est imputée à SON titulaire (Invoice.tenantId),
  // pas au titulaire courant du bail. Après un transfert, le successeur n'hérite ni du
  // solde ni du retard du cédant ; la dette du cédant reste suivie dans un profil
  // « ancien titulaire » (loyer de référence : celui du bail qu'il occupait).
  for (const lease of leases) {
    for (const invoice of lease.invoices) {
      const record = invoicePaymentRecord(invoice, now);
      if (!record) continue;
      const holderId = invoice.tenantId ?? lease.tenant.id;
      let acc = byTenant.get(holderId);
      if (!acc) {
        const holder: TenantIdentity = invoice.tenant ?? { ...lease.tenant, id: holderId };
        acc = {
          tenantId: holderId,
          tenantName: `${nameOf(holder)} (ancien titulaire)`,
          leaseIds: [],
          lots: [],
          rentCents: 0,
          debtCents: 0,
          leaseStart: lease.startDate,
          history: [],
          formerTenant: true,
        };
        byTenant.set(holderId, acc);
      }
      if (acc.formerTenant && !acc.leaseIds.includes(lease.id)) {
        acc.leaseIds.push(lease.id);
        acc.lots.push(lease.lot.description || lease.lot.number);
        acc.rentCents += toCents(monthlyEquivalent(lease.currentRentHT ?? lease.baseRentHT, lease.paymentFrequency));
        if (lease.startDate.getTime() < acc.leaseStart.getTime()) acc.leaseStart = lease.startDate;
      }
      const { overdueDebt, ...line } = record;
      acc.debtCents += toCents(overdueDebt);
      acc.history.push(line);
    }
  }

  // Un ancien titulaire sans incident ni dette n'apporte rien à l'analyse.
  for (const [id, acc] of byTenant) {
    if (acc.formerTenant && acc.debtCents === 0 && !acc.history.some((h) => h.status !== "on_time")) {
      byTenant.delete(id);
    }
  }

  return [...byTenant.values()].map((acc) => {
    const paymentHistory = acc.history.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const latePayments = paymentHistory.filter((p) => p.status === "late" || p.status === "unpaid");
    return {
      tenantId: acc.tenantId,
      tenantName: acc.tenantName,
      ...(acc.formerTenant ? { formerTenant: true } : {}),
      leaseIds: acc.leaseIds,
      lotLabel: acc.lots.join(", "),
      monthlyRent: fromCents(acc.rentCents),
      paymentHistory,
      currentDebt: fromCents(acc.debtCents),
      leaseStartDate: acc.leaseStart.toISOString().split("T")[0],
      latePaymentCount: latePayments.length,
      avgDaysLate: latePayments.length > 0
        ? Math.round(latePayments.reduce((s, p) => s + p.daysLate, 0) / latePayments.length)
        : 0,
    };
  });
}

/**
 * Ordre de priorité pour l'IA (A259) : reste dû échu décroissant, puis plus long
 * retard ouvert, retard moyen et nombre d'incidents. Tri stable.
 */
export function rankProfilesByRisk(profiles: TenantPaymentProfile[]): TenantPaymentProfile[] {
  const openDelay = (p: TenantPaymentProfile) =>
    p.paymentHistory.reduce((max, h) => (h.status === "unpaid" ? Math.max(max, h.daysLate) : max), 0);
  return [...profiles].sort((a, b) =>
    toCents(b.currentDebt) - toCents(a.currentDebt)
    || openDelay(b) - openDelay(a)
    || b.avgDaysLate - a.avgDaysLate
    || b.latePaymentCount - a.latePaymentCount
  );
}

/* ─── Rule-based scoring (works without AI) ─────────────────────── */

export function calculateRiskScore(profile: TenantPaymentProfile): PredictionResult {
  let score = 0;
  const riskFactors: string[] = [];
  const recommendations: string[] = [];

  // Factor 1: Current debt (0-30 points)
  if (profile.currentDebt > 0) {
    const debtRatio = profile.currentDebt / Math.max(profile.monthlyRent, 1);
    if (debtRatio >= 3) {
      score += 30;
      riskFactors.push(`Dette actuelle élevée : ${profile.currentDebt.toFixed(2)} € (${debtRatio.toFixed(1)} mois de loyer)`);
      recommendations.push("Engager une procédure de mise en demeure");
    } else if (debtRatio >= 1) {
      score += 20;
      riskFactors.push(`Dette en cours : ${profile.currentDebt.toFixed(2)} € (${debtRatio.toFixed(1)} mois de loyer)`);
      recommendations.push("Envoyer une relance formelle");
    } else {
      score += 10;
      riskFactors.push(`Retard partiel : ${profile.currentDebt.toFixed(2)} €`);
      recommendations.push("Envoyer une relance amiable");
    }
  }

  // Factor 2: Late payment frequency (0-25 points)
  const totalInvoices = profile.paymentHistory.length || 1;
  const lateRatio = profile.latePaymentCount / totalInvoices;
  if (lateRatio > 0.5) {
    score += 25;
    riskFactors.push(`Retards fréquents : ${profile.latePaymentCount}/${totalInvoices} paiements en retard`);
  } else if (lateRatio > 0.25) {
    score += 15;
    riskFactors.push(`Retards occasionnels : ${profile.latePaymentCount}/${totalInvoices} paiements en retard`);
  } else if (lateRatio > 0) {
    score += 5;
    riskFactors.push(`Rares retards : ${profile.latePaymentCount} paiement(s) en retard`);
  }

  // Factor 3: Average days late (0-20 points)
  if (profile.avgDaysLate > 30) {
    score += 20;
    riskFactors.push(`Retard moyen élevé : ${profile.avgDaysLate} jours`);
  } else if (profile.avgDaysLate > 15) {
    score += 12;
    riskFactors.push(`Retard moyen modéré : ${profile.avgDaysLate} jours`);
  } else if (profile.avgDaysLate > 5) {
    score += 5;
    riskFactors.push(`Retard moyen faible : ${profile.avgDaysLate} jours`);
  }

  // Factor 4: Recent trend (0-15 points)
  const recentPayments = profile.paymentHistory.slice(-3);
  const recentLate = recentPayments.filter((p) => p.status === "late" || p.status === "unpaid").length;
  if (recentLate >= 3) {
    score += 15;
    riskFactors.push("Tendance récente : 3 retards consécutifs");
    recommendations.push("Contacter le locataire pour un plan d'apurement");
  } else if (recentLate >= 2) {
    score += 10;
    riskFactors.push("Tendance récente : retards répétés sur les 3 derniers mois");
  }

  // Factor 5: Unpaid invoices (0-10 points)
  const unpaidCount = profile.paymentHistory.filter((p) => p.status === "unpaid").length;
  if (unpaidCount > 0) {
    score += Math.min(10, unpaidCount * 5);
    riskFactors.push(`${unpaidCount} facture(s) totalement impayée(s)`);
    if (unpaidCount >= 2) {
      recommendations.push("Signaler à la CAF / Action Logement si applicable");
    }
  }

  // Clamp score
  score = Math.min(100, Math.max(0, score));

  // Determine risk level
  let riskLevel: PredictionResult["riskLevel"] = "low";
  if (score >= 70) riskLevel = "critical";
  else if (score >= 45) riskLevel = "high";
  else if (score >= 20) riskLevel = "medium";

  // Default probability based on score
  const defaultProbability = Math.min(0.95, score / 100);

  // Add general recommendations
  if (riskLevel === "low" && recommendations.length === 0) {
    recommendations.push("Aucune action nécessaire — locataire en règle");
  }

  return {
    tenantId: profile.tenantId,
    tenantName: profile.tenantName,
    lotLabel: profile.lotLabel,
    currentDebt: profile.currentDebt,
    source: "regles",
    riskScore: score,
    riskLevel,
    defaultProbability: Math.round(defaultProbability * 100) / 100,
    predictedDaysLate: profile.avgDaysLate > 0 ? profile.avgDaysLate : 0,
    riskFactors,
    recommendations,
  };
}

/* ─── AI-enhanced prediction (optional) ─────────────────────────── */

/** Profils envoyés au modèle par analyse : les plus exposés (A259). */
export const AI_PREDICTION_MAX_PROFILES = 20;

/**
 * Évalue TOUS les profils (audit A259 du 16/12/2026) : les 20 plus exposés
 * (`rankProfilesByRisk`) partent à l'IA, les autres — et tout profil sans réponse
 * exploitable — sont évalués par `calculateRiskScore`. Chaque prédiction porte son
 * origine (`source`). Le modèle n'est appelé que s'il y a au moins un profil et une
 * clé : l'appelant ne décompte le quota IA que dans ce cas. Résultats dans l'ordre
 * des profils reçus.
 */
export async function predictWithAI(
  profiles: TenantPaymentProfile[]
): Promise<PredictionResult[]> {
  if (!env.ANTHROPIC_API_KEY || profiles.length === 0) {
    return profiles.map(calculateRiskScore);
  }

  const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0 /* essais : withRetry */ });

  const batch = rankProfilesByRisk(profiles).slice(0, AI_PREDICTION_MAX_PROFILES);
  const profilesSummary = batch.map((p, i) => {
    const history = p.paymentHistory.map((h) =>
      `  ${h.month}: ${h.status === "on_time" ? "OK" : h.status === "late" ? `retard ${h.daysLate}j` : `impayé depuis ${h.daysLate}j`}`
    ).join("\n");

    // Pseudonymisé (revue de sécurité du 20/12/2026) : ni nom du locataire ni lot ne
    // partent au modèle ; les réponses sont rattachées aux profils par leur rang.
    return `[${i + 1}] Locataire ${i + 1}
  Loyer: ${p.monthlyRent} €/mois | Reste dû échu: ${p.currentDebt} € | Bail depuis: ${p.leaseStartDate}
  Retards: ${p.latePaymentCount}/${p.paymentHistory.length} | Retard moyen: ${p.avgDaysLate}j
  Historique:
${history}`;
  }).join("\n\n");

  const prompt = `Analyse les profils de paiement suivants et prédit le risque d'impayé pour le mois prochain.

${profilesSummary}

Réponds avec un JSON valide : un tableau d'objets, un par locataire dans le même ordre.
Chaque objet :
{
  "riskScore": 0-100,
  "riskLevel": "low|medium|high|critical",
  "defaultProbability": 0.0-1.0,
  "predictedDaysLate": nombre,
  "riskFactors": ["facteur 1", "facteur 2"],
  "recommendations": ["recommandation 1"]
}

Règles :
- Base ton analyse sur les tendances de paiement, pas seulement l'historique récent.
- Considère les patterns saisonniers si visibles.
- Les recommandations doivent être concrètes et adaptées au droit français.
- Réponds UNIQUEMENT avec le tableau JSON.`;

  const start = Date.now();
  try {
    const response = await withRetry(() =>
      anthropic.messages.create({
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        system: "Tu es un analyste financier spécialisé en gestion locative française. Tu analyses les historiques de paiement pour prédire les risques d'impayés. Réponds uniquement en JSON valide.",
        messages: [{ role: "user", content: prompt }],
      })
    );
    logAiCall({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      operation: "predictWithAI",
      durationMs: Date.now() - start,
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
      success: true,
    });

    const raw = response.content.find((b) => b.type === "text")?.text ?? "[]";
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(jsonrepair(jsonMatch?.[0] ?? "[]")) as Array<Partial<PredictionResult>>;

    const aiByProfile = new Map<TenantPaymentProfile, Partial<PredictionResult>>();
    batch.forEach((profile, i) => {
      const aiResult = parsed[i];
      if (aiResult && typeof aiResult === "object") aiByProfile.set(profile, aiResult);
    });

    return profiles.map((profile) => {
      const aiResult = aiByProfile.get(profile);
      const fallback = calculateRiskScore(profile);

      if (!aiResult) return fallback;

      return {
        tenantId: profile.tenantId,
        tenantName: profile.tenantName,
        lotLabel: profile.lotLabel,
        currentDebt: profile.currentDebt,
        source: "ia" as const,
        riskScore: typeof aiResult.riskScore === "number" ? aiResult.riskScore : fallback.riskScore,
        riskLevel: (["low", "medium", "high", "critical"].includes(aiResult.riskLevel ?? "")
          ? aiResult.riskLevel
          : fallback.riskLevel) as PredictionResult["riskLevel"],
        defaultProbability: typeof aiResult.defaultProbability === "number"
          ? aiResult.defaultProbability
          : fallback.defaultProbability,
        predictedDaysLate: typeof aiResult.predictedDaysLate === "number"
          ? aiResult.predictedDaysLate
          : fallback.predictedDaysLate,
        riskFactors: Array.isArray(aiResult.riskFactors) ? aiResult.riskFactors : fallback.riskFactors,
        recommendations: Array.isArray(aiResult.recommendations) ? aiResult.recommendations : fallback.recommendations,
      };
    });
  } catch (error) {
    logAiCall({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      operation: "predictWithAI",
      durationMs: Date.now() - start,
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
    console.error("[AI Prediction] Falling back to rule-based scoring:", error);
    return profiles.map(calculateRiskScore);
  }
}

/**
 * Résumé affiché (A259) : indicateurs calculés sur les MÊMES profils que les
 * prédictions (tous les locataires à bail en cours), montants sommés en centimes.
 */
export function buildPredictionSummary(
  predictions: PredictionResult[],
  generatedAt: Date = new Date(),
): PredictionSummary {
  const sorted = [...predictions].sort((a, b) => b.riskScore - a.riskScore);
  const aiAnalyzedCount = sorted.filter((p) => p.source === "ia").length;
  return {
    predictions: sorted,
    generatedAt: generatedAt.toISOString(),
    totalTenants: sorted.length,
    aiAnalyzedCount,
    ruleBasedCount: sorted.length - aiAnalyzedCount,
    aiProfileLimit: AI_PREDICTION_MAX_PROFILES,
    highRiskCount: sorted.filter((p) => p.riskLevel === "high" || p.riskLevel === "critical").length,
    totalExposure: fromCents(sumCents(sorted.map((p) => p.currentDebt))),
  };
}
