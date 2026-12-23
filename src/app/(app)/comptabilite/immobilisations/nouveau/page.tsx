import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getFullSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { requireSocietyAccess } from "@/lib/permissions";
import { supplierInvoiceImmobilizedCents } from "@/lib/fixed-asset-depreciation";
import { FixedAssetForm, type SupplierInvoiceAllocation } from "../_components/fixed-asset-form";

export const metadata = { title: "Nouvelle immobilisation" };

type PageProps = {
  searchParams?: Promise<{ supplierInvoiceId?: string }>;
};

export default async function NewFixedAssetPage({ searchParams }: PageProps) {
  const h = await headers();
  const societyId = h.get("x-society-id");
  const session = await getFullSession();
  if (!societyId) redirect("/societes");
  if (!session?.user?.id) return null;

  try {
    await requireSocietyAccess(session.user.id, societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });
  } catch {
    return null;
  }

  const supplierInvoiceId = (await searchParams)?.supplierInvoiceId;
  const [buildings, accounts, supplierInvoice] = await Promise.all([
    prisma.building.findMany({
      where: { societyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.accountingAccount.findMany({
      where: { societyId, isActive: true, type: { in: ["2", "6"] } },
      select: { id: true, code: true, label: true, type: true },
      orderBy: { code: "asc" },
    }),
    supplierInvoiceId
      ? prisma.supplierInvoice.findFirst({
          where: { id: supplierInvoiceId, societyId },
          select: {
            id: true,
            supplierName: true,
            invoiceNumber: true,
            invoiceDate: true,
            amountHT: true,
            amountVAT: true,
            amountTTC: true,
            description: true,
            buildingId: true,
            accountingAccountId: true,
            journalEntryId: true,
            accountingAccount: { select: { type: true } },
          },
        })
      : Promise.resolve(null),
  ]);

  if (supplierInvoiceId && !supplierInvoice) notFound();

  // Affectation de la facture aux plans existants (A364) : montant immobilisé,
  // déjà affecté et reste. Indicatif : le contrôle fait foi à la création,
  // sous le verrou de la facture.
  let invoiceAllocation: SupplierInvoiceAllocation | null = null;
  if (supplierInvoice) {
    const [linkedAssets, society, purchaseLines] = await Promise.all([
      prisma.fixedAsset.findMany({
        where: { societyId, supplierInvoiceId: supplierInvoice.id },
        select: { depreciableBase: true },
      }),
      prisma.society.findUnique({ where: { id: societyId }, select: { vatRegime: true } }),
      supplierInvoice.journalEntryId && supplierInvoice.accountingAccountId
        ? prisma.journalEntryLine.findMany({
            where: { journalEntryId: supplierInvoice.journalEntryId, accountId: supplierInvoice.accountingAccountId },
            select: { debit: true, credit: true },
          })
        : Promise.resolve([]),
    ]);
    const immobilizedCents = supplierInvoiceImmobilizedCents({
      purchaseDebit: purchaseLines.length > 0
        ? purchaseLines.reduce((sum, line) => sum + line.debit - line.credit, 0)
        : null,
      amountHT: supplierInvoice.amountHT,
      amountVAT: supplierInvoice.amountVAT,
      amountTTC: supplierInvoice.amountTTC,
      vatFranchise: society?.vatRegime === "FRANCHISE",
    });
    invoiceAllocation = {
      count: linkedAssets.length,
      allocated: linkedAssets.reduce((sum, asset) => sum + Math.round(asset.depreciableBase * 100), 0) / 100,
      immobilized: immobilizedCents == null ? null : immobilizedCents / 100,
    };
  }

  return (
    <FixedAssetForm
      societyId={societyId}
      buildings={buildings}
      accounts={accounts}
      supplierInvoice={supplierInvoice}
      invoiceAllocation={invoiceAllocation}
    />
  );
}
