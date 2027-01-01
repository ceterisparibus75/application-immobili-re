"use server";
import { finishPA, reservePA, VERIFY_PA } from "@/lib/pa-attempt";
import { rentalLocation } from "@/lib/rental-location";
import { emissionClearance, HOLD } from "@/lib/invoice-clearance";
import { BANK_TEXT_ERROR, unsafeInvoiceText } from "@/lib/bank-coordinates-detection";


/**
 * Server Actions — Facturation Électronique
 *
 * Deux systèmes gérés :
 *
 * ① Chorus Pro (B2G) — facturation vers les entités publiques
 *    Via PISTE OAuth2 + compte technique Chorus Pro
 *    → submitInvoiceToChorusPro, checkChorusProStatus
 *
 * ② Plateforme Agréée PA (B2B) — réforme sept. 2026, norme XP Z12-013
 *    Via auth propre à la PA (OAuth2 ou API key), sans PISTE
 *    → syncReceivedInvoices, submitInvoice, acknowledgeInvoice, refuseInvoice,
 *       markInvoiceInPayment, lookupDirectory, registerSocietyInPPF
 */

import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { getPAClient, PAClientError, isEInvoicingConfigured, type StatusUpdate } from "@/lib/pa-client";
import { getSocietyAccessToken, disconnectSocietyFromSuperPDP } from "@/lib/pa-oauth";
import { generateFacturXml, InvoiceDataError } from "@/lib/einvoice-generator";
import { buildEInvoiceExtras, eInvoiceSubmissionBlocker } from "@/lib/einvoicing-data";
import {
  getChorusProClient,
  ChorusProError,
  isChorusProConfigured,
} from "@/lib/chorus-pro-client";
import { env } from "@/lib/env";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { syncReceivedInvoicesForSociety } from "@/lib/einvoicing-sync";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

// ---------------------------------------------------------------------------
// Guards de configuration
// ---------------------------------------------------------------------------

function requireEInvoicing(): ActionResult<never> | null {
  if (!isEInvoicingConfigured()) {
    return {
      success: false,
      error:
        "La facturation électronique B2B n'est pas configurée. Vérifiez PA_API_BASE_URL et les credentials PA.",
    };
  }
  return null;
}

function requireChorusPro(): ActionResult<never> | null {
  if (!isChorusProConfigured()) {
    return {
      success: false,
      error:
        "Chorus Pro n'est pas configuré. Vérifiez PISTE_CLIENT_ID, CHORUS_PRO_TECH_ACCOUNT et CHORUS_PRO_TECH_PASSWORD.",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Connexion / déconnexion SUPER PDP (OAuth 2.1 par société)
// ---------------------------------------------------------------------------

/**
 * Révoque les tokens OAuth 2.1 SUPER PDP d'une société et les supprime de la DB.
 * L'utilisateur devra relancer le flow d'autorisation pour se reconnecter.
 */
export async function disconnectFromSuperPDP(societyId: string): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "write" });
    await disconnectSocietyFromSuperPDP(societyId);
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: societyId,
      details: { event: "superpdp_disconnected" },
    });
    revalidatePath("/parametres/facturation");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[disconnectFromSuperPDP]", error);
    return { success: false, error: "Erreur lors de la déconnexion" };
  }
}

// ---------------------------------------------------------------------------
// Synchronisation des factures reçues (polling)
// ---------------------------------------------------------------------------

/**
 * Synchronise les factures électroniques reçues depuis la PA partenaire.
 * Crée ou met à jour les SupplierInvoice correspondantes.
 * Appelé par le cron /api/cron/sync-einvoices (toutes les heures) et depuis l'UI.
 */
export async function syncReceivedInvoices(
  societyId: string
): Promise<ActionResult<{ created: number; updated: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const guard = requireEInvoicing();
    if (guard) return guard as ActionResult<{ created: number; updated: number }>;

    const society = await prisma.society.findFirst({
      where: { id: societyId },
      select: { siret: true, ppfRegisteredAt: true },
    });
    if (!society?.siret)
      return { success: false, error: "Le SIRET de la société est requis pour la facturation électronique." };
    if (!society.ppfRegisteredAt)
      return { success: false, error: "La société n'est pas encore inscrite à l'Annuaire PPF." };

    return await syncReceivedInvoicesForSociety(societyId, society.siret, context.userId);
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[syncReceivedInvoices]", error);
    return { success: false, error: "Erreur lors de la synchronisation" };
  }
}

// ---------------------------------------------------------------------------
// Émettre une facture vers un destinataire B2B
// ---------------------------------------------------------------------------

/**
 * Soumet une facture client (Invoice) vers la PA : routage B2B vers le destinataire,
 * ou, pour un locataire particulier, e-reporting B2C (note BAR = B2C, sans acheminement).
 * Génère le XML CII (Factur-X, EN 16931) et le dépose sur la PA.
 * Refusée pour une quittance, un dépôt de garantie, une personne morale sans SIREN
 * ou une facture entièrement exonérée (hors champ, art. 261 D et 290 du CGI).
 */
export async function submitInvoice(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ flowId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const guard = requireEInvoicing();
    if (guard) return guard as ActionResult<{ flowId: string }>;

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      include: {
        society: true,
        tenant: true,
        lines: true,
        payments: { orderBy: { paidAt: "asc" }, select: { paidAt:true, amount:true } },
        lease: { include: { lot: { include: { building: true } }, leaseLots: { select: { lot: { select: { buildingId: true } } } } } },
        creditNoteFor: { select: { invoiceNumber: true, issueDate: true, tenantId:true, societyId:true, leaseId:true, buildingId:true, invoiceType:true } },
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (unsafeInvoiceText(invoice)) return { success: false, error: BANK_TEXT_ERROR };
    if (invoice.status === "ANNULEE") return { success: false, error: VERIFY_PA };
    if (invoice.status === "BROUILLON" || !invoice.invoiceNumber) return { success: false, error: "Impossible de soumettre un brouillon non validé" };

    const soc = invoice.society;
    if (!soc?.siret) return { success: false, error: "SIRET de la société requis" };

    const extras = buildEInvoiceExtras(invoice);
    const buyerSiren = extras.buyer?.siren ?? null;
    const blocker = eInvoiceSubmissionBlocker({
      invoiceType: invoice.invoiceType,
      vatRegime: soc.vatRegime,
      leaseType: extras.leaseType,
      buyerSiren,
      privateIndividual: extras.buyer?.privateIndividual ?? false,
      lines: invoice.lines,
      hasOriginInvoice: !!extras.precedingInvoice,
      hasPeriod: !!(invoice.periodStart || invoice.periodEnd),
    });
    if (blocker) return { success: false, error: blocker };
    const clearance = await emissionClearance(societyId, invoiceId, undefined, invoice);
    if (!clearance) return { success:false, error:HOLD };


    const tenantSiret =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? invoice.tenant.siret ?? undefined
        : invoice.tenant.autoEntrepreneurSiret ?? undefined;
    const tenantName =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? (invoice.tenant.companyName ?? "---")
        : `${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "---";
    const tenantAddress =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? invoice.tenant.companyAddress
        : invoice.tenant.personalAddress;

    // Transmettre le XML CII du profil EN 16931.
    const xmlString = await generateFacturXml({
      verifiedServiceLocation: rentalLocation(invoice),
      reviewedPayment: clearance.mode,
      invoiceNumber: invoice.invoiceNumber,
      invoiceType: invoice.invoiceType,
      issueDate: invoice.issueDate.toISOString(),
      dueDate: invoice.dueDate.toISOString(),
      periodStart: invoice.periodStart?.toISOString() ?? null,
      periodEnd: invoice.periodEnd?.toISOString() ?? null,
      totalHT: invoice.totalHT,
      totalVAT: invoice.totalVAT,
      totalTTC: invoice.totalTTC,
      previousBalance: 0,
      isAvoir: invoice.invoiceType === "AVOIR",
      society: {
        name: soc.name,
        addressLine1: soc.addressLine1,
        postalCode: soc.postalCode,
        city: soc.city,
        country: soc.country,
        vatNumber: soc.vatNumber,
        vatRegime: soc.vatRegime,
        email: soc.email ?? null,
        siret: soc.siret,
      },
      tenant: { name: tenantName, address: tenantAddress ?? null },
      lines: invoice.lines.map((l) => ({
        label: l.label,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        totalHT: l.totalHT,
        vatRate: l.vatRate,
        totalTTC: l.totalTTC,
      })),
      payments: invoice.payments.map(p=>({paidAt:p.paidAt.toISOString(), amount:p.amount})),
      note: invoice.note ?? null,
      ...extras,
    });
    const xmlBuffer = Buffer.from(xmlString, "utf-8");

    // Récupérer le token OAuth 2.1 par société (Authorization Code flow — SUPER PDP)
    // Fallback transparent sur Client Credentials si la société n'a pas encore connecté son compte.
    const societyToken = await getSocietyAccessToken(societyId);

    const pa = getPAClient()!;
    if (!await emissionClearance(societyId,invoiceId,clearance.version)) return { success:false, error:HOLD };
    if (invoice.einvoiceXmlUrl != null && !invoice.einvoiceXmlUrl.startsWith("invoices/")) {
      return { success: false, error: VERIFY_PA };
    }
    const ticket = await reservePA(societyId, invoiceId, invoice.invoiceNumber, context.userId, "PA");
    if (!ticket) return { success: false, error: VERIFY_PA };
    const result = await pa.submitInvoice(
      xmlBuffer,
      {
        invoiceNumber: invoice.invoiceNumber,
        issueDate: invoice.issueDate.toISOString().split("T")[0],
        seller: {
          siren: soc.siret.slice(0, 9),
          siret: soc.siret,
          name: soc.name,
          ...(soc.vatNumber ? { vatNumber: soc.vatNumber } : {}),
        },
        buyer: {
          siren: buyerSiren ?? "", // particulier (B2C) : pas de SIREN
          siret: tenantSiret,
          name: tenantName,
          ...(invoice.tenant.vatNumber ? { vatNumber: invoice.tenant.vatNumber } : {}),
        },
        ...(extras.buyer?.privateIndividual ? { processingRule: "B2C" as const } : {}),
        format: "CII",
        profile: "EN16931",
        totalHT: invoice.totalHT,
        totalTTC: invoice.totalTTC,
        currency: "EUR",
        dueDate: invoice.dueDate.toISOString().split("T")[0],
        mandantSiret: soc.siret,
      },
      societyToken ?? undefined
    ).catch(async (error: unknown) => {
      // Tracer le refus sans autoriser un nouveau dépôt.
      // Aucun autre résultat ne permet de recommencer.
      if (error instanceof PAClientError && error.status === 400 &&
          error.path === "/v1.beta/invoices?processing_rule=B2C" && extras.buyer?.privateIndividual) {
        await finishPA(ticket, { refusalBy: context.userId });
      }
      throw error;
    });
    if (!result.flowId?.trim()) return { success: false, error: VERIFY_PA };

    await finishPA(ticket, { flowId: result.flowId });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "GENERATE_PDF",
      entity: "Invoice",
      entityId: invoiceId,
      details: { invoiceNumber: invoice.invoiceNumber, flowId: result.flowId, format: "facturx-en16931" },
    });

    revalidatePath(`/facturation/${invoiceId}`);
    return { success: true, data: { flowId: result.flowId } };
  } catch (error) {
    if (error instanceof InvoiceDataError) return { success:false, error:error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PAClientError)
      return { success: false, error: `Erreur PA (${error.status}): ${error.body}` };
    console.error("[submitInvoice]", error);
    return { success: false, error: "Erreur lors de la soumission de la facture" };
  }
}

// ---------------------------------------------------------------------------
// Statut d'une facture émise vers la PA
// ---------------------------------------------------------------------------

/**
 * Récupère le statut actuel d'une facture soumise à la PA B2B.
 * Le flowId est stocké dans invoice.einvoiceXmlUrl (valeur non-path).
 */
export async function getEInvoiceStatus(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ currentStatus: string; flowId: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "read" });

    const guard = requireEInvoicing();
    if (guard) return guard as ActionResult<{ currentStatus: string; flowId: string }>;

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { einvoiceXmlUrl: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };

    const flowId = invoice.einvoiceXmlUrl;
    if (!flowId || flowId.startsWith("invoices/")) {
      return { success: false, error: "Cette facture n'a pas encore été transmise à la PA" };
    }

    const pa = getPAClient()!;
    const statusHistory = await pa.getFlowStatuses(flowId);

    return {
      success: true,
      data: { currentStatus: statusHistory.currentStatus, flowId },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PAClientError)
      return { success: false, error: `Erreur PA (${error.status}): ${error.body}` };
    console.error("[getEInvoiceStatus]", error);
    return { success: false, error: "Impossible de récupérer le statut PA" };
  }
}

// ---------------------------------------------------------------------------
// Statuts sur les factures reçues
// ---------------------------------------------------------------------------

/**
 * Émet le statut « Prise en charge » (code 204) sur une facture reçue.
 * Statut facultatif : seuls Déposée, Rejetée, Refusée (210) et Encaissée (212)
 * sont transmis à l'administration.
 */
export async function acknowledgeInvoice(
  societyId: string,
  supplierInvoiceId: string
): Promise<ActionResult<void>> {
  return _updateFlowStatus(societyId, supplierInvoiceId, {
    status: "RECUE",
    date: new Date().toISOString(),
    comment: "Facture bien reçue",
  });
}

/**
 * Refuse une facture reçue (refus métier).
 */
export async function refuseInvoice(
  societyId: string,
  supplierInvoiceId: string,
  reason: string
): Promise<ActionResult<void>> {
  if (!reason?.trim()) return { success: false, error: "Le motif de refus est obligatoire" };
  return _updateFlowStatus(societyId, supplierInvoiceId, {
    status: "REFUSEE",
    date: new Date().toISOString(),
    reason: "MOTIF_METIER",
    comment: reason,
  });
}

/**
 * Déclare une mise en paiement d'une facture reçue.
 */
export async function markInvoiceInPayment(
  societyId: string,
  supplierInvoiceId: string,
  paymentDate: string,
  paymentAmount: number
): Promise<ActionResult<void>> {
  return _updateFlowStatus(societyId, supplierInvoiceId, {
    status: "EN_COURS_DE_PAIEMENT",
    date: new Date().toISOString(),
    paymentDate,
    paymentAmount,
  });
}

async function _updateFlowStatus(
  societyId: string,
  supplierInvoiceId: string,
  update: StatusUpdate
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const guard = requireEInvoicing();
    if (guard) return guard as ActionResult<void>;

    const inv = await prisma.supplierInvoice.findFirst({
      where: { id: supplierInvoiceId, societyId },
      select: { id: true, ppfInvoiceId: true, invoiceNumber: true },
    });
    if (!inv) return { success: false, error: "Facture introuvable" };
    if (!inv.ppfInvoiceId) return { success: false, error: "Cette facture n'est pas liée au PPF" };

    const pa = getPAClient()!;
    await pa.updateFlowStatus(inv.ppfInvoiceId, update);

    const statusMap: Record<string, "PENDING_REVIEW" | "VALIDATED" | "REJECTED" | "PAID"> = {
      RECUE: "PENDING_REVIEW",
      REFUSEE: "REJECTED",
      EN_COURS_DE_PAIEMENT: "VALIDATED",
      PAYEE: "PAID",
    };

    await prisma.supplierInvoice.update({
      where: { id: supplierInvoiceId },
      data: {
        ppfStatus: update.status,
        ppfSyncedAt: new Date(),
        status: statusMap[update.status] ?? "PENDING_REVIEW",
        ...(update.status === "REFUSEE" ? { rejectionReason: update.comment } : {}),
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: supplierInvoiceId,
      details: { invoiceNumber: inv.invoiceNumber, ppfStatus: update.status },
    });

    revalidatePath("/banque/factures-fournisseurs");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PAClientError)
      return { success: false, error: `Erreur PA (${error.status}): ${error.body}` };
    console.error("[_updateFlowStatus]", error);
    return { success: false, error: "Erreur lors de la mise à jour du statut" };
  }
}

// ---------------------------------------------------------------------------
// Consultation de l'Annuaire PPF
// ---------------------------------------------------------------------------

/**
 * Vérifie si une entreprise est inscrite à l'Annuaire PPF et récupère son adresse de facturation.
 * Utile avant d'émettre une facture électronique pour s'assurer que le destinataire est joignable.
 */
export async function lookupDirectory(
  societyId: string,
  siret: string
): Promise<ActionResult<{ inscrit: boolean; denomination?: string; plateforme?: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "facturation", permission: "read" });

    const guard = requireEInvoicing();
    if (guard) return guard as ActionResult<{ inscrit: boolean }>;

    const pa = getPAClient()!;
    const entry = await pa.lookupBySiret(siret);

    if (!entry || !entry.inscritAnnuaire) {
      return { success: true, data: { inscrit: false } };
    }

    const activeAddress = entry.adressesFacturation.find((a) => a.actif);
    return {
      success: true,
      data: {
        inscrit: true,
        denomination: entry.denomination,
        plateforme: activeAddress?.plateforme,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PAClientError)
      return { success: false, error: `Erreur PA (${error.status}): ${error.body}` };
    console.error("[lookupDirectory]", error);
    return { success: false, error: "Erreur lors de la consultation de l'annuaire" };
  }
}

// ---------------------------------------------------------------------------
// Inscription à l'Annuaire PPF
// ---------------------------------------------------------------------------

/**
 * Marque la société comme inscrite à l'Annuaire PPF (via la PA partenaire).
 * L'inscription effective est gérée par la PA lors de la signature du contrat SC.
 */
export async function registerSocietyInPPF(
  societyId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "write" });

    const guard = requireEInvoicing();
    if (guard) return guard as ActionResult<void>;

    const society = await prisma.society.findFirst({
      where: { id: societyId },
      select: { siret: true, ppfRegisteredAt: true },
    });

    if (!society?.siret)
      return { success: false, error: "SIRET requis pour l'inscription à l'Annuaire PPF." };

    if (society.ppfRegisteredAt)
      return { success: true }; // Déjà inscrite / déclarée

    if (env.PA_MANDATAIRE_SIRET) {
      // Model B — MyGestia est SC mandataire.
      // La société est déclarée sous le contrat MyGestia : pas besoin de vérifier
      // l'annuaire PPF individuellement. On marque directement comme inscrite.
      await prisma.society.update({
        where: { id: societyId },
        data: { ppfRegisteredAt: new Date() },
      });
    } else {
      // Model A (standalone) — vérification via Directory Service
      const pa = getPAClient()!;
      const entry = await pa.lookupBySiret(society.siret);
      if (!entry?.inscritAnnuaire) {
        return {
          success: false,
          error:
            "Cette société n'est pas encore visible dans l'Annuaire PPF. Vérifiez que votre PA partenaire a finalisé l'inscription.",
        };
      }

      await prisma.society.update({
        where: { id: societyId },
        data: { ppfRegisteredAt: new Date() },
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: societyId,
      details: { event: "ppf_registered", siret: society.siret },
    });

    revalidatePath("/parametres/facturation");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PAClientError)
      return { success: false, error: `Erreur PA (${error.status}): ${error.body}` };
    console.error("[registerSocietyInPPF]", error);
    return { success: false, error: "Erreur lors de l'inscription à l'Annuaire PPF" };
  }
}

// ---------------------------------------------------------------------------
// ① CHORUS PRO — Facturation B2G (Business to Government)
// ---------------------------------------------------------------------------

/**
 * Dépose une facture sur Chorus Pro pour l'envoyer à un acheteur public.
 * Génère le PDF Factur-X et le soumet via le compte technique Chorus Pro.
 *
 * À utiliser quand le destinataire est une entité publique (État, collectivité,
 * hôpital, établissement public…).
 */
export async function submitInvoiceToChorusPro(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ numeroFluxDepot: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const guard = requireChorusPro();
    if (guard) return guard as ActionResult<{ numeroFluxDepot: string }>;

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      include: { society: true, tenant: true, lines:true, lease:{select:{updatedAt:true}} },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (!invoice.invoiceNumber) return { success: false, error: "Impossible de soumettre un brouillon non validé" };

    if (invoice.status === "ANNULEE") return { success: false, error: VERIFY_PA };
    if (invoice.status === "BROUILLON" ||
        (invoice.einvoiceXmlUrl != null && !invoice.einvoiceXmlUrl.startsWith("invoices/"))) {
      return { success: false, error: VERIFY_PA };
    }
    const clearance = await emissionClearance(societyId, invoiceId, undefined, invoice);
    if (!clearance) return { success:false, error:HOLD };
    // Générer le PDF Factur-X
    const pdfRes = await fetch(`${env.AUTH_URL}/api/invoices/${invoiceId}/facturx`, {
      headers: {
        Cookie: `active-society-id=${societyId}`,
        "x-society-id": societyId,
      },
    });
    if (!pdfRes.ok) return { success: false, error: "Échec de la génération Factur-X" };
    const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());

    const fileName = `${invoice.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;

    const cpro = getChorusProClient()!;
    if (!await emissionClearance(societyId,invoiceId,clearance.version)) return { success:false, error:HOLD };
    // Même réservation que la PA, y compris si une confirmation s'est perdue.
    // Ne jamais autoriser un nouvel essai après une réponse Chorus incertaine.
    const ticket = await reservePA(societyId, invoiceId, invoice.invoiceNumber, context.userId, "CHORUS");
    if (!ticket) {
      return { success: false, error: VERIFY_PA };
    }
    const result = await cpro.deposerFluxFacture(pdfBuffer, fileName, "IN_DP_E1_FACTURX");

    if (typeof result?.numeroFluxDepot !== "string" || !result.numeroFluxDepot.trim() ||
        result.numeroFluxDepot !== result.numeroFluxDepot.trim()) {
      return { success: false, error: VERIFY_PA };
    }
    await finishPA(ticket, { flowId: `cpro:${result.numeroFluxDepot}` });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "GENERATE_PDF",
      entity: "Invoice",
      entityId: invoiceId,
      details: {
        invoiceNumber: invoice.invoiceNumber,
        numeroFluxDepot: result.numeroFluxDepot,
        channel: "chorus_pro_b2g",
      },
    });

    revalidatePath(`/facturation/${invoiceId}`);
    return { success: true, data: { numeroFluxDepot: result.numeroFluxDepot } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof ChorusProError)
      return { success: false, error: `Chorus Pro [${error.codeRetour}]: ${error.libelle}` };
    console.error("[submitInvoiceToChorusPro]", error);
    return { success: false, error: "Erreur lors de la soumission Chorus Pro" };
  }
}

/**
 * Consulte le compte-rendu de traitement Chorus Pro d'une facture déposée.
 * Permet de savoir si la facture a été intégrée, rejetée ou est en cours de traitement.
 */
export async function checkChorusProStatus(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ statut: string; libelle: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "facturation", permission: "read" });

    const guard = requireChorusPro();
    if (guard) return guard as ActionResult<{ statut: string; libelle: string }>;

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { einvoiceXmlUrl: true, invoiceNumber: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };

    const numeroFluxDepot = invoice.einvoiceXmlUrl?.replace("cpro:", "");
    if (!numeroFluxDepot?.startsWith("CPP")) {
      return { success: false, error: "Cette facture n'a pas été envoyée via Chorus Pro" };
    }

    const cpro = getChorusProClient()!;
    const cr = await cpro.consulterCR(numeroFluxDepot);

    return {
      success: true,
      data: {
        statut: cr.statutCR ?? "EN_COURS",
        libelle: cr.libelle,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof ChorusProError)
      return { success: false, error: `Chorus Pro [${error.codeRetour}]: ${error.libelle}` };
    console.error("[checkChorusProStatus]", error);
    return { success: false, error: "Erreur lors de la consultation Chorus Pro" };
  }
}
