import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { logAiCall } from "@/lib/ai-logger";
import { withRetry } from "@/lib/retryable";

/* ─── Types ─────────────────────────────────────────────────────── */

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatContext {
  societyName: string;
  userName: string;
  /** Optional tenant/building/lease context for scoped questions */
  scope?: {
    buildings?: Array<{ name: string; address: string; lotsCount: number }>;
    tenants?: Array<{ name: string; unpaidAmount: number }>;
    leases?: Array<{ tenant: string; lot: string; rent: number; status: string }>;
    recentActivity?: string[];
    /** Totaux de la société active (contexte construit par `buildChatContext`). */
    totals?: {
      asOf: string;
      buildings: number;
      lots: number;
      tenants: number;
      activeLeases: number;
      /** Reste dû des factures échues (règle commune). */
      overdueAmount: number;
      overdueInvoices: number;
      tenantsWithOverdue: number;
      /** Vrai si le nombre de factures lues a atteint la borne (total minoré). */
      overdueTruncated?: boolean;
    };
  };
}

/* ─── System prompt ─────────────────────────────────────────────── */

function buildSystemPrompt(ctx: ChatContext): string {
  const parts: string[] = [
    `Tu es l'assistant IA de MyGestia, un logiciel de gestion immobilière SaaS français.`,
    `Tu assistes ${ctx.userName} de la société "${ctx.societyName}".`,
    `Réponds toujours en français, de façon concise et professionnelle.`,
    ``,
    `Tu peux aider sur :`,
    `- Questions sur la gestion locative (baux, loyers, charges, régularisation)`,
    `- Réglementation immobilière française (loi du 6 juillet 1989, loi ALUR, etc.)`,
    `- Conseils sur les procédures (mise en demeure, congé, renouvellement)`,
    `- Explication des indices (IRL, ILC, ILAT, ICC)`,
    `- Fiscalité immobilière (revenus fonciers, LMNP, SCI)`,
    `- Diagnostics obligatoires (DPE, amiante, plomb, etc.)`,
    `- Copropriété (charges, assemblées générales, tantièmes)`,
    ``,
    `Règles :`,
    `- Ne donne jamais de conseils juridiques définitifs — recommande de consulter un professionnel pour les cas complexes.`,
    `- Si tu ne sais pas, dis-le clairement.`,
    `- Utilise des montants en euros et des dates au format français.`,
    `- Cite les articles de loi quand c'est pertinent.`,
  ];

  if (ctx.scope) {
    parts.push("", "--- Contexte de la société ---");
    const totals = ctx.scope.totals;
    if (totals) {
      const amount = totals.overdueAmount.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
      parts.push(
        `Situation au ${totals.asOf} : ${totals.buildings} immeuble(s), ${totals.lots} lot(s), ${totals.tenants} locataire(s) actif(s), ${totals.activeLeases} bail(baux) en cours.`,
        `Impayés échus (reste dû après règlements et avoirs) : ${amount} sur ${totals.overdueInvoices} facture(s), ${totals.tenantsWithOverdue} locataire(s) concerné(s)${totals.overdueTruncated ? " (au moins ; liste tronquée)" : ""}.`,
      );
      if (ctx.scope.buildings?.length && ctx.scope.buildings.length < totals.buildings) {
        parts.push(`Seuls ${ctx.scope.buildings.length} immeubles sont détaillés ci-dessous.`);
      }
    }
    if (ctx.scope.buildings?.length) {
      parts.push(`Immeubles : ${ctx.scope.buildings.map((b) => `${b.name} (${b.address}, ${b.lotsCount} lots)`).join("; ")}`);
    }
    if (ctx.scope.tenants?.length) {
      parts.push(`Locataires avec impayés échus (les plus exposés) : ${ctx.scope.tenants.map((t) => `${t.name}: ${t.unpaidAmount} €`).join("; ")}`);
    }
    if (ctx.scope.leases?.length) {
      parts.push(`Baux actifs : ${ctx.scope.leases.map((l) => `${l.tenant} — ${l.lot} — ${l.rent} €/mois (${l.status})`).join("; ")}`);
    }
    if (ctx.scope.recentActivity?.length) {
      parts.push(`Activité récente : ${ctx.scope.recentActivity.join("; ")}`);
    }
  }

  return parts.join("\n");
}

/* ─── Chat function ─────────────────────────────────────────────── */

export async function chatWithAssistant(
  messages: ChatMessage[],
  context: ChatContext
): Promise<string> {
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY non configurée. L'assistant IA n'est pas disponible.");
  }

  const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0 /* essais : withRetry */ });

  const start = Date.now();
  const response = await withRetry(() =>
    anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 2048,
      system: buildSystemPrompt(context),
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    })
  );
  logAiCall({
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    operation: "chatWithAssistant",
    durationMs: Date.now() - start,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
    success: true,
  });

  return response.content.find((b) => b.type === "text")?.text
    ?? "Désolé, je n'ai pas pu traiter votre demande.";
}
