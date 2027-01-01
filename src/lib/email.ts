import { isDocumentMail } from "./invoice-mail-scope";
import { DEMO_EMAIL_BLOCKED_MESSAGE, isDemoEmailAddress, isDemoSociety } from "@/lib/demo-society";
import { Resend } from "resend";
import { escapeHtml as esc } from "@/lib/html-escape";
import { withRetry } from "@/lib/retryable";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import type { EmailDeliveryProofContext } from "@/lib/email-delivery-proof";
import {
  createEmailDeliveryProof,
  fillReservedEmailDeliveryProof,
  markEmailDeliveryProofFailed,
  markEmailDeliveryProofUncertain,
  markEmailDeliveryProofSent,
} from "@/lib/email-delivery-proof";
import { EMAIL_PROOF_PENDING_TAG, EMAIL_PROOF_TAG } from "@/lib/email-delivery-transitions";
import { DELIVERY_FAILURE_STATUSES } from "@/lib/email-delivery-proof-filters";
import type { IndexationRegime, Prisma } from "@/generated/prisma/client";
import {
  DATED_DEMAND_TITLE,
  TRIENNIAL_INFORMATION_EFFECT,
  TRIENNIAL_INFORMATION_EFFECT_ROW,
  TRIENNIAL_INFORMATION_TITLE,
  indexLabel,
  isL145_39Exceeded,
  revisionEffectSentence,
  revisionLegalBasis,
} from "@/lib/revision-letter";
import { INSURANCE_EXPIRY_MISSING_MESSAGE } from "@/lib/tenant-insurance";

function getResend() { return new Resend(env.RESEND_API_KEY ?? ""); }
const _rawName = env.NEXT_PUBLIC_APP_NAME ?? "MyGestia";
const APP_NAME = _rawName.toLowerCase() === "mygestia" ? "MyGestia" : _rawName;
const FALLBACK_FROM_ADDRESS = env.EMAIL_FROM ?? "noreply@mygestia.immo";
const FROM = `"${APP_NAME}" <${FALLBACK_FROM_ADDRESS}>`;
const SITE_URL = env.AUTH_URL ?? "https://app.mygestia.immo";

/**
 * Résout l'adresse "From" à utiliser pour un envoi.
 *
 * Trois niveaux, du plus spécifique au plus général :
 *   1. Society.senderStatus === "verified" → sender société (prioritaire)
 *   2. Sinon : User.unifiedSenderStatus === "verified" d'un ADMIN_SOCIETE
 *      de la société → sender unifié (priorité au owner de la société)
 *   3. Sinon : fallback global EMAIL_FROM (noreply@mygestia.immo)
 *
 * Rationale : un admin qui gère plusieurs sociétés configure UNE adresse
 * unifiée qui couvre l'ensemble de son parc, sauf si une société a
 * volontairement configuré son propre sender (cas d'un client final qui
 * veut son identité visuelle).
 */
async function resolveFrom(senderSocietyId?: string | null): Promise<{ from: string; fromAddress: string }> {
  if (!senderSocietyId) return { from: FROM, fromAddress: FALLBACK_FROM_ADDRESS };
  try {
    const society = await prisma.society.findUnique({
      where: { id: senderSocietyId },
      select: {
        name: true,
        ownerId: true,
        senderEmail: true,
        senderName: true,
        senderStatus: true,
        // Sender unifié : cherche parmi les SUPER_ADMIN et ADMIN_SOCIETE
        // de la société (les 2 rôles ont autorité pour administrer).
        userSocieties: {
          where: { role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
          select: {
            userId: true,
            user: {
              select: {
                unifiedSenderEmail: true,
                unifiedSenderName: true,
                unifiedSenderStatus: true,
              },
            },
          },
        },
        // Owner de la société : aussi éligible pour le sender unifié même
        // s'il n'est pas dans userSocieties (créateur historique).
        owner: {
          select: {
            id: true,
            unifiedSenderEmail: true,
            unifiedSenderName: true,
            unifiedSenderStatus: true,
          },
        },
      },
    });
    if (!society) return { from: FROM, fromAddress: FALLBACK_FROM_ADDRESS };

    // 1. Sender société vérifié → priorité absolue
    if (society.senderEmail && society.senderStatus === "verified") {
      const label = society.senderName ?? society.name ?? APP_NAME;
      return { from: `"${label}" <${society.senderEmail}>`, fromAddress: society.senderEmail };
    }

    // 2. Sender unifié — priorité : owner direct > ADMIN de la société
    // Owner (Society.owner) checked en premier
    if (
      society.owner?.unifiedSenderStatus === "verified" &&
      society.owner?.unifiedSenderEmail
    ) {
      const label = society.owner.unifiedSenderName ?? society.name ?? APP_NAME;
      return {
        from: `"${label}" <${society.owner.unifiedSenderEmail}>`,
        fromAddress: society.owner.unifiedSenderEmail,
      };
    }
    // Sinon, premier admin avec un unified sender vérifié
    const eligibleAdmin = society.userSocieties.find(
      (us) => us.user?.unifiedSenderStatus === "verified" && us.user?.unifiedSenderEmail
    );
    const adminEmail = eligibleAdmin?.user?.unifiedSenderEmail;
    if (adminEmail) {
      const label = eligibleAdmin?.user?.unifiedSenderName ?? society.name ?? APP_NAME;
      return { from: `"${label}" <${adminEmail}>`, fromAddress: adminEmail };
    }
  } catch (err) {
    // Fail-safe : jamais bloquer un envoi pour une lookup expediteur.
    console.warn("[resolveFrom]", err);
  }
  return { from: FROM, fromAddress: FALLBACK_FROM_ADDRESS };
}

// ============================================================
// DESIGN SYSTEM — LOGO 2.4
// ============================================================

const BRAND = {
  deep: "#0C2340",
  blue: "#1B4F8A",
  cyan: "#22B8CF",
  light: "#E0F7FA",
  text: "#334155",
  muted: "#94A3B8",
  bg: "#F9FAFB",
  white: "#FFFFFF",
  border: "#F1F5F9",
  gradient: "linear-gradient(135deg, #1B4F8A 0%, #22B8CF 100%)",
};

// ============================================================
// BASE TEMPLATE — Table-based, inline CSS, responsive
// ============================================================

function baseTemplate(title: string, content: string, options?: { societyName?: string; borderLeftColor?: string }): string {
  const footerName = options?.societyName ?? APP_NAME;
  const borderLeft = options?.borderLeftColor ? `border-left:4px solid ${options.borderLeftColor};` : "";

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${esc(title)}</title>
  <!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
  <style>
    @media only screen and (max-width: 620px) {
      .outer-table { width: 100% !important; }
      .inner-pad { padding: 28px 20px !important; }
      .header-pad { padding: 24px 20px !important; }
      .footer-pad { padding: 16px 20px !important; }
      .info-table { width: 100% !important; }
      .code-text { font-size: 28px !important; letter-spacing: 6px !important; }
      .cta-btn { padding: 14px 28px !important; font-size: 14px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${BRAND.bg};font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background-color:${BRAND.bg};padding:40px 16px;">
    <tr><td align="center">
      <table class="outer-table" width="600" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px;width:100%;background-color:${BRAND.white};border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(12,35,64,0.04),0 8px 24px rgba(12,35,64,0.06);${borderLeft}">

        <!-- HEADER : Logo texte stylisé (fiable dans tous les clients email) -->
        <tr>
          <td class="header-pad" align="center" style="padding:32px 40px 24px;">
            <table cellpadding="0" cellspacing="0" role="presentation">
              <tr>
                <td style="font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:28px;font-weight:700;letter-spacing:-0.5px;">
                  <span style="color:${BRAND.muted};">My</span><span style="color:${BRAND.deep};">Gestia</span><span style="color:${BRAND.muted};">.</span><span style="color:${BRAND.muted};">immo</span>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- BODY -->
        <tr>
          <td class="inner-pad" style="padding:0 40px 40px;">
            ${content}
          </td>
        </tr>

        <!-- FOOTER -->
        <tr>
          <td class="footer-pad" style="padding:20px 40px;background-color:${BRAND.bg};border-top:1px solid ${BRAND.border};">
            <p style="margin:0 0 4px;color:${BRAND.muted};font-size:11px;text-align:center;line-height:1.6;">
              ${esc(footerName)} — Gestion locative intelligente
            </p>
            <p style="margin:0;color:${BRAND.muted};font-size:11px;text-align:center;line-height:1.6;">
              <a href="${SITE_URL}" style="color:${BRAND.blue};text-decoration:none;">MyGestia.immo</a>
            </p>
          </td>
        </tr>

      </table>

      <!-- UNSUBSCRIBE / LEGAL -->
      <table width="600" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px;width:100%;">
        <tr>
          <td style="padding:16px 0;text-align:center;">
            <p style="margin:0;color:#CBD5E1;font-size:10px;line-height:1.5;">
              Cet email a été envoyé automatiquement par ${APP_NAME}. Pour toute question, répondez à cet email.
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ============================================================
// COMPOSANTS RÉUTILISABLES
// ============================================================

/** Bouton CTA principal — dégradé bleu du logo */
function ctaButton(label: string, href: string): string {
  return `
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr><td align="center" style="padding:24px 0 8px;">
        <a href="${esc(href)}" class="cta-btn" style="display:inline-block;padding:14px 36px;background-color:${BRAND.blue};color:${BRAND.white};text-decoration:none;border-radius:6px;font-weight:700;font-size:14px;letter-spacing:-0.2px;" target="_blank">
          ${esc(label)}
        </a>
      </td></tr>
    </table>`;
}

/** Tableau d'informations (clé-valeur) */
/**
 * Tableau d'informations (clé-valeur). Les valeurs sont échappées, sauf si la
 * ligne porte `html: true` (fragment HTML construit ici même, jamais saisi).
 */
function infoTable(rows: Array<{ label: string; value: string; bold?: boolean; html?: boolean }>): string {
  const rowsHtml = rows.map((r) => `
    <tr>
      <td style="padding:10px 16px;color:${BRAND.muted};font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid ${BRAND.border};white-space:nowrap;vertical-align:top;">${esc(r.label)}</td>
      <td style="padding:10px 16px;color:${r.bold ? BRAND.deep : BRAND.text};font-size:14px;font-weight:${r.bold ? "700" : "400"};border-bottom:1px solid ${BRAND.border};text-align:right;">${r.html ? r.value : esc(r.value)}</td>
    </tr>`).join("");

  return `
    <table class="info-table" width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-radius:8px;overflow:hidden;background:${BRAND.bg};margin:20px 0;">
      ${rowsHtml}
    </table>`;
}

/** Encadré de code (OTP, mot de passe...) */
function codeBlock(code: string): string {
  return `
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr><td align="center" style="padding:28px 0;">
        <div style="display:inline-block;padding:20px 40px;background:${BRAND.bg};border:2px solid ${BRAND.border};border-radius:12px;">
          <span class="code-text" style="font-size:36px;font-weight:800;letter-spacing:10px;color:${BRAND.deep};font-family:'JetBrains Mono','Courier New',monospace;">${esc(code)}</span>
        </div>
      </td></tr>
    </table>`;
}

/** Encadré d'information */
function infoBox(text: string, variant: "info" | "warning" | "success" = "info"): string {
  const colors = {
    info: { bg: BRAND.light, border: "#B2EBF2", text: BRAND.deep },
    warning: { bg: "#FFFBEB", border: "#FDE68A", text: "#92400E" },
    success: { bg: "#F0FDF4", border: "#BBF7D0", text: "#166534" },
  };
  const c = colors[variant];
  return `
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:${c.bg};border:1px solid ${c.border};border-radius:8px;margin:16px 0;">
      <tr><td style="padding:12px 16px;">
        <p style="margin:0;color:${c.text};font-size:13px;line-height:1.5;">${text}</p>
      </td></tr>
    </table>`;
}

/** Titre h2 */
function heading(text: string): string {
  return `<h2 style="margin:0 0 8px;color:${BRAND.deep};font-size:20px;font-weight:700;line-height:1.3;">${esc(text)}</h2>`;
}

/** Paragraphe */
function para(text: string, opts?: { muted?: boolean; small?: boolean }): string {
  const color = opts?.muted ? BRAND.muted : BRAND.text;
  const size = opts?.small ? "12px" : "14.5px";
  return `<p style="margin:0 0 16px;color:${color};font-size:${size};line-height:1.7;">${text}</p>`;
}

/** Badge de statut discret */
function badge(text: string, variant: "default" | "amber" | "red" = "default"): string {
  const colors = {
    default: { bg: BRAND.bg, text: BRAND.deep },
    amber: { bg: "#FFFBEB", text: "#D97706" },
    red: { bg: "#FEF2F2", text: "#DC2626" },
  };
  const c = colors[variant];
  return `<span style="display:inline-block;padding:3px 10px;background:${c.bg};color:${c.text};border-radius:4px;font-size:12px;font-weight:600;">${esc(text)}</span>`;
}

/** Signature société */
function signature(name: string): string {
  return `
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-top:24px;border-top:1px solid ${BRAND.border};padding-top:16px;">
      <tr><td>
        <p style="margin:0;color:${BRAND.muted};font-size:12px;line-height:1.5;">${esc(name)}</p>
      </td></tr>
    </table>`;
}

// ============================================================
// HELPERS
// ============================================================

function fmt(amount: number): string {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(amount);
}

interface EmailResult {
  success: boolean;
  error?: string;
  emailId?: string;
  proofId?: string;
  proofError?: string;
  /**
   * Issue inconnue : réponse de la messagerie perdue (aucun code HTTP) sur un envoi à clé
   * d'idempotence stable, la preuve restant « en cours d'envoi » (A362) ; ou exception pendant
   * l'appel à la messagerie, sans réponse (délai dépassé, coupure réseau — A538, relecture R13).
   * Le courriel a pu partir : ne pas le traiter comme refusé (pas de retrait du PDF, pas
   * d'invitation à renvoyer sans vérification).
   */
  uncertain?: boolean;
  /** Aucun appel à la messagerie n'a eu lieu (réservation non confirmée, décision A du 17/12/2026). */
  notSent?: boolean;
  /**
   * Relecture R16 (I1) : CET appel a fait passer la preuve de SENDING à SENT (écriture
   * conditionnelle). Faux si un autre appelant (reprise simultanée) ou le webhook l'a déjà fait.
   */
  proofTransitioned?: boolean;
  /** Code d'erreur de la messagerie (ex. `invalid_idempotent_request`), s'il est connu. */
  errorCode?: string;
  /** Expéditeur effectivement utilisé (inscrit sur la preuve d'une révision, relecture R16). */
  sender?: string;
}

async function createProofSafely(input: Parameters<typeof createEmailDeliveryProof>[0]): Promise<{ proofId?: string; proofError?: string }> {
  try {
    const proof = await createEmailDeliveryProof(input);
    return { proofId: proof.id };
  } catch (proofException) {
    console.error("[sendMail] proof exception:", proofException);
    return {
      proofError: proofException instanceof Error ? proofException.message : String(proofException),
    };
  }
}

/** Mise à jour d'une preuve après l'envoi, sans jamais faire échouer l'envoi lui-même. */
async function updateProofSafely(update: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await update();
    return undefined;
  } catch (proofException) {
    console.error("[sendMail] proof update exception:", proofException);
    return proofException instanceof Error ? proofException.message : String(proofException);
  }
}

/** Options complémentaires d'un envoi. */
export type SendMailOptions = {
  /** Identifiant du message auquel répondre, issu du dossier des envoyés. */
  parentMessageId?: string;
  /** Tags Resend supplémentaires (renvoyés dans les événements du webhook). */
  tags?: Array<{ name: string; value: string }>;
  /**
   * Clé d'idempotence stable fournie par l'appelant (A362, rapports programmés :
   * `report:<planification>:<période>:<destinataire>` ; A447, rapports de dataroom :
   * `dataroom-report:<dataroom>:<période>:<empreinte>` ; A516, courriel « Brouillons
   * prêts », sans preuve : un nouvel essai identique ne part pas deux fois, 24 h chez
   * Resend), à la place de la clé par preuve. Avec elle, une réponse perdue (aucun
   * code HTTP, ou exception pendant l'appel) laisse la preuve « en cours d'envoi »
   * (SENDING) : résultat incertain, compté comme remis par l'appelant et jamais renvoyé.
   */
  idempotencyKey?: string;
  /**
   * Issue inconnue : la preuve reste « en cours d'envoi » (SENDING, motif inscrit) au lieu
   * de passer en échec — FAILED est terminal et masquerait un « livré » reçu ensuite par le
   * webhook. Utilisé par la notification des révisions (relecture R13 du 16/12/2026).
   */
  keepProofPendingWhenUncertain?: boolean;
  /**
   * Preuve déjà créée pour réserver cet envoi (décision A du 17/12/2026, notification des
   * révisions) : elle est complétée avec le contenu du courriel au lieu d'en créer une
   * nouvelle. Si elle ne peut pas l'être (plus « en cours d'envoi », base indisponible),
   * RIEN n'est envoyé (`notSent`).
   */
  reservedProofId?: string;
  /**
   * Reprise d'un envoi à l'issue incertaine (« Renvoyer » dans les 23 heures, décision du
   * 17/12/2026, relecture R15) : la preuve existe et a déjà été complétée ; le courriel part
   * avec LA MÊME clé d'idempotence (`mygestia-proof-<id>`) et le même contenu, pour que
   * Resend écarte le doublon si le premier envoi est parti. Aucune preuve n'est créée ni
   * complétée. Un conflit d'idempotence (409) reste une issue incertaine, jamais un échec.
   */
  retryProofId?: string;
  /**
   * Expéditeur imposé (reprise d'un envoi incertain, relecture R16 m2) : celui inscrit sur la
   * preuve d'origine, pour que le contenu envoyé à Resend reste identique.
   */
  fromOverride?: string;
};

/**
 * Envoi d'un courriel par Resend. Avec un contexte de preuve (A230, audit du
 * 16/12/2026), la preuve est créée AVANT l'appel, au statut « en cours
 * d'envoi » (SENDING) ; son identifiant part en tag `mygestia_proof` (un
 * événement immédiat du webhook la retrouve avant le rattachement de
 * l'identifiant Resend) et sert de clé d'idempotence (un nouvel essai ne
 * renvoie pas le courriel). Après l'envoi : identifiant Resend rattaché et
 * statut SENT, ou FAILED avec le motif. Si la preuve ne peut pas être créée
 * avant, l'envoi part quand même avec le tag `mygestia_proof_pending` et la
 * preuve est créée après, l'erreur étant renvoyée dans `proofError` ; les
 * événements reçus entre-temps sont conservés par le webhook et rejoués à la
 * création (contre-audit A230).
 */
export async function sendMail(
  to: string,
  subject: string,
  html: string,
  // `storagePath` (facultatif) : PDF archivé pour CET envoi, inscrit sur la preuve dès sa
  // création (A538 : aucun rattachement séparé à reprendre après un envoi accepté).
  attachments?: Array<{ filename: string; content: Buffer; storagePath?: string | null }>,
  replyTo?: string,
  bcc?: string | string[],
  proofContext?: EmailDeliveryProofContext,
  senderSocietyId?: string | null,
  options?: SendMailOptions
): Promise<EmailResult> {
  let proofId: string | undefined;
  let proofError: string | undefined;
  const documentMail = isDocumentMail(proofContext);
  let sendStarted = false;
  let responded = false;
  try {
    // Priorité : param explicite > societyId du contexte de preuve.
    // Ainsi tous les envois "métier" (facture, quittance, relance, courrier,
    // révision, décompte, brouillons…) profitent automatiquement du sender
    // société vérifié — sans avoir à propager societyId partout.
    const resolvedSocietyId = senderSocietyId ?? proofContext?.societyId ?? null;
    // Société de démonstration ou adresse de démonstration : aucun envoi
    // (audit A264). Refus avant tout appel à Resend, sans preuve d'envoi.
    if (isDemoEmailAddress(to) || (await isDemoSociety(resolvedSocietyId))) {
      return { success: false, error: DEMO_EMAIL_BLOCKED_MESSAGE };
    }
    if (options?.parentMessageId !== undefined && !/^<[^<>\s@]+@[^<>\s@]+>$/.test(options.parentMessageId))
      return {success:false,error:"Identifiant du fil invalide"};
    const resolved = await resolveFrom(resolvedSocietyId);
    const from = options?.fromOverride ?? resolved.from;
    const fromAddress = resolved.fromAddress;
    const bccList = bcc ? (Array.isArray(bcc) ? bcc : [bcc]).filter(Boolean) : [];
    const proofInput = proofContext
      ? {
          ...proofContext,
          recipientEmail: to,
          subject,
          html,
          replyTo: replyTo ?? fromAddress,
          bcc: bccList,
          attachments: attachments?.map((attachment) => ({
            filename: attachment.filename,
            content: attachment.content,
            mimeType: attachment.filename.toLowerCase().endsWith(".pdf") ? "application/pdf" : undefined,
            storagePath: attachment.storagePath ?? null,
          })),
        }
      : null;

    if (options?.retryProofId) {
      // Reprise d'un envoi incertain : même preuve, même clé, rien n'est créé ni complété.
      proofId = options.retryProofId;
    } else if (proofInput && options?.reservedProofId) {
      // Réservation : la preuve existe déjà ; sans elle complétée, aucun envoi (prudence).
      let filled = false;
      try {
        // Relecture R16 (m2) : l'expéditeur est inscrit sur la preuve (`evidence.sender`), pour
        // qu'une reprise renvoie exactement le même contenu à Resend.
        const evidence =
          proofInput.evidence && typeof proofInput.evidence === "object" && !Array.isArray(proofInput.evidence)
            ? { ...(proofInput.evidence as Record<string, unknown>), sender: from }
            : { sender: from };
        filled = await fillReservedEmailDeliveryProof(options.reservedProofId, {
          ...proofInput,
          evidence: evidence as Prisma.InputJsonValue,
        });
      } catch (fillException) {
        console.error("[sendMail] reserved proof fill exception:", fillException);
      }
      if (!filled) {
        return {
          success: false,
          notSent: true,
          error: "La réservation de cet envoi n'a pas pu être confirmée : rien n'a été envoyé. Réessayez dans quelques instants.",
        };
      }
      proofId = options.reservedProofId;
    } else if (proofInput) {
      const created = await createProofSafely({ ...proofInput, providerMessageId: null, status: "SENDING" });
      proofId = created.proofId;
      proofError = created.proofError;
    }

    if (documentMail && !proofId) {
      return { success: false, error: "Envoi suspendu. Vérifiez les preuves récentes ou en attente avant de réessayer." };
    }
    // Preuve impossible à créer avant l'envoi : le tag « preuve en attente »
    // fait conserver par le webhook un événement immédiat (échec, rejet…), qui
    // est rejoué sur la preuve à sa création tardive (contre-audit A230).
    const proofTag = proofId
      ? [{ name: EMAIL_PROOF_TAG, value: proofId }]
      : proofInput
        ? [{ name: EMAIL_PROOF_PENDING_TAG, value: "1" }]
        : [];
    const tags = [...proofTag, ...(options?.tags ?? [])];
    // Client construit avant l'envoi : une clé absente n'est jamais une issue « incertaine ».
    const resend = getResend();
    sendStarted = true;
    const sendResult = await withRetry(() =>
      resend.emails.send(
        {
          from,
          to,
          subject,
          html,
          ...(options?.parentMessageId ? { headers: {
            "In-Reply-To": options.parentMessageId, References: options.parentMessageId,
          } } : {}),
          replyTo: replyTo ?? fromAddress,
          ...(bccList.length > 0 ? { bcc: bccList } : {}),
          ...(attachments?.length
            ? { attachments: attachments.map((a) => ({ filename: a.filename, content: a.content.toString("base64") })) }
            : {}),
          ...(tags.length > 0 ? { tags } : {}),
        },
        ...(options?.idempotencyKey
          ? [{ idempotencyKey: options.idempotencyKey }]
          : proofId ? [{ idempotencyKey: `mygestia-proof-${proofId}` }] : [])
      )
    );
    responded = true;
    const { data, error } = sendResult;
    const keepPending = documentMail || options?.keepProofPendingWhenUncertain === true;
    // Relecture R14 : le SDK Resend ne lève pas d'exception. Coupure réseau, délai dépassé ou
    // réponse illisible → `error.statusCode` null ; erreur du serveur → 5xx. Dans ces cas le
    // courriel a pu partir : issue incertaine. Les 4xx restent un refus.
    const errorStatus = error ? (error as { statusCode?: number | null }).statusCode : undefined;
    // Reprise d'un envoi incertain (R15) : toute erreur laisse l'issue incertaine — l'envoi
    // d'origine a pu partir, sa preuve ne passe jamais en échec (conflit d'idempotence 409
    // `invalid_idempotent_request` / `concurrent_idempotent_requests` compris).
    const errorUncertain =
      Boolean(error) &&
      (Boolean(options?.retryProofId) || errorStatus === null || (typeof errorStatus === "number" && errorStatus >= 500));
    if (error && errorUncertain && keepPending) {
      console.error("[sendMail] Resend : issue incertaine", error);
      const reason = `Issue incertaine (réponse ${errorStatus ?? "absente"} de la messagerie) : ${(error as { message?: string }).message ?? String(error)}`;
      const errorCode = (error as { name?: string }).name;
      if (proofId) {
        const pendingId = proofId;
        const updateError = await updateProofSafely(() => markEmailDeliveryProofUncertain(pendingId, reason));
        return { success: false, error: reason, proofId, proofError: updateError, uncertain: true, ...(errorCode ? { errorCode } : {}) };
      }
      const pendingProof = proofInput
        ? await createProofSafely({ ...proofInput, providerMessageId: null, status: "SENDING", errorMessage: reason })
        : {};
      return { success: false, error: reason, uncertain: true, ...pendingProof, ...(errorCode ? { errorCode } : {}) };
    }
    if (error) {
      console.error("[sendMail] Resend error:", error);
      const errorMessage = (error as { message?: string }).message ?? String(error);
      // Sans l'option : comportement inchangé (échec, sans `uncertain`, 5xx compris). Fusion
      // avec A362 : une réponse perdue sans clé stable ni option reste un échec certain
      // (« autres envois inchangés » : les rapports comptent un envoi incertain comme remis).
      // La reprise d'envoi incertain (`retryProofId`) passe toujours l'option et sort plus haut.
      // Une exception sans réponse reste signalée incertaine (bloc `catch`, relecture R13).
      if (options?.idempotencyKey && proofId && errorStatus == null) {
        // Réponse perdue sur un envoi à clé stable (A362) : la messagerie a peut-être accepté
        // le courriel. Preuve laissée en SENDING.
        return { success: false, error: errorMessage, proofId, uncertain: true };
      }
      if (proofId) {
        const updateError = await updateProofSafely(() => markEmailDeliveryProofFailed(proofId!, errorMessage));
        return { success: false, error: errorMessage, proofId, proofError: updateError };
      }
      const failedProof = proofInput
        ? await createProofSafely({ ...proofInput, providerMessageId: null, status: "FAILED", errorMessage })
        : {};
      return { success: false, error: errorMessage, ...failedProof };
    }

    // Réponse sans identifiant de message : l'acceptation n'est pas établie. Avec l'option,
    // issue incertaine (preuve laissée en cours d'envoi) ; sans elle, comportement inchangé.
    if (!data?.id && keepPending) {
      const reason = "Issue incertaine : réponse de la messagerie sans identifiant de message.";
      console.error("[sendMail] Resend : réponse sans identifiant", data);
      if (proofId) {
        const pendingId = proofId;
        const updateError = await updateProofSafely(() => markEmailDeliveryProofUncertain(pendingId, reason));
        return { success: false, error: reason, proofId, proofError: updateError, uncertain: true };
      }
      const pendingProof = proofInput
        ? await createProofSafely({ ...proofInput, providerMessageId: null, status: "SENDING", errorMessage: reason })
        : {};
      return { success: false, error: reason, uncertain: true, ...pendingProof };
    }

    let proofTransitioned: boolean | undefined;
    if (proofId) {
      const sentId = proofId;
      proofError = await updateProofSafely(async () => {
        const count = await markEmailDeliveryProofSent(sentId, data?.id ?? null, { keepSentAt: Boolean(options?.retryProofId) });
        proofTransitioned = count === 1;
      });
    } else if (proofInput) {
      // Preuve impossible à créer avant l'envoi : créée après, comme auparavant ;
      // `createEmailDeliveryProof` y rejoue les événements déjà reçus (un
      // `email.failed` immédiat la fait passer en échec au lieu de SENT).
      const late = await createProofSafely({ ...proofInput, providerMessageId: data?.id ?? null, status: "SENT" });
      proofId = late.proofId;
      proofError = late.proofError ?? proofError;
    }

    return {
      success: true,
      emailId: data?.id,
      proofId,
      proofError,
      sender: from,
      ...(proofTransitioned !== undefined ? { proofTransitioned } : {}),
    };
  } catch (error) {
    console.error("[sendMail] exception:", error);
    if (proofId && options?.idempotencyKey && sendStarted) {
      // Exception pendant l'appel à la messagerie sur un envoi à clé stable (A362) :
      // résultat incertain, preuve laissée en SENDING.
      return { success: false, error: String(error), proofId, proofError, uncertain: true };
    }
    const uncertain = (sendStarted && !responded) || Boolean(options?.retryProofId);
    if (proofId) {
      const failedId = proofId;
      if (uncertain && (documentMail || options?.keepProofPendingWhenUncertain)) {
        await updateProofSafely(() =>
          markEmailDeliveryProofUncertain(failedId, `Issue incertaine (aucune réponse de la messagerie) : ${String(error)}`),
        );
      } else {
        await updateProofSafely(() => markEmailDeliveryProofFailed(failedId, String(error)));
      }
    }
    return { success: false, error: String(error), proofId, proofError, ...(uncertain ? { uncertain: true } : {}) };
  }
}

// ============================================================
// RELANCE LOYER IMPAYÉ
// ============================================================

interface ReminderEmailParams {
  idempotencyKey?: string;
  to: string;
  tenantName: string;
  amount: number;
  dueDate: string;
  invoiceRef: string;
  reminderLevel: 1 | 2 | 3;
  societyName: string;
  contactEmail?: string;
  bcc?: string | string[];
  /** Lien Stripe Checkout pour paiement en ligne (optionnel). */
  paymentUrl?: string | null;
  /** Preuve d'envoi (EmailDeliveryProof) : utilisée par les relances automatiques. */
  proofContext?: EmailDeliveryProofContext;
}

const REMINDER_LABELS = { 1: "Rappel amiable", 2: "Relance formelle", 3: "Mise en demeure" };

export async function sendReminderEmail(params: ReminderEmailParams): Promise<EmailResult> {
  const label = REMINDER_LABELS[params.reminderLevel];
  const badgeVariant = params.reminderLevel === 3 ? "red" : params.reminderLevel === 2 ? "amber" : "default";

  const paymentCta = params.paymentUrl
    ? `<div style="margin:20px 0;">${ctaButton(`💳 Payer ${fmt(params.amount)} par carte`, params.paymentUrl)}<p style="margin:8px 0 0;font-size:11px;color:${BRAND.muted};">Paiement sécurisé Stripe. Les fonds sont versés directement à votre bailleur.</p></div>`
    : "";

  const content = `
    ${heading(`${label} — Loyer impayé`)}
    ${params.reminderLevel >= 2 ? `<p style="margin:0 0 16px;">${badge(label, badgeVariant)}</p>` : ""}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${params.reminderLevel === 1
      ? para("Nous vous informons que le règlement ci-dessous est en attente. Si vous avez déjà effectué ce paiement, veuillez ignorer ce message.")
      : params.reminderLevel === 2
      ? para("Malgré notre précédent rappel, nous n'avons pas reçu le règlement. Nous vous demandons d'y remédier dans les plus brefs délais.")
      : para("En l'absence de règlement suite à nos précédentes relances, nous vous adressons la présente <strong>mise en demeure</strong> de régler immédiatement la somme due, faute de quoi nous serons contraints d'engager une procédure judiciaire.")
    }
    ${infoTable([
      { label: "Référence", value: params.invoiceRef },
      { label: "Échéance", value: params.dueDate },
      { label: "Montant dû", value: fmt(params.amount), bold: true },
    ])}
    ${paymentCta}
    ${params.contactEmail ? para(`Pour toute question : <a href="mailto:${esc(params.contactEmail)}" style="color:${BRAND.blue};text-decoration:none;">${esc(params.contactEmail)}</a>`) : ""}
    ${signature(params.societyName)}
  `;

  // Relances : bordure latérale bleu marine pour ton formel
  return sendMail(
    params.to,
    `[${label}] Loyer impayé — ${params.invoiceRef} — ${fmt(params.amount)}`,
    baseTemplate(`${label} — Loyer impayé`, content, { societyName: params.societyName, borderLeftColor: BRAND.deep }),
    undefined,
    undefined,
    params.bcc,
    params.proofContext,
    undefined,
    params.idempotencyKey ? { idempotencyKey: params.idempotencyKey, keepProofPendingWhenUncertain: true } : undefined
  );
}

// ============================================================
// RÉVISION DE LOYER (notification au locataire)
// ============================================================

interface RevisionNotificationEmailParams {
  to: string;
  tenantName: string;
  societyName: string;
  lotLabel: string; // ex: "9 Rue Myosotis — Lot 3"
  effectiveDate: string; // date d'effet de la révision (formatée)
  previousRentHT: number;
  newRentHT: number;
  indexType: string; // ex: "ILC" ou "POURCENTAGE_FIXE"
  formula: string; // formule de calcul affichée au locataire
  /** Date d'effet brute : permet de dire si le nouveau loyer s'applique déjà */
  effectiveDateValue?: Date;
  /** Régime d'indexation du bail : détermine la base légale citée (M8) */
  regime?: IndexationRegime | null;
  /** Loyer de la dernière fixation (alerte L. 145-39, échelle mobile) */
  lastFixationRentHT?: number | null;
  /** Courrier de révision PDF joint (`storagePath` : son archive propre à cet envoi, A537) */
  pdfAttachment?: { filename: string; content: Buffer; storagePath?: string | null };
  contactEmail?: string | null;
  bcc?: string | string[];
  proofContext?: EmailDeliveryProofContext;
  /** Date d'envoi (tests) */
  now?: Date;
  /** Triennale avant la demande formelle : courriel d'information, sans date d'effet chiffrée (décision du 16/12/2026) */
  triennialInformation?: boolean;
  /**
   * Ligne « Date d'effet » et phrase d'effet imposées par le courrier (`revisionLetterEffect`) :
   * habitation informative après l'effet, triennale « Demande » à la date de la demande (R14).
   */
  effectOverride?: { row: string; sentence: string } | null;
  /** Habitation, nouvelle demande datée (décision B du 17/12/2026) : le courriel vaut demande, effet à sa date. */
  datedDemand?: boolean;
  /** Preuve de réservation à compléter (décision A du 17/12/2026). */
  reservedProofId?: string;
}

/** Sujet et corps HTML de la notification de révision (pur, testé). */
export function buildRevisionNotificationEmail(params: RevisionNotificationEmailParams): { subject: string; html: string } {
  const now = params.now ?? new Date();
  const variationHT = params.newRentHT - params.previousRentHT;
  const variationPct = params.previousRentHT > 0
    ? (variationHT / params.previousRentHT) * 100
    : 0;
  const sign = variationHT >= 0 ? "+" : "";
  const regime = params.regime ?? null;
  const isTriennial = regime === "REVISION_TRIENNALE";
  const isInformation = isTriennial && params.triennialInformation === true;
  const title = isInformation
    ? TRIENNIAL_INFORMATION_TITLE
    : isTriennial
      ? "Demande de révision triennale du loyer"
      : regime === "LOI_1989" && params.datedDemand
        ? DATED_DEMAND_TITLE
        : "Révision de votre loyer";
  const l145_39Alert = regime ? isL145_39Exceeded(regime, params.newRentHT, params.lastFixationRentHT ?? null) : false;
  const legalBasis = regime ? revisionLegalBasis(regime, { indexType: params.indexType, l145_39Alert }) : [];

  // M8 : plus de citation de L. 145-37 pour tous les baux — le texte suit le régime.
  const intro = isInformation
    ? `Nous vous informons de la révision du loyer que nous entendons demander pour le local situé : <strong>${esc(params.lotLabel)}</strong>, en application des articles L. 145-37 et L. 145-38 du Code de commerce.`
    : isTriennial
    ? `Nous vous informons de notre demande de révision du loyer du local situé : <strong>${esc(params.lotLabel)}</strong>, en application des articles L. 145-37 et L. 145-38 du Code de commerce.`
    : regime === "LOI_1989" && params.datedDemand
      ? `Par le présent courriel, nous vous demandons la révision annuelle du loyer du logement situé : <strong>${esc(params.lotLabel)}</strong>, en application de votre bail et de l'article 17-1 de la loi du 6 juillet 1989.`
    : regime === "LOI_1989"
      ? `Conformément à votre bail et à l'article 17-1 de la loi du 6 juillet 1989, nous procédons à la révision annuelle du loyer du logement situé : <strong>${esc(params.lotLabel)}</strong>.`
      : `Conformément aux stipulations de votre bail, nous procédons à la révision du loyer du local situé : <strong>${esc(params.lotLabel)}</strong>.`;

  // N'affirme plus « appliqué sur les prochains appels » quand l'effet est passé.
  const effectSentence = params.effectOverride
    ? params.effectOverride.sentence
    : isInformation
    ? TRIENNIAL_INFORMATION_EFFECT
    : params.effectiveDateValue
    ? revisionEffectSentence(params.effectiveDateValue, now)
    : `Ce nouveau loyer est applicable à compter du ${params.effectiveDate}.`;

  const content = `
    ${heading(title)}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para(intro)}
    ${infoTable([
      { label: "Mode d'indexation", value: indexLabel(params.indexType, null) },
      { label: "Date d'effet", value: params.effectOverride ? params.effectOverride.row : isInformation ? TRIENNIAL_INFORMATION_EFFECT_ROW : params.effectiveDate },
      { label: "Loyer précédent (HT)", value: fmt(params.previousRentHT) },
      { label: "Nouveau loyer (HT)", value: fmt(params.newRentHT), bold: true },
      { label: "Variation", value: `${sign}${fmt(variationHT)} (${sign}${variationPct.toFixed(2)} %)` },
    ])}
    ${para("Détail du calcul :", { small: true })}
    ${para(`<code style="font-family:monospace;background:#f3f4f6;padding:6px 10px;border-radius:4px;display:inline-block;">${esc(params.formula)}</code>`, { small: true })}
    ${para(effectSentence)}
    ${legalBasis.map((line) => para(line, { small: true, muted: true })).join("\n")}
    ${isTriennial ? para("Ce message vous est adressé à titre d'information : la demande de révision triennale vous est notifiée par lettre recommandée avec demande d'avis de réception ou par acte de commissaire de justice.", { small: true }) : ""}
    ${params.pdfAttachment ? para("Vous trouverez le courrier de révision en pièce jointe (PDF).", { small: true }) : ""}
    ${params.contactEmail ? para(`Pour toute question : <a href="mailto:${esc(params.contactEmail)}" style="color:${BRAND.blue};text-decoration:none;">${esc(params.contactEmail)}</a>`) : ""}
    ${signature(params.societyName)}
  `;

  return {
    subject: `${title} — ${params.lotLabel} — ${fmt(params.newRentHT)} HT`,
    html: baseTemplate(title, content, { societyName: params.societyName, borderLeftColor: BRAND.blue }),
  };
}

export async function sendRevisionNotificationEmail(
  params: RevisionNotificationEmailParams
): Promise<EmailResult> {
  const { subject, html } = buildRevisionNotificationEmail(params);
  return sendMail(
    params.to,
    subject,
    html,
    params.pdfAttachment ? [params.pdfAttachment] : undefined,
    undefined,
    params.bcc,
    params.proofContext,
    undefined,
    { keepProofPendingWhenUncertain: true, ...(params.reservedProofId ? { reservedProofId: params.reservedProofId } : {}) }
  );
}

/**
 * « Renvoyer » un envoi de révision à l'issue incertaine, dans les 23 heures (décision du
 * 17/12/2026, relecture R15) : renvoie EXACTEMENT le courriel d'origine (destinataire, objet,
 * HTML conservé sur la preuve, réponse à, copies, pièce jointe relue dans le stockage) avec la
 * même clé d'idempotence : Resend écarte le doublon si le premier est parti.
 */
export async function resendUncertainEmailDeliveryProof(params: {
  proofId: string;
  societyId: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string | null;
  bcc?: string[];
  attachments?: Array<{ filename: string; content: Buffer; storagePath?: string | null }>;
  /** Expéditeur inscrit sur la preuve d'origine (`evidence.sender`) ; absent : recalculé. */
  sender?: string | null;
}): Promise<EmailResult> {
  return sendMail(
    params.to,
    params.subject,
    params.html,
    params.attachments?.length ? params.attachments : undefined,
    params.replyTo ?? undefined,
    params.bcc?.length ? params.bcc : undefined,
    undefined,
    params.societyId,
    {
      keepProofPendingWhenUncertain: true,
      retryProofId: params.proofId,
      ...(params.sender ? { fromOverride: params.sender } : {}),
    },
  );
}

// ============================================================
// APPEL DE LOYER
// ============================================================

interface InvoiceEmailParams {
  to: string;
  tenantName: string;
  invoiceRef: string;
  amount: number;
  dueDate: string;
  period: string;
  societyName: string;
  typeLabel?: string;
  /** Avoir = somme créditée au compte locataire (pas de règlement attendu). */
  isAvoir?: boolean;
  items?: Array<{ label: string; amount: number }>;
  pdfAttachment?: { filename: string; content: Buffer; storagePath?: string | null };
  bcc?: string | string[];
  proofContext?: EmailDeliveryProofContext;
}

export async function sendInvoiceEmail(params: InvoiceEmailParams): Promise<EmailResult> {
  const typeLabel = params.typeLabel ?? "votre facture";
  const typeLabelCapitalized = typeLabel.charAt(0).toUpperCase() + typeLabel.slice(1);
  const isAvoir = params.isAvoir === true;

  // Un avoir n'appelle pas de règlement : on remplace la phrase « régler » par
  // une mention qui explique que la somme est créditée au compte locataire.
  const bodyParagraphs = isAvoir
    ? [
        para(`Nous vous prions de bien vouloir trouver ci-joint ${typeLabel} n°&nbsp;<strong>${esc(params.invoiceRef)}</strong> concernant vos locaux pour la période de <strong>${esc(params.period)}</strong>.`),
        para(`Le montant de <strong>${new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(params.amount)}</strong> est crédité sur votre compte locataire et viendra en déduction du prochain appel de loyer. Aucune action n'est requise de votre part.`),
      ]
    : [
        para(`Nous vous prions de bien vouloir trouver ci-joint ${typeLabel} n°&nbsp;<strong>${esc(params.invoiceRef)}</strong> concernant vos locaux pour la période de <strong>${esc(params.period)}</strong>.`),
        para("Nous vous remercions de bien vouloir régler cette somme à la date d'échéance indiquée."),
      ];

  const content = `
    ${heading(`${typeLabelCapitalized} — ${params.period}`)}
    ${para("Madame, Monsieur,")}
    ${bodyParagraphs.join("\n")}
    ${para("Pour toute question relative à ce document, n'hésitez pas à nous contacter.")}
    ${para("Nous vous prions d'agréer, Madame, Monsieur, l'expression de nos salutations distinguées.")}
    ${signature(`Le gérant — ${params.societyName}`)}
  `;

  return sendMail(
    params.to,
    `${typeLabelCapitalized} ${params.period} — ${params.invoiceRef}`,
    baseTemplate(`${typeLabelCapitalized} ${params.period}`, content, { societyName: params.societyName }),
    params.pdfAttachment ? [params.pdfAttachment] : undefined,
    undefined,
    params.bcc,
    params.proofContext
  );
}

// ============================================================
// QUITTANCE DE LOYER
// ============================================================

interface ReceiptEmailParams {
  to: string;
  tenantName: string;
  invoiceRef: string;
  amount: number;
  period: string;
  paidAt: string;
  societyName: string;
  pdfAttachment?: { filename: string; content: Buffer; storagePath?: string | null };
  bcc?: string | string[];
  proofContext?: EmailDeliveryProofContext;
}

export async function sendReceiptEmail(params: ReceiptEmailParams): Promise<EmailResult> {
  const content = `
    ${heading(`Quittance de loyer — ${params.period}`)}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para("Nous accusons réception de votre paiement et vous adressons votre quittance de loyer.")}
    ${infoTable([
      { label: "Référence", value: params.invoiceRef },
      { label: "Période", value: params.period },
      { label: "Montant réglé", value: fmt(params.amount), bold: true },
      { label: "Date de paiement", value: params.paidAt },
      { label: "Statut", value: badge("Payé", "default"), html: true },
    ])}
    ${params.pdfAttachment ? para("Vous trouverez votre quittance en pièce jointe de cet email. Ce document est également disponible dans votre espace locataire.") : ""}
    ${para("Nous vous remercions de votre règlement.")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `Quittance de loyer ${params.period} — ${params.invoiceRef}`,
    baseTemplate(`Quittance de loyer ${params.period}`, content, { societyName: params.societyName }),
    params.pdfAttachment ? [params.pdfAttachment] : undefined,
    undefined,
    params.bcc,
    params.proofContext
  );
}

// ============================================================
// CODE DE CONFIRMATION INSCRIPTION
// ============================================================

interface SignupCodeEmailParams {
  to: string;
  name: string;
  code: string;
}

export async function sendSignupCodeEmail(params: SignupCodeEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Confirmez votre inscription")}
    ${para(`Bonjour <strong>${esc(params.name)}</strong>, votre compte est presque prêt ! Saisissez le code ci-dessous pour confirmer votre adresse email et définir votre mot de passe.`)}
    ${codeBlock(params.code)}
    ${para(`Ce code est valable <strong>30 minutes</strong>.`, { muted: true })}
    ${infoBox("Après confirmation, vous pourrez créer votre profil propriétaire et commencer à gérer votre patrimoine immobilier.", "success")}
  `;

  return sendMail(params.to, `${APP_NAME} — Votre code de confirmation : ${params.code}`, baseTemplate("Confirmez votre inscription", content));
}

// ============================================================
// BIENVENUE NOUVEL UTILISATEUR
// ============================================================

interface NewUserEmailParams {
  to: string;
  name: string;
  email: string;
  password: string;
  appUrl: string;
  societyName?: string;
}

export async function sendNewUserEmail(params: NewUserEmailParams): Promise<EmailResult> {
  const content = `
    ${heading(`Votre accès à ${APP_NAME}`)}
    ${para(`Bonjour <strong>${esc(params.name)}</strong>,`)}
    ${para(`Un compte a été créé pour vous sur <strong>${APP_NAME}</strong>${params.societyName ? ` pour la société <strong>${esc(params.societyName)}</strong>` : ""}.`)}
    ${para("Voici vos identifiants de connexion :")}
    ${infoTable([
      { label: "Adresse email", value: params.email },
      { label: "Mot de passe", value: `<span style="font-family:'JetBrains Mono','Courier New',monospace;font-size:16px;font-weight:700;">${esc(params.password)}</span>`, bold: true, html: true },
    ])}
    ${ctaButton("Se connecter", params.appUrl)}
    ${infoBox("Pour des raisons de sécurité, nous vous recommandons de modifier votre mot de passe dès votre première connexion.", "warning")}
    ${signature(APP_NAME)}
  `;

  return sendMail(params.to, `Votre accès à ${APP_NAME}`, baseTemplate(`Votre accès à ${APP_NAME}`, content));
}

// ============================================================
// INVITATION NOUVEL UTILISATEUR (avec lien de creation de MDP)
// ============================================================

interface NewUserInviteEmailParams {
  to: string;
  name: string;
  email: string;
  resetUrl: string;
  appUrl: string;
  societyName?: string;
}

export async function sendNewUserInviteEmail(params: NewUserInviteEmailParams): Promise<EmailResult> {
  const content = `
    ${heading(`Bienvenue sur ${APP_NAME}`)}
    ${para(`Bonjour <strong>${esc(params.name)}</strong>,`)}
    ${para(`Un compte a été créé pour vous sur <strong>${APP_NAME}</strong>${params.societyName ? ` pour la société <strong>${esc(params.societyName)}</strong>` : ""}.`)}
    ${para("Votre adresse de connexion :")}
    ${infoTable([
      { label: "Adresse email", value: params.email },
    ])}
    ${para("Pour activer votre compte, veuillez créer votre mot de passe en cliquant sur le bouton ci-dessous :")}
    ${ctaButton("Créer mon mot de passe", params.resetUrl)}
    ${infoBox("Ce lien est valable 72 heures. Passé ce délai, demandez à votre administrateur de renvoyer une invitation.", "warning")}
    ${signature(APP_NAME)}
  `;

  return sendMail(params.to, `${APP_NAME} — Activez votre compte`, baseTemplate(`Bienvenue sur ${APP_NAME}`, content));
}

// ============================================================
// BIENVENUE NOUVEAU LOCATAIRE
// ============================================================

interface WelcomeEmailParams {
  to: string;
  tenantName: string;
  propertyAddress: string;
  leaseStart: string;
  monthlyRent: number;
  societyName: string;
  contactEmail?: string;
  bcc?: string | string[];
}

export async function sendWelcomeEmail(params: WelcomeEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Bienvenue dans votre nouveau logement")}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para(`Bienvenue à <strong>${esc(params.propertyAddress)}</strong>. Voici votre récapitulatif de bail :`)}
    ${infoTable([
      { label: "Adresse", value: params.propertyAddress },
      { label: "Entrée dans les lieux", value: params.leaseStart },
      { label: "Loyer mensuel", value: fmt(params.monthlyRent), bold: true },
    ])}
    ${params.contactEmail ? para(`Contact : <a href="mailto:${esc(params.contactEmail)}" style="color:${BRAND.blue};text-decoration:none;">${esc(params.contactEmail)}</a>`) : ""}
    ${ctaButton("Accéder à mon espace locataire", `${SITE_URL}/portal`)}
    ${para("Nous vous souhaitons un agréable séjour.")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `Bienvenue — Votre bail au ${params.propertyAddress}`,
    baseTemplate("Bienvenue dans votre nouveau logement", content, { societyName: params.societyName }),
    undefined,
    undefined,
    params.bcc
  );
}

// ============================================================
// PORTAIL LOCATAIRE — ACTIVATION
// ============================================================

interface PortalActivationEmailParams {
  to: string;
  tenantName: string;
  activationCode: string;
  portalUrl: string;
}

export async function sendPortalActivationEmail(params: PortalActivationEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Activez votre espace locataire")}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para("Votre espace locataire a été créé. Utilisez le code ci-dessous pour l'activer :")}
    ${codeBlock(params.activationCode)}
    ${ctaButton("Activer mon espace", `${params.portalUrl}/portal/activate`)}
    ${para("Ce code expire dans <strong>48 heures</strong>.", { muted: true, small: true })}
    ${signature(APP_NAME)}
  `;

  return sendMail(
    params.to,
    `Activez votre espace locataire — ${APP_NAME}`,
    baseTemplate("Activez votre espace locataire", content)
  );
}

// ============================================================
// PORTAIL LOCATAIRE — CODE DE CONNEXION
// ============================================================

interface PortalLoginCodeEmailParams {
  to: string;
  tenantName: string;
  code: string;
}

export async function sendPortalLoginCodeEmail(params: PortalLoginCodeEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Votre code de connexion")}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para("Voici votre code de connexion à votre espace locataire :")}
    ${codeBlock(params.code)}
    ${para("Ce code expire dans <strong>15 minutes</strong>. Si vous n'avez pas demandé ce code, ignorez cet email.", { muted: true, small: true })}
    ${signature(APP_NAME)}
  `;

  return sendMail(
    params.to,
    `Code de connexion — ${APP_NAME}`,
    baseTemplate("Code de connexion", content)
  );
}

// ============================================================
// SÉCURITÉ — CHANGEMENT DE COORDONNÉES BANCAIRES (revue du 20/12/2026)
// ============================================================

interface BankDetailsChangeEmailParams {
  to: string;
  /** Société ou propriétaire dont l'IBAN change. */
  holderLabel: string;
  event: "pending" | "applied" | "cancelled" | "consent";
  oldIbanMasked: string | null;
  newIbanMasked: string | null;
  effectiveAt: Date | null;
  actorLabel: string;
  manageUrl: string;
  senderSocietyId?: string | null;
}

export async function sendBankDetailsChangeAlertEmail(params: BankDetailsChangeEmailParams): Promise<EmailResult> {
  const when = params.effectiveAt
    ? params.effectiveAt.toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" })
    : null;
  const title =
    params.event === "pending"
      ? "Changement d'IBAN demandé"
      : params.event === "applied"
        ? "Nouvel IBAN en vigueur"
        : params.event === "consent"
          ? "IBAN d'un propriétaire autorisé sur les factures"
          : "Changement d'IBAN annulé";
  const intro =
    params.event === "pending"
      ? `Un changement des coordonnées bancaires de <strong>${esc(params.holderLabel)}</strong> a été demandé par <strong>${esc(params.actorLabel)}</strong>. Il ne pourra prendre effet qu’après confirmation des alertes, au plus tôt le <strong>${esc(when ?? "")}</strong> . Les coordonnées actuelles restent inchangées en attendant.`
      : params.event === "applied"
        ? `Modification bancaire appliquée pour <strong>${esc(params.holderLabel)}</strong>. Vérifiez les coordonnées et l’accord d’affichage avant facturation ou paiement.`
        : params.event === "consent"
          ? `<strong>${esc(params.actorLabel)}</strong> a autorisé l'impression de l'IBAN du propriétaire <strong>${esc(params.holderLabel)}</strong> sur les factures des locataires des lots dont il est usufruitier.`
          : `Le changement d'IBAN de <strong>${esc(params.holderLabel)}</strong> a été annulé par <strong>${esc(params.actorLabel)}</strong>. L'ancien IBAN reste en vigueur.`;
  const content = `
    ${heading(title)}
    ${para(intro)}
    ${params.event === "consent"
      ? infoTable([{ label: "IBAN imprimé", value: params.newIbanMasked ?? "aucun" }])
      : infoTable([
          { label: "IBAN actuel", value: params.oldIbanMasked ?? "aucun" },
          { label: "Nouvel IBAN", value: params.newIbanMasked ?? "aucun (retrait)" },
        ])}
    ${params.event === "pending" || params.event === "consent"
      ? infoBox("Si vous n'êtes pas à l'origine de ce changement, annulez-le immédiatement et changez votre mot de passe : un tiers pourrait chercher à détourner les loyers.", "warning")
      : ""}
    ${ctaButton(params.event === "pending" ? "Vérifier ou annuler" : "Voir les coordonnées bancaires", params.manageUrl)}
    ${signature(APP_NAME)}
  `;
  return sendMail(
    params.to,
    `[Sécurité] ${title} — ${params.holderLabel}`,
    baseTemplate(title, content),
    undefined,
    undefined,
    undefined,
    undefined,
    params.senderSocietyId ?? null,
  );
}

/**
 * Alerte de sécurité générique (revue de sécurité du 20/12/2026) : ajout d'un
 * administrateur, compte Stripe connecté ou déconnecté, nom de la banque modifié.
 * Toujours depuis l'adresse de la plateforme. `intro` est déjà échappé par l'appelant.
 */
export async function sendSecurityAlertEmail(params: {
  idempotencyKey?: string;
  to: string;
  title: string;
  introHtml: string;
  warning: string;
  ctaLabel: string;
  manageUrl: string;
}): Promise<EmailResult> {
  const content = `
    ${heading(params.title)}
    ${para(params.introHtml)}
    ${infoBox(params.warning, "warning")}
    ${ctaButton(params.ctaLabel, params.manageUrl)}
    ${signature(APP_NAME)}
  `;
  if (params.idempotencyKey) return sendMail(params.to, `[Sécurité] ${params.title}`, baseTemplate(params.title, content), undefined, undefined, undefined, undefined, undefined, {idempotencyKey:params.idempotencyKey});
  return sendMail(params.to, `[Sécurité] ${params.title}`, baseTemplate(params.title, content));
}

// ============================================================
// DATAROOM — CODE DE VÉRIFICATION DU VISITEUR (mode « E-mail requis »)
// ============================================================

interface DataroomViewerCodeEmailParams {
  signer?:string;
  to: string;
  /** Société de la dataroom : expéditeur vérifié et refus des envois d'une démo. */
  societyId: string;
  dataroomName: string;
  societyName: string;
  code: string;
}

export async function sendDataroomViewerCodeEmail(params: DataroomViewerCodeEmailParams): Promise<EmailResult> {
  const content = `
    ${heading(params.signer?"Signature de l’accord de confidentialité":"Votre code d'accès à la dataroom")}
    ${para(params.signer?`Ce code permet à <strong>${esc(params.signer)}</strong> de signer électroniquement l’accord de confidentialité du dossier <strong>${esc(params.dataroomName)}</strong> de <strong>${esc(params.societyName)}</strong>. Ne le communiquez à personne.`:`Voici le code qui confirme votre adresse pour consulter la dataroom <strong>${esc(params.dataroomName)}</strong> partagée par <strong>${esc(params.societyName)}</strong> :`)}
    ${codeBlock(params.code)}
    ${para("Ce code expire dans <strong>10 minutes</strong>. Si vous n'avez pas demandé ce code, ignorez cet email.", { muted: true, small: true })}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    params.signer?`[${params.societyName}] Signature de confidentialité — ${params.dataroomName}`:`[${params.societyName}] Code d'accès — ${params.dataroomName}`,
    baseTemplate(params.signer?"Code de signature de l'accord de confidentialité":"Code d'accès à la dataroom", content, { societyName: params.societyName }),
    undefined,
    undefined,
    undefined,
    undefined,
    params.societyId,
  );
}

// ============================================================
// MAGIC LINK — connexion portail sans code OTP
// ============================================================

interface PortalMagicLinkEmailParams {
  to: string;
  recipientName: string | null;
  tenantName: string;
  societyName: string;
  url: string;
  expiresAt: Date;
  role?: string | null; // "Comptable", "Gérant"… si envoyé à un mandataire
}

export async function sendPortalMagicLinkEmail(
  params: PortalMagicLinkEmailParams
): Promise<EmailResult> {
  const greeting = params.recipientName
    ? `Bonjour <strong>${esc(params.recipientName)}</strong>,`
    : "Bonjour,";

  const roleLine = params.role
    ? para(`En tant que <strong>${esc(params.role)}</strong> de <strong>${esc(params.tenantName)}</strong>, vous pouvez accéder à l'espace locataire pour consulter les documents et déposer vos justificatifs.`)
    : para(`Cliquez sur le bouton ci-dessous pour vous connecter directement à votre espace locataire — sans code à saisir.`);

  const expiryLabel = params.expiresAt.toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const content = `
    ${heading("Accédez à votre espace en un clic")}
    ${para(greeting)}
    ${roleLine}
    ${ctaButton("Accéder à mon espace", params.url)}
    ${infoBox(
      `Ce lien est personnel et à usage unique. Il expire le <strong>${esc(expiryLabel)}</strong>. Si vous ne l'utilisez pas d'ici là, demandez-en un nouveau depuis la page de connexion.`,
      "info"
    )}
    ${para(`Vous pouvez aussi vous connecter classiquement avec un code à 6 chiffres sur <a href="${SITE_URL}/portal/login" style="color:${BRAND.blue};">${SITE_URL}/portal/login</a>.`, { small: true, muted: true })}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `Accès à votre espace ${params.societyName}`,
    baseTemplate("Lien de connexion", content, { societyName: params.societyName })
  );
}

// ============================================================
// RELANCE ATTESTATION D'ASSURANCE
// ============================================================

interface InsuranceReminderEmailParams {
  to: string;
  tenantName: string;
  societyName: string;
  portalUrl: string;
  bcc?: string | string[];
}

// ============================================================
// CONSENTEMENT BANCAIRE — RAPPEL D'EXPIRATION PSD2
// ============================================================

interface BankConsentExpiryEmailParams {
  to: string;
  recipientName: string | null;
  societyName: string;
  institutionName: string;
  accountName: string;
  expiresAt: Date;
  daysUntil: number; // négatif si déjà expiré
  renewUrl: string;
  proofContext?: EmailDeliveryProofContext;
}

export async function sendBankConsentExpiryEmail(
  params: BankConsentExpiryEmailParams
): Promise<EmailResult> {
  const isExpired = params.daysUntil <= 0;
  const greeting = params.recipientName
    ? `Bonjour <strong>${esc(params.recipientName)}</strong>,`
    : "Bonjour,";
  const headline = isExpired
    ? `Consentement bancaire expiré — ${params.institutionName}`
    : `Consentement bancaire à renouveler sous ${params.daysUntil} jour${params.daysUntil > 1 ? "s" : ""}`;
  const summaryLine = isExpired
    ? `Le consentement PSD2 pour <strong>${esc(params.institutionName)} — ${esc(params.accountName)}</strong> a expiré le <strong>${params.expiresAt.toLocaleDateString("fr-FR")}</strong>. La synchronisation est stoppée.`
    : `Le consentement PSD2 pour <strong>${esc(params.institutionName)} — ${esc(params.accountName)}</strong> expire le <strong>${params.expiresAt.toLocaleDateString("fr-FR")}</strong>. Passé cette date, la synchronisation sera stoppée.`;

  const content = `
    ${heading(headline)}
    ${para(greeting)}
    ${para(summaryLine)}
    ${para("Un renouvellement en un clic est disponible depuis la page Banque de MyGestia.")}
    ${ctaButton("Renouveler le consentement", params.renewUrl)}
    ${para("Rappel : la réglementation PSD2 impose un renouvellement du consentement tous les 90 jours.", { muted: true, small: true })}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    isExpired
      ? `[Action requise] Consentement bancaire expiré — ${params.institutionName}`
      : `[Action requise] Consentement bancaire — renouvellement sous ${params.daysUntil} j`,
    baseTemplate(headline, content, { societyName: params.societyName }),
    undefined,
    undefined,
    undefined,
    params.proofContext
  );
}

export async function sendInsuranceReminderEmail(params: InsuranceReminderEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Attestation d'assurance requise")}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para("Conformément à votre bail, vous devez nous fournir une <strong>attestation d'assurance</strong> en cours de validité.")}
    ${para("À ce jour, nous n'avons pas reçu ce document. Nous vous invitons à le déposer dans votre espace locataire dans les meilleurs délais.")}
    ${ctaButton("Déposer mon attestation", `${params.portalUrl}/portal/assurance`)}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `Rappel — Attestation d'assurance requise`,
    baseTemplate("Attestation d'assurance requise", content, { societyName: params.societyName }),
    undefined,
    undefined,
    params.bcc
  );
}

/**
 * Attestation déposée sans date d'échéance (17/12/2026) : invitation à la redéposer
 * avec sa date. Même texte que le portail (`INSURANCE_EXPIRY_MISSING_MESSAGE`).
 */
export async function sendInsuranceExpiryMissingEmail(params: InsuranceReminderEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Date d'échéance de votre attestation d'assurance")}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para("Nous avons bien reçu votre attestation d'assurance, mais sa date d'échéance n'est pas connue.")}
    ${para(esc(INSURANCE_EXPIRY_MISSING_MESSAGE))}
    ${ctaButton("Déposer mon attestation", `${params.portalUrl}/portal/assurance`)}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `Rappel — Date d'échéance de votre attestation d'assurance`,
    baseTemplate("Date d'échéance de votre attestation d'assurance", content, { societyName: params.societyName }),
    undefined,
    undefined,
    params.bcc
  );
}

// ============================================================
// DATAROOM — DOCUMENT AJOUTÉ
// ============================================================

interface DataroomDocumentAddedEmailParams {
  to: string;
  recipientName: string | null;
  dataroomName: string;
  documentName: string;
  documentCount: number;
  /** Absent : le lien n'est pas connu (seule son empreinte est conservée). */
  dataroomUrl?: string | null;
  societyName: string;
  sharedByName?: string | null;
  sharedByEmail?: string | null;
}

export async function sendDataroomDocumentAddedEmail(params: DataroomDocumentAddedEmailParams): Promise<EmailResult> {
  const greeting = params.recipientName ? `Bonjour <strong>${esc(params.recipientName)}</strong>,` : "Bonjour,";
  const sharedBy = params.sharedByName?.trim() || params.sharedByEmail?.trim() || params.societyName;
  const sharedByWithEmail = params.sharedByEmail?.trim()
    ? `${sharedBy} (${params.sharedByEmail.trim()})`
    : sharedBy;
  const content = `
    ${heading("Nouveau document disponible")}
    ${para(greeting)}
    ${para(`<strong>${esc(sharedBy)}</strong> vous partage un nouveau document dans la dataroom <strong>${esc(params.dataroomName)}</strong>.`)}
    ${infoBox(`Cette dataroom est partagée par <strong>${esc(sharedByWithEmail)}</strong> pour le compte de <strong>${esc(params.societyName)}</strong>.`)}
    ${infoTable([
      { label: "Dataroom", value: params.dataroomName, bold: true },
      { label: "Partagé par", value: sharedByWithEmail },
      { label: "Société", value: params.societyName },
      { label: "Document ajouté", value: params.documentName },
      { label: "Total documents", value: String(params.documentCount) },
    ])}
    ${params.dataroomUrl
      ? ctaButton("Accéder à la dataroom", params.dataroomUrl)
      : para("Ouvrez la dataroom avec le lien d'accès qui vous a été communiqué. Si vous ne l'avez plus, demandez-le à l'expéditeur.")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `[${params.societyName}] ${params.dataroomName} — nouveau document disponible`,
    baseTemplate("Nouveau document disponible", content, { societyName: params.societyName })
  );
}

// ============================================================
// DATAROOM — NOTIFICATION D'ACCÈS
// ============================================================

interface DataroomAccessEmailParams {
  to: string;
  dataroomName: string;
  viewerIp: string | null;
  viewerEmail: string | null;
  /** Adresse confirmée par code (mode « E-mail requis ») ; sinon déclarée par le visiteur. */
  viewerEmailVerified?: boolean;
  accessedAt: string;
  dataroomUrl: string;
}

export async function sendDataroomAccessEmail(params: DataroomAccessEmailParams): Promise<EmailResult> {
  const rows: Array<{ label: string; value: string; bold?: boolean; html?: boolean }> = [
    { label: "Date", value: params.accessedAt },
  ];
  if (params.viewerIp) rows.push({ label: "Adresse IP", value: params.viewerIp });
  if (params.viewerEmail) {
    rows.push({
      label: params.viewerEmailVerified ? "Email du visiteur (vérifié)" : "Email du visiteur (déclaré, non vérifié)",
      value: params.viewerEmail,
    });
  }

  const content = `
    ${heading("Accès à votre dataroom")}
    ${para(`Votre dataroom <strong>${esc(params.dataroomName)}</strong> vient d'être consultée.`)}
    ${infoTable(rows)}
    ${ctaButton("Voir la dataroom", params.dataroomUrl)}
    ${signature(APP_NAME)}
  `;

  return sendMail(
    params.to,
    `[Dataroom] Accès à "${params.dataroomName}"`,
    baseTemplate("Accès à votre dataroom", content)
  );
}

// ============================================================
// DATAROOM — RAPPORT DE CONSULTATION PROGRAMMÉ (A267)
// ============================================================

export interface DataroomReportEmailParams {
  to: string;
  societyId: string;
  societyName: string;
  dataroomName: string;
  frequencyLabel: string;
  /** Complément de « sur … » : « les 7 derniers jours », « le mois de novembre 2026 (du 1er au 30) » (A448). */
  periodLabel: string;
  stats: {
    totalAccesses: number;
    uniqueVisitors: number;
    accessesSince: number;
    visitorsSince: number;
  };
  documentCount: number;
  openQuestions: number;
  lastAccessedAt: string | null;
  recentAccesses: Array<{ date: string; visitor: string }>;
  dataroomUrl: string;
  /** Preuve d'envoi par dataroom, période et destinataire (A447). */
  proofContext?: EmailDeliveryProofContext;
  /** Clé d'idempotence stable par dataroom, période et destinataire (A447). */
  idempotencyKey?: string;
}

export async function sendDataroomReportEmail(params: DataroomReportEmailParams): Promise<EmailResult> {
  const recent = params.recentAccesses.length > 0
    ? infoTable(params.recentAccesses.map((a) => ({ label: a.date, value: a.visitor })))
    : para("Aucune consultation sur la période.");
  const content = `
    ${heading(`Rapport de consultation — ${params.frequencyLabel}`)}
    ${para("Bonjour,")}
    ${para(`Voici la consultation de la dataroom <strong>${esc(params.dataroomName)}</strong> (${esc(params.societyName)}) sur ${esc(params.periodLabel)}.`)}
    ${infoTable([
      { label: "Consultations sur la période", value: String(params.stats.accessesSince), bold: true },
      { label: "Visiteurs identifiés sur la période", value: String(params.stats.visitorsSince) },
      { label: "Consultations depuis l'ouverture", value: String(params.stats.totalAccesses) },
      { label: "Visiteurs identifiés depuis l'ouverture", value: String(params.stats.uniqueVisitors) },
      { label: "Dernière consultation", value: params.lastAccessedAt ?? "Aucune" },
      { label: "Documents partagés", value: String(params.documentCount) },
      { label: "Questions ouvertes", value: String(params.openQuestions) },
    ])}
    ${para("Dernières consultations de la période :")}
    ${recent}
    ${infoBox("Rapport envoyé automatiquement. Vous pouvez modifier ou désactiver cet envoi depuis la fiche de la dataroom, bloc <strong>Rapports programmés</strong>.", "info")}
    ${ctaButton("Voir la dataroom", params.dataroomUrl)}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `[${params.societyName}] ${params.dataroomName} — rapport de consultation`,
    baseTemplate("Rapport de consultation", content, { societyName: params.societyName }),
    undefined,
    undefined,
    undefined,
    params.proofContext,
    params.societyId,
    params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
  );
}

// ============================================================
// RELANCE FACTURE IMPAYÉE (CRON)
// ============================================================

interface InvoiceReminderEmailParams {
  reservation?: { proofId: string; context: EmailDeliveryProofContext };
  to: string;
  tenantName: string;
  invoiceNumber: string;
  amount: number;
  dueDate: string;
  societyName: string;
  bcc?: string | string[];
}

export async function sendInvoiceReminderEmail(params: InvoiceReminderEmailParams): Promise<EmailResult> {
  const content = `
    ${heading("Rappel — Facture en attente de règlement")}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para("Nous vous informons que la facture ci-dessous est en attente de règlement :")}
    ${infoTable([
      { label: "N° Facture", value: params.invoiceNumber },
      { label: "Échéance", value: params.dueDate },
      { label: "Montant dû", value: fmt(params.amount), bold: true },
    ])}
    ${para("Si vous avez déjà effectué ce paiement, merci de ne pas tenir compte de ce message.")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `Rappel — Facture ${params.invoiceNumber} — ${fmt(params.amount)}`,
    baseTemplate("Rappel — Facture impayée", content, { societyName: params.societyName, borderLeftColor: BRAND.deep }),
    undefined,
    undefined,
    params.bcc,
    params.reservation?.context,
    undefined,
    params.reservation ? {
      reservedProofId: params.reservation.proofId,
      idempotencyKey: `mygestia-proof-${params.reservation.proofId}`,
      keepProofPendingWhenUncertain: true,
    } : undefined
  );
}

// ============================================================
// BROUILLONS DE FACTURE PRÊTS (avis au gestionnaire)
// ============================================================

interface DraftsReadyEmailParams {
  to: string;
  recipientName?: string | null;
  societyName: string;
  societyId?: string | null; // Utilisé pour résoudre le sender vérifié
  drafts: Array<{
    invoiceNumber: string | null;
    tenantName: string;
    lotLabel: string;
    totalTTC: number;
    dueDate: Date;
    /** Brouillon rétroactif : échéance déjà passée à sa création (décision du 16/12/2026). */
    retroactive?: boolean;
  }>;
  /**
   * Périodes à générer à la main (décision du 16/12/2026) : « sans-appel » = période
   * sans appel de plus de 3 mois d'un bail sans pièce ; « partiel » = période dont
   * une partie seulement est couverte par une pièce existante.
   */
  gaps?: Array<{ tenantName: string; lotLabel: string; from: Date; to: Date; kind?: "sans-appel" | "partiel" }>;
  /** Reprise d'un courriel précédemment refusé : pas de « vient de générer ». */
  resend?: boolean;
  /**
   * Brouillons créés automatiquement puis supprimés par un gestionnaire (décision du
   * 16/12/2026, « Trace + avertissement ») : rubrique « À vérifier », une seule fois.
   */
  deleted?: Array<{ tenantName: string; lotLabel: string; from: Date; to: Date; deletedAt: Date }>;
  /** Clé d'idempotence Resend (société, jour, contenu, destinataire — relecture R16). */
  idempotencyKey?: string;
}

export async function sendDraftsReadyEmail(params: DraftsReadyEmailParams): Promise<EmailResult> {
  const count = params.drafts.length;
  const totalTTC = params.drafts.reduce((sum, d) => sum + d.totalTTC, 0);
  const rows = params.drafts
    .map(
      (d) => `
        <tr>
          <td style="padding:8px 12px;border-bottom:1px solid ${BRAND.border};font-size:13px;color:${BRAND.text};">${esc(d.tenantName)}</td>
          <td style="padding:8px 12px;border-bottom:1px solid ${BRAND.border};font-size:13px;color:${BRAND.text};">${esc(d.lotLabel)}</td>
          <td style="padding:8px 12px;border-bottom:1px solid ${BRAND.border};font-size:13px;color:${BRAND.text};text-align:right;">${d.dueDate.toLocaleDateString("fr-FR")}${d.retroactive ? `<br><span style="font-size:11px;color:${BRAND.muted};">déjà échu</span>` : ""}</td>
          <td style="padding:8px 12px;border-bottom:1px solid ${BRAND.border};font-size:13px;color:${BRAND.deep};text-align:right;font-weight:600;">${fmt(d.totalTTC)}</td>
        </tr>`
    )
    .join("");

  const greeting = params.recipientName ? `Bonjour <strong>${esc(params.recipientName)}</strong>,` : "Bonjour,";
  const url = `${SITE_URL}/facturation?tab=brouillons`;
  const retroactiveCount = params.drafts.filter((d) => d.retroactive).length;
  const gaps = params.gaps ?? [];
  const gapLine = (g: (typeof gaps)[number]) =>
    `${esc(g.tenantName)} (${esc(g.lotLabel)}) du ${g.from.toLocaleDateString("fr-FR")} au ${g.to.toLocaleDateString("fr-FR")}`;
  const gapsSansAppel = gaps.filter((g) => g.kind !== "partiel");
  const gapsPartiels = gaps.filter((g) => g.kind === "partiel");
  const gapsBlock = gaps.length > 0
    ? infoBox(
        `<strong>Périodes à générer à la main.</strong>${
          gapsSansAppel.length > 0
            ? ` Sans appel de loyer depuis plus de 3 mois : ${gapsSansAppel.map(gapLine).join(" ; ")}.`
            : ""
        }${
          gapsPartiels.length > 0
            ? ` Partiellement facturées (une pièce existante ne couvre qu'une partie de la période) : ${gapsPartiels.map(gapLine).join(" ; ")}.`
            : ""
        } Si elles doivent être facturées, utilisez « Générer les appels » ; sinon, marquez-les « facturée ailleurs ».`,
        "warning",
      )
    : "";

  const deleted = params.deleted ?? [];
  const deletedBlock = deleted.length > 0
    ? infoBox(
        `<strong>À vérifier.</strong> ${deleted
          .map((x) => `${esc(x.tenantName)} (${esc(x.lotLabel)}) : période du ${x.from.toLocaleDateString("fr-FR")} au ${x.to.toLocaleDateString("fr-FR")}, brouillon supprimé le ${x.deletedAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}`)
          .join(" ; ")}. Ces périodes ne seront plus créées automatiquement. Si l'appel est dû, générez-le depuis « Générer les appels » ; sinon, marquez la période « facturée ailleurs ».`,
        "warning",
      )
    : "";

  // Alerte seule (aucun brouillon) : périodes à générer à la main ou brouillons supprimés.
  if (count === 0) {
    const title = gaps.length > 0 && deleted.length === 0 ? "Appels de loyer à générer à la main" : "Appels de loyer à vérifier";
    const alertContent = `
    ${heading(title)}
    ${para(greeting)}
    ${para(`Des périodes de loyer de la société <strong>${esc(params.societyName)}</strong> n'ont pas été générées automatiquement et doivent être vérifiées.`)}
    ${gapsBlock}
    ${deletedBlock}
    ${ctaButton("Ouvrir la facturation", `${SITE_URL}/facturation`)}
    ${infoBox("Ce signalement n'est envoyé qu'une fois tant que la situation ne change pas.", "info")}
    ${signature(params.societyName)}
  `;
    return sendMail(
      params.to,
      `${title} — ${params.societyName}`,
      baseTemplate(title, alertContent, { societyName: params.societyName }),
      undefined,
      undefined,
      undefined,
      undefined,
      params.societyId ?? null,
      params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
    );
  }

  const content = `
    ${heading(`${count} brouillon${count > 1 ? "s" : ""} de facture prêt${count > 1 ? "s" : ""} à valider`)}
    ${para(greeting)}
    ${para(
      params.resend
        ? `<strong>${count} brouillon${count > 1 ? "s" : ""}</strong> d'appel de loyer de la société <strong>${esc(params.societyName)}</strong> ${count > 1 ? "attendent" : "attend"} votre validation. Le courriel précédent n'a pas pu être envoyé.`
        : `Le système vient de générer <strong>${count} brouillon${count > 1 ? "s" : ""}</strong> d'appel de loyer pour la société <strong>${esc(params.societyName)}</strong>.${retroactiveCount === 0 ? " Les échéances arrivent dans les 15 prochains jours." : retroactiveCount === count ? "" : " Les autres échéances arrivent dans les 15 prochains jours."}`
    )}
    ${retroactiveCount > 0 ? infoBox(`${retroactiveCount} brouillon${retroactiveCount > 1 ? "s sont déjà échus" : " est déjà échu"} : ${retroactiveCount > 1 ? "leur" : "son"} échéance d'origine est déjà passée et elle est conservée (période sans appel de loyer, par exemple un bail saisi après sa date de début). Une fois ${retroactiveCount > 1 ? "envoyés, ils seront relancés" : "envoyé, il sera relancé"} selon votre scénario de relance habituel, dont les premiers délais peuvent déjà être écoulés. Vérifiez-${retroactiveCount > 1 ? "les" : "le"} avant de valider.`, "warning") : ""}
    ${gapsBlock}
    ${deletedBlock}
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border:1px solid ${BRAND.border};border-radius:8px;margin:16px 0;overflow:hidden;">
      <thead>
        <tr style="background:${BRAND.bg};">
          <th style="padding:8px 12px;text-align:left;font-size:12px;color:${BRAND.muted};font-weight:600;">Locataire</th>
          <th style="padding:8px 12px;text-align:left;font-size:12px;color:${BRAND.muted};font-weight:600;">Lot</th>
          <th style="padding:8px 12px;text-align:right;font-size:12px;color:${BRAND.muted};font-weight:600;">Échéance</th>
          <th style="padding:8px 12px;text-align:right;font-size:12px;color:${BRAND.muted};font-weight:600;">Montant TTC</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr style="background:${BRAND.bg};">
          <td colspan="3" style="padding:10px 12px;font-size:13px;color:${BRAND.deep};font-weight:600;">Total</td>
          <td style="padding:10px 12px;text-align:right;font-size:13px;color:${BRAND.deep};font-weight:700;">${fmt(totalTTC)}</td>
        </tr>
      </tfoot>
    </table>
    ${para("Chaque brouillon reste modifiable. Le loyer n'est facturé au locataire qu'après validation puis envoi.")}
    ${ctaButton("Vérifier et valider les brouillons", url)}
    ${infoBox("Cet email est envoyé automatiquement chaque matin dès qu'un brouillon est créé. Vous pouvez désactiver cette notification depuis vos préférences.", "info")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `${count} brouillon${count > 1 ? "s" : ""} à valider — ${params.societyName}`,
    baseTemplate("Brouillons prêts", content, { societyName: params.societyName }),
    undefined,
    undefined,
    undefined,
    undefined,
    params.societyId ?? null,
    params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
  );
}

// ============================================================
// DIGEST QUOTIDIEN (récap matinal multi-sociétés)
// ============================================================

interface DigestSocietyBlockParams {
  societyId: string;
  societyName: string;
  drafts: number;
  overdueInvoices: { count: number; totalRemaining: number };
  pendingRevisions: number;
  /** Suivi de l'indexation (optionnel : absent des anciens appelants) */
  revisionChecks?: {
    /** Baux à signaler : nouveaux / modifiés, ou tous le jour du rappel */
    blocked: number;
    integrityIssues: number;
    blockedTotal?: number;
    integrityTotal?: number;
    weeklyReminder?: boolean;
  };
  leasesEndingSoon: number;
  documentsExpiringSoon: number;
  emailDeliveryIssues: number;
}

interface DailyDigestEmailParams {
  to: string;
  recipientName: string | null;
  societies: DigestSocietyBlockParams[];
  totals: {
    drafts: number;
    overdueInvoices: number;
    overdueRemaining: number;
    pendingRevisions: number;
    revisionChecksBlocked?: number;
    revisionIntegrityIssues?: number;
    leasesEndingSoon: number;
    documentsExpiringSoon: number;
    emailDeliveryIssues: number;
    grandTotal: number;
  };
  date: Date;
  /** Résumé hebdomadaire (décision du 16/12/2026) : titre, objet et mention adaptés. */
  frequency?: "daily" | "weekly";
  /** Preuve d'envoi (résumé hebdomadaire : une par utilisateur et par semaine). */
  proofContext?: EmailDeliveryProofContext;
}

function digestKpiCell(label: string, value: string, href: string): string {
  return `
    <td style="padding:12px;background:${BRAND.bg};border-radius:6px;text-align:center;vertical-align:top;">
      <a href="${esc(href)}" style="text-decoration:none;color:${BRAND.deep};">
        <div style="font-size:22px;font-weight:700;line-height:1.1;">${esc(value)}</div>
        <div style="font-size:11px;color:${BRAND.muted};margin-top:4px;">${esc(label)}</div>
      </a>
    </td>`;
}

function digestSocietyBlock(s: DigestSocietyBlockParams): string {
  const rows: string[] = [];
  if (s.drafts > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">📄 <strong>${s.drafts}</strong> brouillon${s.drafts > 1 ? "s" : ""} à valider</li>`
    );
  }
  if (s.overdueInvoices.count > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">🔴 <strong>${s.overdueInvoices.count}</strong> facture${s.overdueInvoices.count > 1 ? "s" : ""} impayée${s.overdueInvoices.count > 1 ? "s" : ""} — ${fmt(s.overdueInvoices.totalRemaining)} restant dû</li>`
    );
  }
  if (s.pendingRevisions > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">📈 <strong>${s.pendingRevisions}</strong> révision${s.pendingRevisions > 1 ? "s" : ""} de loyer à valider</li>`
    );
  }
  // Seuls les motifs nouveaux ou modifiés depuis le dernier digest sont
  // signalés ; le lundi, rappel de tous les motifs persistants.
  const reminder = s.revisionChecks?.weeklyReminder === true;
  const checkNote = (reported: number, total: number | undefined, base: string): string => {
    if (reminder) return `${base}, rappel hebdomadaire`;
    const others = (total ?? reported) - reported;
    return others > 0 ? `${base}, nouveau ou modifié — ${others} autre${others > 1 ? "s" : ""} déjà signalé${others > 1 ? "s" : ""}` : `${base}, nouveau ou modifié`;
  };
  const revisionBlocked = s.revisionChecks?.blocked ?? 0;
  if (revisionBlocked > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">⛔ <a href="${SITE_URL}/baux/revisions?filtre=bloquees" style="color:${BRAND.text};"><strong>${revisionBlocked}</strong> ${revisionBlocked > 1 ? "baux" : "bail"} dont la révision est bloquée</a> (${checkNote(revisionBlocked, s.revisionChecks?.blockedTotal, "dernier contrôle")})</li>`
    );
  }
  const revisionIntegrity = s.revisionChecks?.integrityIssues ?? 0;
  if (revisionIntegrity > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">🧮 <a href="${SITE_URL}/baux/revisions?filtre=anomalies" style="color:${BRAND.text};"><strong>${revisionIntegrity}</strong> ${revisionIntegrity > 1 ? "baux" : "bail"} avec anomalie d'indexation</a> (${checkNote(revisionIntegrity, s.revisionChecks?.integrityTotal, "contrôle de cohérence")})</li>`
    );
  }
  if (s.leasesEndingSoon > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">⏳ <strong>${s.leasesEndingSoon}</strong> ${s.leasesEndingSoon > 1 ? "baux" : "bail"} à échéance sous 30 j</li>`
    );
  }
  if (s.documentsExpiringSoon > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">📁 <strong>${s.documentsExpiringSoon}</strong> document${s.documentsExpiringSoon > 1 ? "s" : ""} expirant sous 30 j</li>`
    );
  }
  if (s.emailDeliveryIssues > 0) {
    rows.push(
      `<li style="margin:2px 0;color:${BRAND.text};font-size:13px;">✉️ <strong>${s.emailDeliveryIssues}</strong> email${s.emailDeliveryIssues > 1 ? "s" : ""} en échec de livraison (24 h)</li>`
    );
  }
  if (rows.length === 0) return "";

  return `
    <div style="margin:16px 0;padding:12px 16px;border-left:3px solid ${BRAND.cyan};background:${BRAND.bg};border-radius:0 6px 6px 0;">
      <p style="margin:0 0 8px;font-weight:600;color:${BRAND.deep};font-size:14px;">${esc(s.societyName)}</p>
      <ul style="margin:0;padding-left:0;list-style:none;">
        ${rows.join("")}
      </ul>
    </div>`;
}

export async function sendDailyDigestEmail(params: DailyDigestEmailParams): Promise<EmailResult> {
  if (params.totals.grandTotal === 0) {
    return { success: true }; // Silence : rien à signaler = pas d'email
  }

  const greeting = params.recipientName ? `Bonjour <strong>${esc(params.recipientName)}</strong>,` : "Bonjour,";
  const dateLabel = params.date.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  const societyBlocks = params.societies
    .filter((s) =>
      s.drafts +
        s.overdueInvoices.count +
        s.pendingRevisions +
        (s.revisionChecks?.blocked ?? 0) +
        (s.revisionChecks?.integrityIssues ?? 0) +
        s.leasesEndingSoon +
        s.documentsExpiringSoon +
        s.emailDeliveryIssues >
      0
    )
    .map(digestSocietyBlock)
    .join("");

  // Ligne KPIs (grille 3 colonnes)
  const kpisRow1 = `
    <table width="100%" cellpadding="0" cellspacing="8" role="presentation" style="margin:16px 0;">
      <tr>
        ${digestKpiCell("Brouillons à valider", String(params.totals.drafts), `${SITE_URL}/facturation?tab=brouillons`)}
        ${digestKpiCell("Impayés (nb)", String(params.totals.overdueInvoices), `${SITE_URL}/facturation?tab=relances`)}
        ${digestKpiCell("Restant dû", fmt(params.totals.overdueRemaining), `${SITE_URL}/facturation?tab=relances`)}
      </tr>
    </table>`;

  const kpisRow2 = `
    <table width="100%" cellpadding="0" cellspacing="8" role="presentation" style="margin:16px 0;">
      <tr>
        ${digestKpiCell("Révisions à valider", String(params.totals.pendingRevisions), `${SITE_URL}/baux/revisions`)}
        ${digestKpiCell("Baux < 30 j", String(params.totals.leasesEndingSoon), `${SITE_URL}/baux`)}
        ${digestKpiCell("Docs à renouveler", String(params.totals.documentsExpiringSoon), `${SITE_URL}/documents`)}
      </tr>
    </table>`;

  const failureAlert = params.totals.emailDeliveryIssues > 0
    ? infoBox(
        `<strong>${params.totals.emailDeliveryIssues}</strong> email${params.totals.emailDeliveryIssues > 1 ? "s" : ""} n'${params.totals.emailDeliveryIssues > 1 ? "ont" : "a"} pas pu être livré${params.totals.emailDeliveryIssues > 1 ? "s" : ""}. Vérifiez les adresses destinataires. <a href="${SITE_URL}/documents/preuves-envoi?status=${DELIVERY_FAILURE_STATUSES.join(",")}" style="color:${BRAND.deep};">Voir les preuves en échec →</a>`,
        "warning"
      )
    : "";

  const weekly = params.frequency === "weekly";
  const content = `
    ${heading(weekly ? `Votre récap de la semaine du ${dateLabel}` : `Votre récap du ${dateLabel}`)}
    ${para(greeting)}
    ${para(`<strong>${params.totals.grandTotal}</strong> action${params.totals.grandTotal > 1 ? "s" : ""} à traiter ${weekly ? "cette semaine" : "aujourd'hui"} sur ${params.societies.length} société${params.societies.length > 1 ? "s" : ""}.`)}
    ${kpisRow1}
    ${kpisRow2}
    ${failureAlert}
    ${societyBlocks}
    ${para(weekly ? "Bonne semaine !" : "Bonne journée !", { muted: true, small: true })}
    <p style="margin:12px 0 0;font-size:11px;color:${BRAND.muted};line-height:1.5;">
      Cet email est envoyé ${weekly ? "chaque lundi" : "chaque matin"} en tant que récapitulatif consolidé. Vous pouvez en changer la fréquence ou le désactiver dans vos <a href="${SITE_URL}/notifications/preferences" style="color:${BRAND.muted};">préférences de notification</a>.
    </p>
  `;

  const count = `${params.totals.grandTotal} action${params.totals.grandTotal > 1 ? "s" : ""}`;
  return sendMail(
    params.to,
    weekly ? `MyGestia — ${count} à traiter cette semaine` : `MyGestia — ${count} à traiter ce ${dateLabel.split(" ")[0]}`,
    baseTemplate(weekly ? "Récap hebdomadaire" : "Récap quotidien", content),
    undefined,
    undefined,
    undefined,
    params.proofContext,
  );
}

// ============================================================
// RAPPORT CONSOLIDÉ PLANIFIÉ
// ============================================================

interface ConsolidatedReportEmailParams {
  to: string;
  scheduleName: string;
  frequencyLabel: string;
  reportLabels: string[];
  /** Sections dont la génération a échoué : signalées explicitement (A71, 17/12/2026). */
  failedReportLabels?: string[];
  societyName: string;
  attachment: { filename: string; content: Buffer };
  /**
   * Preuve d'envoi (A362, 16/12/2026) : créée avant l'appel à la messagerie, elle
   * sert de suivi par destinataire et par période des rapports programmés.
   */
  proofContext?: EmailDeliveryProofContext;
  /** Clé d'idempotence stable par planification, période et destinataire (A362). */
  idempotencyKey?: string;
}

export async function sendConsolidatedReportEmail(params: ConsolidatedReportEmailParams): Promise<EmailResult> {
  const reportList = params.reportLabels.map((r) => `<li style="margin:4px 0;color:${BRAND.text};">${esc(r)}</li>`).join("");

  const content = `
    ${heading(`Rapport consolidé — ${params.frequencyLabel}`)}
    ${para(`Bonjour,`)}
    ${para(`Veuillez trouver ci-joint le rapport consolidé <strong>${esc(params.scheduleName)}</strong> pour la société <strong>${esc(params.societyName)}</strong>.`)}
    ${para("Ce rapport inclut les sections suivantes :")}
    <ul style="margin:0 0 16px;padding-left:24px;font-size:14px;">
      ${reportList}
    </ul>
    ${(params.failedReportLabels ?? []).length > 0
      ? infoBox((params.failedReportLabels ?? []).map((label) => `La section <strong>${esc(label)}</strong> n'a pas pu être générée et ne figure pas dans le rapport.`).join("<br />"), "warning")
      : ""}
    ${infoBox("Ce rapport a été généré automatiquement selon votre planification. Vous pouvez modifier ou désactiver cet envoi depuis l'onglet <strong>Rapports > Planification</strong> de votre espace.", "info")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `${params.scheduleName} — ${params.societyName}`,
    baseTemplate("Rapport consolidé", content, { societyName: params.societyName }),
    [params.attachment],
    undefined,
    undefined,
    params.proofContext,
    undefined,
    params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
  );
}

// ============================================================
// REINITIALISATION MOT DE PASSE
// ============================================================

export async function sendPasswordResetEmail(params: {
  to: string;
  name: string;
  resetUrl: string;
}): Promise<EmailResult> {
  const content = `
    ${heading("Réinitialisation de votre mot de passe")}
    ${para(`Bonjour <strong>${esc(params.name)}</strong>,`)}
    ${para("Vous avez demandé la réinitialisation de votre mot de passe. Cliquez sur le bouton ci-dessous pour en définir un nouveau.")}
    ${ctaButton("Réinitialiser mon mot de passe", params.resetUrl)}
    ${infoBox("Ce lien est valable <strong>1 heure</strong>. Si vous n'avez pas demandé cette réinitialisation, ignorez simplement cet email.", "warning")}
    ${para(`Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :<br/><a href="${esc(params.resetUrl)}" style="color:${BRAND.blue};word-break:break-all;">${esc(params.resetUrl)}</a>`, { muted: true, small: true })}
  `;

  return sendMail(
    params.to,
    `Réinitialisation de votre mot de passe — ${APP_NAME}`,
    baseTemplate("Réinitialisation de votre mot de passe", content)
  );
}

// ============================================================
// COURRIER TYPE
// ============================================================

interface SendLetterEmailParams {
  to: string;
  tenantName: string;
  subject: string;
  societyName: string;
  attachment: { filename: string; content: Buffer };
  proofContext?: EmailDeliveryProofContext;
}

export async function sendLetterEmail(params: SendLetterEmailParams): Promise<EmailResult> {
  const content = `
    ${heading(params.subject)}
    ${para(`Bonjour <strong>${esc(params.tenantName)}</strong>,`)}
    ${para(`Veuillez trouver ci-joint un courrier de la part de <strong>${esc(params.societyName)}</strong>.`)}
    ${para(`Objet : <strong>${esc(params.subject)}</strong>`)}
    ${infoBox("Ce courrier est également disponible en pièce jointe au format PDF.", "info")}
    ${signature(params.societyName)}
  `;

  return sendMail(
    params.to,
    `${params.subject} — ${params.societyName}`,
    baseTemplate(params.subject, content, { societyName: params.societyName }),
    [params.attachment],
    undefined,
    undefined,
    params.proofContext
  );
}

// ============================================================
// EMAIL DE BIENVENUE — ESSAI GRATUIT
// ============================================================

/**
 * Envoyé à l'activation du compte lors de l'inscription publique.
 * Présente les 3 premières étapes à effectuer pour bien démarrer.
 */
export async function sendWelcomeTrialEmail(
  to: string,
  firstName: string,
  planName: string
): Promise<EmailResult> {
  const title = `Bienvenue sur ${APP_NAME} — votre essai commence maintenant`;

  const steps = [
    {
      num: "1",
      title: "Ajoutez votre premier immeuble",
      desc: "Renseignez l'adresse, le type de bien et les caractéristiques. Vos lots se créent ensuite en quelques clics.",
    },
    {
      num: "2",
      title: "Créez un bail et invitez un locataire",
      desc: "Définissez le loyer, les charges, la date d'entrée. Le locataire reçoit automatiquement ses accès au portail.",
    },
    {
      num: "3",
      title: "Connectez votre compte bancaire",
      desc: "Synchronisation PSD2 sécurisée. Rapprochez vos loyers encaissés en un clic, sans ressaisie.",
    },
  ];

  const stepsHtml = steps
    .map(
      (s) => `
    <tr>
      <td style="padding:16px 0;border-bottom:1px solid ${BRAND.border};vertical-align:top;">
        <table cellpadding="0" cellspacing="0" role="presentation" style="width:100%;">
          <tr>
            <td style="vertical-align:top;padding-right:16px;width:36px;">
              <div style="width:32px;height:32px;border-radius:50%;background:${BRAND.gradient};display:flex;align-items:center;justify-content:center;text-align:center;line-height:32px;">
                <span style="color:#fff;font-size:13px;font-weight:700;">${s.num}</span>
              </div>
            </td>
            <td style="vertical-align:top;">
              <p style="margin:0 0 4px;font-size:14px;font-weight:700;color:${BRAND.deep};">${s.title}</p>
              <p style="margin:0;font-size:13px;color:${BRAND.muted};line-height:1.6;">${s.desc}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>`
    )
    .join("");

  const content = `
    ${heading(`Bienvenue, ${firstName} !`)}
    ${para(`Votre compte <strong>${APP_NAME}</strong> est activé sur le plan <strong>${esc(planName)}</strong>. Vous disposez de <strong>14 jours d'essai gratuit</strong> — sans carte bancaire.`)}

    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin:24px 0 8px;">
      <tr>
        <td style="font-size:13px;font-weight:700;color:${BRAND.deep};text-transform:uppercase;letter-spacing:0.06em;padding-bottom:8px;">
          Vos 3 premières étapes
        </td>
      </tr>
      ${stepsHtml}
    </table>

    ${ctaButton("Accéder à mon espace", `${SITE_URL}/login`)}

    ${infoBox(
      `Des questions ? Notre équipe est disponible à <a href="mailto:contact@mygestia.immo" style="color:${BRAND.blue};">contact@mygestia.immo</a> ou directement depuis l'assistant IA intégré à votre espace.`,
      "info"
    )}

    ${signature(APP_NAME)}
  `;

  return sendMail(to, title, baseTemplate(title, content));
}


// ============================================================
// NOTIFICATIONS TICKETS
// ============================================================

interface TicketReplyEmailParams {
  to: string;
  tenantName: string;
  ticketNumber: string;
  ticketSubject: string;
  ticketId: string;
  managerName: string;
}

export async function sendTicketReplyToTenantEmail(params: TicketReplyEmailParams): Promise<EmailResult> {
  const { to, tenantName, ticketNumber, ticketSubject, ticketId, managerName } = params;
  const title = `Reponse a votre demande — ${ticketNumber}`;
  const content = `
    ${heading("Votre gestionnaire a repondu")}
    ${para(`Bonjour <strong>${esc(tenantName)}</strong>,`)}
    ${para(`<strong>${esc(managerName)}</strong> a repondu a votre demande <strong>${esc(ticketNumber)}</strong> : &laquo;&nbsp;${esc(ticketSubject)}&nbsp;&raquo;.`)}
    ${infoTable([
      { label: "Reference", value: ticketNumber },
      { label: "Sujet", value: ticketSubject },
    ])}
    ${ctaButton("Voir la reponse", `${SITE_URL}/portal/tickets/${ticketId}`)}
    ${para("Si ce ticket est resolu, vous pouvez le clore depuis votre espace locataire.", { muted: true, small: true })}
    ${signature(APP_NAME)}
  `;
  return sendMail(to, title, baseTemplate(title, content));
}

interface NewTicketEmailParams {
  to: string;
  managerName: string;
  tenantName: string;
  ticketNumber: string;
  ticketSubject: string;
  category: string;
  ticketId: string;
  societyName: string;
}

export async function sendNewTicketEmail(params: NewTicketEmailParams): Promise<EmailResult> {
  const { to, managerName, tenantName, ticketNumber, ticketSubject, category, ticketId, societyName } = params;
  const title = `Nouvelle demande locataire — ${ticketNumber}`;
  const content = `
    ${heading("Nouvelle demande")}
    ${para(`Bonjour <strong>${esc(managerName)}</strong>,`)}
    ${para(`Le locataire <strong>${esc(tenantName)}</strong> a ouvert une nouvelle demande.`)}
    ${infoTable([
      { label: "N° Ticket", value: ticketNumber, bold: true },
      { label: "Sujet", value: ticketSubject },
      { label: "Catégorie", value: category },
      { label: "Société", value: societyName },
    ])}
    ${ctaButton("Voir la demande", `${SITE_URL}/tickets/${ticketId}`)}
    ${signature(APP_NAME)}
  `;
  return sendMail(to, title, baseTemplate(title, content, { societyName }));
}

// ============================================================
// ASSURANCE — EXPIRATION
// ============================================================

interface InsuranceExpiryEmailParams {
  to: string;
  tenantName: string;
  societyName: string;
  expiresAt: Date;
  portalUrl: string;
  daysLeft: number;
}

export async function sendInsuranceExpiryEmail(params: InsuranceExpiryEmailParams): Promise<EmailResult> {
  const { to, tenantName, societyName, expiresAt, portalUrl, daysLeft } = params;
  const isExpired = daysLeft <= 0;
  const expiryDateStr = expiresAt.toLocaleDateString("fr-FR");

  const title = isExpired
    ? "Attestation d'assurance expiree — Action requise"
    : `Votre attestation d'assurance expire dans ${daysLeft} jour${daysLeft > 1 ? "s" : ""}`;

  const alertText = isExpired
    ? `Votre attestation d'assurance a <strong>expire le ${esc(expiryDateStr)}</strong>. Vous devez deposer un nouveau document des que possible.`
    : `Votre attestation d'assurance arrive a expiration le <strong>${esc(expiryDateStr)}</strong> (dans ${daysLeft} jour${daysLeft > 1 ? "s" : ""}). Pensez a la renouveler et a deposer votre nouvelle attestation.`;

  const content = `
    ${heading(isExpired ? "Attestation d'assurance expiree" : "Renouvellement d'assurance")}
    ${para(`Bonjour <strong>${esc(tenantName)}</strong>,`)}
    ${para(alertText)}
    ${infoBox(
      "Conformement a votre bail, une attestation d'assurance en cours de validite est obligatoire.",
      isExpired ? "warning" : "info"
    )}
    ${ctaButton("Deposer mon attestation", `${portalUrl}/portal/assurance`)}
    ${signature(societyName)}
  `;
  return sendMail(to, title, baseTemplate(title, content, { societyName, borderLeftColor: isExpired ? "#DC2626" : "#F59E0B" }));
}

// ============================================================
// DÉCOMPTE ANNUEL DE CHARGES (portail bailleur)
// ============================================================

interface ChargeStatementEmailParams {
  to: string;
  tenantName: string;
  societyName: string;
  fiscalYear: number;
  balance: number;
  pdfBuffer: Buffer;
  proofContext?: EmailDeliveryProofContext;
  /** Tags Resend (identifiant de la preuve du décompte, A230). */
  tags?: Array<{ name: string; value: string }>;
}

export async function sendChargeStatementEmail(params: ChargeStatementEmailParams): Promise<EmailResult> {
  const { to, tenantName, societyName, fiscalYear, balance, pdfBuffer } = params;
  const isDebt = balance > 0;
  const balanceLabel = isDebt ? "Complément calculé" : "Solde en votre faveur";
  const balanceColor = isDebt ? "#DC2626" : "#059669";

  const content = `
    ${heading(`Décompte de charges ${fiscalYear}`)}
    ${para(`Bonjour <strong>${esc(tenantName)}</strong>,`)}
    ${para(`Votre décompte annuel de charges pour l'exercice <strong>${fiscalYear}</strong> est disponible en pièce jointe.`)}
    ${infoTable([
      { label: "Exercice", value: String(fiscalYear) },
      { label: "Solde", value: `<span style="color:${balanceColor};font-weight:700;">${isDebt ? "+" : ""}${new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(Math.abs(balance))}</span>`, bold: true, html: true },
      { label: "Statut", value: balance === 0 ? "Solde nul" : balanceLabel },
    ])}
    ${infoBox("Le détail des charges récupérables et des provisions appelées figure dans le document joint. Ce solde est indiqué avant TVA éventuelle et ne vaut pas demande de paiement.", "info")}
    ${signature(societyName)}
  `;

  const subject = `Décompte annuel de charges ${fiscalYear} — ${tenantName}`;
  return sendMail(
    to,
    subject,
    baseTemplate(subject, content, { societyName }),
    [{ filename: `decompte-charges-${fiscalYear}.pdf`, content: pdfBuffer }],
    undefined,
    undefined,
    params.proofContext,
    undefined,
    params.tags?.length ? { tags: params.tags } : undefined
  );
}
