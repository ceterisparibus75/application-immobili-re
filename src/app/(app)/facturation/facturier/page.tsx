import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { classer, type Ligne } from "@/lib/facturier";
import { Registre } from "./registre";

export const metadata = { title: "Facturier" };
const jour = (d: Date) => d.toISOString().slice(0, 10);
const limite = 3000;

export default async function Facturier() {
  const societyId = await requirePageSocietyAccess(
    (await headers()).get("x-society-id"),
    { module: "facturation", permission: "read" },
  );
  if (
    !societyId ||
    !(await getOptionalSocietyActionContext(societyId, {
      minRole: "GESTIONNAIRE",
      module: "banque",
      permission: "read",
    }))
  )
    notFound();
  const [achats, ventes, attente, admin] = await Promise.all([
    prisma.supplierInvoice.findMany({
      where: { societyId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limite + 1,
      select: {
        id: true,
        invoiceNumber: true,
        reference: true,
        supplierName: true,
        invoiceDate: true,
        createdAt: true,
        status: true,
        source: true,
        amountTTC: true,
        currency: true,
        storagePath: true,
      },
    }),
    prisma.invoice.findMany({
      where: {
        societyId,
        invoiceType: { not: "QUITTANCE" },
        tenant: { societyId },
      },
      orderBy: [{ issueDate: "desc" }, { id: "desc" }],
      take: limite + 1,
      select: {
        id: true,
        invoiceNumber: true,
        invoiceType: true,
        issueDate: true,
        status: true,
        totalTTC: true,
        fileUrl: true,
        tenant: { select: { companyName: true, lastName: true } },
      },
    }),
    prisma.supplierInboundAttachment.count({
      where: { societyId, status: { in: ["RECEIVED", "PROCESSING", "ERROR"] } },
    }),
    getOptionalSocietyActionContext(societyId, {
      minRole: "ADMIN_SOCIETE",
      module: "banque",
      permission: "read",
    }),
  ]);
  const lignes: Ligne[] = [
    ...achats.slice(0, limite).map((a): Ligne => ({
      id: a.id,
      sens: "Achat",
      date: jour(a.invoiceDate ?? a.createdAt),
      ref: a.invoiceNumber || a.reference || "Sans numéro",
      tiers: a.supplierName || "",
      source: a.source === "email_inbound" ? "E-mail" : "Import",
      etat: a.status,
      montant: a.amountTTC,
      devise: a.currency,
      type:
        (a.amountTTC ?? 0) < 0 ? "Avoir fournisseur" : "Facture fournisseur",
      cle: a.invoiceNumber?.trim(),
      pdf: !!a.storagePath,
    })),
    ...ventes.slice(0, limite).map((v): Ligne => ({
      id: v.id,
      sens: "Vente",
      date: jour(v.issueDate),
      ref: v.invoiceNumber || "Brouillon",
      tiers: v.tenant.companyName || v.tenant.lastName || "",
      source: "MyGestia",
      etat: v.status,
      montant: v.totalTTC,
      devise: "EUR",
      type: v.invoiceType.replaceAll("_", " ").toLowerCase(),
      pdf: !!v.fileUrl,
    })),
  ];
  return (
    <main className="space-y-5">
      <h1 className="text-2xl font-semibold">Facturier</h1>
      <div className="flex flex-wrap gap-4 text-sm text-primary underline">
        <Link href="/banque/factures-fournisseurs">
          Réception par e-mail · {attente} pièce(s) en attente
        </Link>
        <Link href="/banque/factures-fournisseurs/nouveau">
          Importer des achats
        </Link>
        {admin && <Link href="/documents/drive">Mon Drive</Link>}
        <Link href="/facturation">Facturation et quittances</Link>
      </div>
      {(achats.length > limite || ventes.length > limite) && (
        <p role="alert">
          Vue limitée aux {limite} derniers achats et {limite} dernières ventes.
        </p>
      )}
      <Registre
        key={societyId}
        lignes={classer(lignes)}
        societyId={societyId}
        admin={!!admin}
      />
    </main>
  );
}
