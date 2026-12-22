import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { recoverableRateFor } from "@/actions/charge-shared";
import { prisma } from "@/lib/prisma";
import { ImportInvoices } from "./import-invoices";

export const metadata = { title: "Importer des factures de charges" };

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ buildingId?: string }> }) {
  const societyId = await requirePageSocietyAccess((await headers()).get("x-society-id"));
  if (!societyId) redirect("/societes");
  const { buildingId } = await searchParams;
  const [buildings, categories] = await Promise.all([
    prisma.building.findMany({ where: { societyId }, select: { id: true, name: true, addressLine1:true, lots:{select:{number:true}} }, orderBy: { name: "asc" } }),
    prisma.chargeCategory.findMany({ where: { societyId }, orderBy: { name: "asc" } }),
  ]);
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <Link href="/charges" className="text-sm text-primary">← Charges et refacturation</Link>
      <h1 className="text-2xl font-bold">Importer des factures</h1>
      <p className="text-sm text-muted-foreground">Un PDF par facture, 20 Mo maximum par fichier. L’IA propose une ventilation à vérifier. Seules les charges validées sont enregistrées. Chaque original est conservé dans la GED et lié à tous ses postes.</p>
      <ImportInvoices key={societyId} societyId={societyId} buildings={buildings}
        initialBuilding={buildings.find(b => b.id === buildingId)?.id ?? (buildings.length === 1 ? buildings[0].id : "")}
        categories={categories.map(c => ({ id: c.id, name: c.name, buildingId: c.buildingId,
          rate: recoverableRateFor(c.nature, c.recoverableRate), method: c.allocationMethod }))} />
    </div>
  );
}
