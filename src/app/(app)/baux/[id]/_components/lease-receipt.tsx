import Link from "next/link";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { EMAIL_DELIVERY_PROOF_STATUS_LABELS } from "@/lib/labels/email-delivery-proof-status";
import type { LeaseTermStatus } from "@/lib/lease-term";

type Props = { societyId: string; leaseId: string; tenantId: string; term: Pick<LeaseTermStatus, "regime" | "shortLabel"> };
const day = (date: Date) => date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });

export async function LeaseReceipt({ societyId, leaseId, tenantId, term }: Props) {
  const access = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!access) return null;
  const scope = { societyId, leaseId, tenantId };
  const result = await latestReceipt(scope).catch(() => undefined);
  if (result === undefined) {
    return <p className="text-sm">Suivi des quittances indisponible. Vérifiez la fiche de facturation avant toute décision.</p>;
  }
  if (!result) return <p className="text-sm text-muted-foreground">Aucune quittance hors brouillon et annulation pour ce bail et ce titulaire.</p>;
  const { receipt, proofs } = result;
  const tenant = receipt.tenant;
  const contacts = tenant && tenant.societyId === societyId && !tenant.deletedAt
    ? [tenant.billingEmail || tenant.email, ...tenant.secondaryContacts
        .filter(c=>/^co[- ]?titulaire$/i.test(c.role?.trim() ?? "")).map(c=>c.email)] : [];
  const address = (s?:string|null) => s?.trim().toLowerCase() || "";
  const addresses = new Set([...contacts.map(address), ...proofs.map(p=>address(p.recipientEmail))].filter(Boolean));
  if (!addresses.size) addresses.add("");
  const archive = receipt.fileUrl?.trim();
  function delivery(email:string) {
    const proof = proofs.find(p=>email && address(p.recipientEmail)===email);
    const matching = archive && archive === proof?.attachmentStoragePath;
    const delivered = matching && proof.status === "DELIVERED" && proof.deliveredAt && !proof.bouncedAt && !proof.complainedAt;
    return (
      <p key={email}>{email || "Destinataire à vérifier"} · {delivered && proof.deliveredAt
        ? "Remise technique du courriel confirmée le " + day(proof.deliveredAt) + ". Lecture par le destinataire inconnue."
        : "Remise du PDF non confirmée. " + (proof
          ? !matching ? "Vérifiez la version jointe au dernier courriel."
            : proof.status === "DELIVERED" ? "Preuve de livraison à vérifier."
            : "Dernier courriel · " + EMAIL_DELIVERY_PROOF_STATUS_LABELS[proof.status]
          : receipt.sentAt ? "Envoi enregistré sans preuve associée." : "Aucune preuve de courriel associée.")}</p>
    );
  }
  const termLabel = term.regime === "TERMINE" ? "Bail terminé" :
    term.regime === "ECHU" ? "Bail échu · sortie à vérifier" : term.shortLabel ?? "Aucune échéance dépassée signalée";
  return (
    <section className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <h3 className="font-semibold">Dernière quittance du titulaire de ce bail</h3>
      <p>{receipt.invoiceNumber ?? "Numéro à vérifier"} · {day(receipt.issueDate)}</p>
      <p>{archive ? "Quittance produite · PDF référencé" : "Production du PDF à vérifier"}</p>
      <p>Dernier envoi par adresse, avec les contacts actuels de facturation et les cotitulaires identifiés. Vérifiez la liste à la date d’émission.</p>
      {Array.from(addresses,delivery)}
      {contacts.some(c=>!address(c)) && <p>Adresse manquante · remise à confirmer.</p>}
      {proofs.length === 200 && <p>Contrôle limité aux 200 derniers envois.</p>}
      <p>{termLabel}. La quittance ne change pas le statut du bail.</p>
      <Link className="inline-block underline" href={`/facturation/${receipt.id}`}>Consulter la quittance et ses preuves</Link>
    </section>
  );
}

async function latestReceipt(scope: Omit<Props, "term">) {
  const receipt = await prisma.invoice.findFirst({
    where: { ...scope, invoiceType: "QUITTANCE", status: { notIn: ["BROUILLON", "ANNULEE"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, invoiceNumber: true, fileUrl: true, sentAt: true, issueDate: true,
      tenant:{select:{societyId:true,deletedAt:true,email:true,billingEmail:true,
        secondaryContacts:{select:{email:true,role:true}}}} },
  });
  if (!receipt) return null;
  const proofs = await prisma.emailDeliveryProof.findMany({
    take:200,
    where: { ...scope, invoiceId: receipt.id, entityType: "Invoice", entityId: receipt.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { recipientEmail:true, status: true, deliveredAt: true, attachmentStoragePath: true, bouncedAt: true, complainedAt: true },
  });
  return { receipt, proofs };
}
