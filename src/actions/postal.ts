"use server";

import {
  manualPostalTax,
  storedVat,
  validPostalCheckout,
  postalLive,
  postalTaxReady,
  postalVat,
} from "@/lib/postal/vat";
import { cookies } from "next/headers";
import { z } from "zod";
import { createAuditLog } from "@/lib/audit";
import { requireSocietyActionContext } from "@/lib/action-society";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { postalPolicy } from "@/lib/postal/payment";
import { digest, prepare, postalInput } from "@/lib/postal/prepare";
import {
  mySendingBoxDisponible,
  etatLettre,
  lireLettre,
  MySendingBoxError,
  telechargerPreuve,
} from "@/lib/postal/mysendingbox-client";

async function authorize(societyId: string, revision: boolean) {
  if ((await cookies()).get("active-society-id")?.value !== societyId)
    throw new MySendingBoxError("Société active à vérifier.");
  const context = await requireSocietyActionContext(
    societyId,
    postalPolicy(revision),
  );
  if (
    !(await prisma.society.findFirst({
      where: { id: societyId, isDemo: false },
      select: { id: true },
    }))
  )
    throw new MySendingBoxError("Service indisponible en démonstration.");
  return context.userId;
}

export async function postalEnabled() {
  const msb = mySendingBoxDisponible();
  const enabled =
    msb.enabled &&
    postalTaxReady() &&
    (msb.environment === "production") === postalLive() &&
    !!env.STRIPE_SECRET_KEY?.match(
      msb.environment === "production" ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/,
    ) &&
    !!env.STRIPE_WEBHOOK_SECRET &&
    !!process.env.STRIPE_POSTAL_TAX_CODE?.match(/^txcd_\d+$/);
  return enabled && manualPostalTax() ? ("manual" as const) : enabled;
}

export async function postalOrder(
  societyId: string,
  raw: unknown,
  annex?: File,
  confirmation?: string,
) {
  try {
    const input = postalInput.parse(raw);
    if (manualPostalTax() !== !!input.payer)
      throw new MySendingBoxError("Vérifiez le profil fiscal du payeur.");
    const actorId = await authorize(societyId, "revisionId" in input.source);
    if (
      !postalTaxReady() ||
      (mySendingBoxDisponible().environment === "production") !== postalLive()
    )
      throw new MySendingBoxError(
        "Envoi postal indisponible. Aucun paiement ne sera demandé.",
      );
    const { pages, ...data } = await prepare(societyId, input, annex);
    const { id, quotedCents, mode, environment, addresses } = data;

    const vat = input.payer ? postalVat(input.payer, quotedCents) : undefined;
    const token = digest(JSON.stringify([id, mode, quotedCents, actorId, vat]));
    if (!confirmation)
      return {
        preview: {
          token,
          vat,
          pages,
          quotedCents,
          environment,
          addresses,
          pdf: Buffer.from(data.pdf).toString("base64"),
        },
      };
    if (confirmation !== token)
      throw new MySendingBoxError(
        "Le pli ou le tarif a changé. Vérifiez le nouvel aperçu.",
      );
    const taxCode = process.env.STRIPE_POSTAL_TAX_CODE;
    const live = environment === "production";
    if (
      !env.STRIPE_WEBHOOK_SECRET ||
      !env.STRIPE_SECRET_KEY?.match(
        live ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/,
      ) ||
      !taxCode?.match(/^txcd_\d+$/) ||
      !env.AUTH_URL ||
      (live && !env.AUTH_URL.startsWith("https://"))
    )
      throw new MySendingBoxError(
        "Vérifiez la configuration Stripe Tax, le webhook et le mode test ou production.",
      );
    const stripe = getStripe();
    const previous = await prisma.postalLetter.findUnique({
      where: { id, societyId },
      select: {
        state: true,
        sessionId: true,
        createdAt: true,
        actorId: true,
        mode: true,
        quotedCents: true,
      },
    });
    if (previous) {
      if (previous.state !== "PENDING" || previous.actorId !== actorId)
        throw new MySendingBoxError(
          "Pli déjà enregistré. Consultez le suivi postal.",
        );
      if (previous.sessionId) {
        const session = await stripe.checkout.sessions.retrieve(
          previous.sessionId,
        );
        if (session.status === "expired") {
          await prisma.postalLetter.delete({
            where: { id, societyId, state: "PENDING", sessionId: session.id },
          });
        } else if (
          session.status === "open" &&
          session.url &&
          session.livemode === live &&
          session.metadata?.postalId === id &&
          session.metadata?.postalPayer === vat?.payer &&
          session.metadata?.postalRate === vat?.rate &&
          validPostalCheckout(session, id, quotedCents, vat) &&
          previous.mode === mode &&
          previous.quotedCents === quotedCents
        ) {
          return { url: session.url };
        } else
          throw new MySendingBoxError(
            "Paiement déjà engagé. Vérifiez le suivi avant de continuer.",
          );
      } else if (Date.now() - previous.createdAt.getTime() > 600000) {
        await prisma.postalLetter.delete({
          where: {
            id,
            societyId,
            state: "PENDING",
            AND: { sessionId: null },
            createdAt: previous.createdAt,
          },
        });
      } else
        throw new MySendingBoxError(
          "Paiement en préparation. Vérifiez le suivi postal.",
        );
    }
    if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
      throw new MySendingBoxError("Stockage des courriers non configuré.");
    const row = await prisma.postalLetter.create({
      data: {
        ...data,
        addresses: {
          from: { ...addresses.from },
          to: { ...addresses.to },
          ...(vat ? { vat } : {}),
        },
        actorId,
      },
      select: { createdAt: true },
    });
    await createAuditLog({
      societyId,
      userId: actorId,
      entity: "PostalLetter",
      entityId: id,
      action: "CREATE",
      details: { mode, environment, quotedCents, ...(vat ? { vat } : {}) },
    });
    const target =
      new URL("/courriers", env.AUTH_URL).href +
      ("revisionId" in input.source ? "?suivi=revision" : "?suivi=courrier");
    const session = await stripe.checkout.sessions
      .create(
        {
          mode: "payment",
          payment_method_types: ["card"],
          billing_address_collection: "required",
          automatic_tax: { enabled: !vat },
          tax_id_collection: { enabled: !vat || vat.payer.startsWith("PRO_") },
          metadata: {
            postalId: id,
            ...(vat ? { postalPayer: vat.payer, postalRate: vat.rate } : {}),
          },
          success_url: target + "&postal=retour",
          cancel_url: target + "&postal=annule",
          line_items: [
            {
              quantity: 1,
              ...(vat ? { tax_rates: [vat.rate] } : {}),
              price_data: {
                currency: "eur",
                unit_amount: quotedCents,
                tax_behavior: "exclusive",
                product_data: {
                  name:
                    mode === "LRAR"
                      ? "Lettre recommandée avec AR"
                      : "Lettre simple",
                  tax_code: taxCode,
                },
              },
            },
          ],
        },
        { idempotencyKey: "postal-" + id + "-" + row.createdAt.getTime() },
      )
      .catch(async () => {
        // Aucun lien de paiement n’a été communiqué.
        await prisma.postalLetter.deleteMany({
          where: {
            id,
            societyId,
            state: "PENDING",
            AND: { sessionId: null },
            createdAt: row.createdAt,
          },
        });
        throw new MySendingBoxError(
          "Stripe Checkout indisponible. Vérifiez la configuration Stripe Tax.",
        );
      });
    if (
      !session.url ||
      session.livemode !== live ||
      !validPostalCheckout(session, id, quotedCents, vat)
    ) throw new MySendingBoxError("Montant Stripe incohérent. Paiement suspendu.");
    await prisma.postalLetter.update({
      where: {
        id,
        societyId,
        state: "PENDING",
        createdAt: row.createdAt,
        AND: { sessionId: null },
      },
      data: { sessionId: session.id },
    });
    return { url: session.url };
  } catch (e) {
    return {
      error:
        e instanceof MySendingBoxError
          ? e.message
          : "Préparation impossible. Vérifiez vos droits, le PDF et le suivi postal.",
    };
  }
}

export async function postalHistory(
  societyId: string,
  page: number,
  revision = false,
) {
  await authorize(societyId, revision);
  const rows = await prisma.postalLetter.findMany({
    where: {
      societyId,
      source: revision
        ? { startsWith: "revision/" }
        : { not: { startsWith: "revision/" } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 11,
    skip: z.number().int().min(0).max(100000).parse(page) * 10,
    select: {
      id: true,
      recipient: true,
      addresses: true,
      mode: true,
      state: true,
      createdAt: true,
      quotedCents: true,
      documentId: true,
      priceCents: true,
      environment: true,
    },
  });
  return { rows: rows.slice(0, 10).map(({ addresses, ...row }) => {
    const vat = storedVat(addresses);
    return { ...row, fiscal: vat && { payer: vat.payer, gross: vat.gross } };
  }), more: rows.length > 10 };
}

export async function postalStatus(
  societyId: string,
  id: string,
  file?: "pdf" | "filing_proof" | "delivery_proof" | "return_to_sender_proof",
) {
  const row = await prisma.postalLetter.findFirstOrThrow({
    where: {
      societyId: z.string().min(1).parse(societyId),
      id: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(id),
    },
    select: {
      source: true,
      addresses: true,
      quotedCents: true,
      providerId: true,
      environment: true,
      sessionId: true,
      actorId: true,
      state: true,
    },
  });
  const actor = await authorize(societyId, row.source.startsWith("revision/"));
  if (file === "pdf") {
    const { pdf } = await prisma.postalLetter.findUniqueOrThrow({
      where: { id, societyId },
      select: { pdf: true },
    });
    return { pdf: Buffer.from(pdf).toString("base64") };
  }
  if (file) {
    const archived = await prisma.postalLetter.findUniqueOrThrow({
      where: { id, societyId },
      select: { filingProof: true, deliveryProof: true, returnProof: true },
    });
    const original =
      file === "filing_proof"
        ? archived.filingProof
        : file === "delivery_proof"
          ? archived.deliveryProof
          : archived.returnProof;
    if (original) return { pdf: Buffer.from(original).toString("base64") };
  }
  if (!row.providerId) {
    if (row.state === "PENDING" && row.sessionId && actor === row.actorId) {
      const session = await getStripe().checkout.sessions.retrieve(
        row.sessionId,
      );
      if (
        session.status === "open" &&
        (row.environment !== mySendingBoxDisponible().environment ||
          !(await postalEnabled()) ||
          !validPostalCheckout(session, id, row.quotedCents, storedVat(row.addresses)))
      )
        return { label: "Paiement suspendu" };
      if (session.status === "open")
        return { label: "Paiement en attente", url: session.url };
      return {
        label:
          session.status === "expired"
            ? "Expiré, recréez le pli"
            : "Paiement reçu, transmission à vérifier",
      };
    }
    return { label: "Transmission à vérifier avant tout renvoi" };
  }

  const proofs = [
    "filing_proof",
    "delivery_proof",
    "return_to_sender_proof",
  ] as const;
  const stored = await prisma.postalLetter.findUniqueOrThrow({
    where: { id, societyId },
    select: { filingProof: true, deliveryProof: true, returnProof: true },
  });
  const available = {
    filing_proof: stored.filingProof,
    delivery_proof: stored.deliveryProof,
    return_to_sender_proof: stored.returnProof,
  };
  const letter =
    row.environment === mySendingBoxDisponible(true).environment
      ? await lireLettre(row.providerId).catch(() => null)
      : null;
  if (!letter)
    return {
      label: "Suivi indisponible · archives locales",
      proofs: proofs.filter((k) => available[k]),
    };
  if (file) {
    const url = letter[z.enum(proofs).parse(file)]?.url;
    if (!url) throw new Error();
    return { pdf: (await telechargerPreuve(url)).toString("base64") };
  }
  return {
    label: etatLettre(letter).libelle,
    tracking: letter.tracking_number,
    proofs: proofs.filter((k) => available[k] || letter[k]?.url),
  };
}
