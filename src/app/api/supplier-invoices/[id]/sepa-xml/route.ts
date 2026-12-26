import { guardPayment, PaymentConflict } from "@/lib/supplier-payment-check";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { buildPain001Xml, type SepaCreditTransferInput } from "@/lib/sepa-credit-transfer";
import { decrypt } from "@/lib/encryption";
import { env } from "@/lib/env";
import { assertSupplierIbanCleared } from "@/lib/supplier-iban-check";

export const dynamic = "force-dynamic";

/**
 * POST : génère le virement SEPA (PAIN.001) d'une facture fournisseur validée,
 * l'archive et marque le paiement comme soumis. Réservé aux rôles COMPTABLE et
 * plus. Pas de GET : un simple lien (préchargement, image, lien piégé) ne doit
 * jamais modifier l'état de paiement.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params;

  // ── Récupérer le societyId depuis le header injecté par le middleware ────
  const societyId = request.headers.get("x-society-id");
  if (!societyId) {
    return NextResponse.json({ error: "Société non identifiée" }, { status: 400 });
  }

  const context = await requireActiveSocietyRouteContext({ access: { module: "banque", permission: "write" }, societyId, minRole: "COMPTABLE" });
  if (context instanceof NextResponse) {
    return context;
  }

  // ── Récupérer la facture et la société ───────────────────────────────────
  const [invoice, society] = await Promise.all([
    prisma.supplierInvoice.findFirst({
      where: { id, societyId: context.societyId },
      select: {
        id: true,
        societyId: true,
        status: true,
        updatedAt: true,
        charge: { select: { isPaid: true } },
        supplierIbanEncrypted: true,
        supplierBic: true,
        supplierName: true,
        supplierSiret:true, invoiceDate:true, currency:true,
        amountTTC: true,
        dueDate: true,
        invoiceNumber: true,
        reference: true,
        description: true,
      },
    }),
    prisma.society.findUnique({
      where: { id: context.societyId },
      select: {
        id: true,
        name: true,
        ibanEncrypted: true,
        bicEncrypted: true,
      },
    }),
  ]);

  if (!invoice) {
    return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
  }

  // ── Vérifications métier ─────────────────────────────────────────────────
  if (invoice.charge?.isPaid) return NextResponse.json({ error: "Charge déjà réglée. Vérifiez le rapprochement bancaire." }, { status: 422 });
  if (invoice.status !== "VALIDATED") {
    return NextResponse.json(
      { error: "Seules les factures validées peuvent générer un virement SEPA" },
      { status: 422 }
    );
  }

  // IBAN différent de ceux déjà payés à ce fournisseur et non confirmé : pas de virement.
  const ibanBlock = await assertSupplierIbanCleared(context.societyId, invoice.id);
  if (ibanBlock) {
    return NextResponse.json({ error: ibanBlock, code: "IBAN_MISMATCH" }, { status: 409 });
  }

  if (!invoice.supplierIbanEncrypted) {
    return NextResponse.json(
      { error: "L'IBAN du fournisseur est manquant. Veuillez renseigner l'IBAN avant de générer le virement." },
      { status: 422 }
    );
  }

  if (!society?.ibanEncrypted) {
    return NextResponse.json(
      { error: "L'IBAN de la société débitrice est manquant. Veuillez renseigner l'IBAN de votre société." },
      { status: 422 }
    );
  }

  if (invoice.amountTTC == null || invoice.amountTTC <= 0) {
    return NextResponse.json(
      { error: "Le montant TTC est invalide ou manquant" },
      { status: 422 }
    );
  }

  if (!invoice.supplierName) {
    return NextResponse.json(
      { error: "Le nom du fournisseur est requis pour générer le virement SEPA" },
      { status: 422 }
    );
  }

  // ── Déchiffrer les IBANs ─────────────────────────────────────────────────
  let creditorIban: string;
  let debtorIban: string;
  let debtorBic: string | undefined;

  try {
    creditorIban = decrypt(invoice.supplierIbanEncrypted);
  } catch (err) {
    console.error("[sepa-xml] Déchiffrement IBAN fournisseur échoué", err);
    return NextResponse.json(
      { error: "Impossible de déchiffrer l'IBAN du fournisseur" },
      { status: 500 }
    );
  }

  try {
    debtorIban = decrypt(society.ibanEncrypted);
  } catch (err) {
    console.error("[sepa-xml] Déchiffrement IBAN société échoué", err);
    return NextResponse.json(
      { error: "Impossible de déchiffrer l'IBAN de la société" },
      { status: 500 }
    );
  }

  if (society.bicEncrypted) {
    try {
      debtorBic = decrypt(society.bicEncrypted);
    } catch {
      // BIC non obligatoire — on continue sans
      debtorBic = undefined;
    }
  }

  // ── Calculer la date d'exécution ─────────────────────────────────────────
  let executionDate: string;
  if (invoice.dueDate) {
    executionDate = invoice.dueDate.toISOString().slice(0, 10);
  } else {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    executionDate = tomorrow.toISOString().slice(0, 10);
  }

  // ── Construire les identifiants SEPA ────────────────────────────────────
  const endToEndId = (invoice.invoiceNumber ?? invoice.reference ?? invoice.id).slice(0, 35);
  const remittanceInfo = `Facture ${invoice.supplierName} ${invoice.invoiceNumber ?? ""}`.slice(0, 140).trim();
  const msgId = invoice.id.slice(0, 35);

  const sepaInput: SepaCreditTransferInput = {
    msgId,
    debtorName: society.name,
    debtorIban,
    debtorBic,
    creditorName: invoice.supplierName,
    creditorIban,
    creditorBic: invoice.supplierBic ?? undefined,
    amount: invoice.amountTTC,
    currency: "EUR",
    executionDate,
    endToEndId,
    remittanceInfo,
  };

  // ── Générer le XML PAIN.001 ───────────────────────────────────────────────
  const xmlString = buildPain001Xml(sepaInput);

  // Réserver avant de remettre un ordre, même si la copie de stockage échoue.
  const reserved = await prisma.$transaction(async tx=>{
    await guardPayment(tx, context.societyId, invoice,request.headers.get("x-payment-review"));
    return tx.supplierInvoice.updateMany({
    where: { id: invoice.id, societyId: context.societyId, updatedAt: invoice.updatedAt, status: "VALIDATED",
      OR: [{ paymentStatus: null }, { paymentStatus: { in: ["FAILED", "CANCELLED"] } }],
      NOT: { charge: { isPaid: true } } },
    data: { paymentMethod: "SEPA_XML", paymentStatus: "SUBMITTED" },
  });
  }).catch((e:unknown)=>{ if(e instanceof PaymentConflict)return e; throw e; });
  if(reserved instanceof PaymentConflict)return NextResponse.json({error:reserved.message},{status:409});
  if (reserved.count !== 1) return NextResponse.json({ error: "Facture modifiée ou paiement en cours. Actualisez la page." }, { status: 409 });

  // ── Upload XML dans Supabase Storage ─────────────────────────────────────
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;

  if (supabaseUrl && supabaseKey) {
    try {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
      const xmlStoragePath = `documents/${context.societyId}/supplier-invoices/sepa/${invoice.id}.xml`;

      const { error: uploadError } = await supabase.storage
        .from(bucket)
        .upload(xmlStoragePath, Buffer.from(xmlString, "utf-8"), {
          contentType: "application/xml",
          upsert: true,
        });

      if (uploadError) {
        console.error("[sepa-xml] Upload XML Supabase échoué", uploadError);
      } else {
        // Mettre à jour la facture avec les infos de paiement SEPA
        await prisma.supplierInvoice.updateMany({
          where: { id: invoice.id, societyId: context.societyId },
          data: {
            sepaXmlStoragePath: xmlStoragePath,
            sepaXmlUrl: xmlStoragePath,
          },
        });
      }
    } catch (storageErr) {
      console.error("[sepa-xml] Erreur stockage XML", storageErr);
      // On continue et on retourne quand même le XML au client
    }
  }

  // ── Retourner le fichier XML téléchargeable ───────────────────────────────
  const downloadFilename = `virement-${invoice.invoiceNumber ?? invoice.id}.xml`;

  return new Response(xmlString, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${downloadFilename}"`,
      "Cache-Control": "no-store",
    },
  });
}
