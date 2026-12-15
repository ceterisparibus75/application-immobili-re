import { getValuations } from "@/actions/valuation";
import { getBuildingById } from "@/actions/building";
import { CreateValuationButton } from "@/components/valuation/create-valuation-button";
import { ValuationList } from "@/components/valuation/valuation-list";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { notFound } from "next/navigation";
import { requirePageSocietyAccess } from "@/lib/active-society";

export default async function ValorisationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const building = await getBuildingById(societyId, id);
  if (!building) notFound();

  const valuations = await getValuations(societyId, id);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">Valorisation</h1>
          <p className="text-sm text-muted-foreground">
            Avis de valeur IA pour {building.name}
          </p>
        </div>
        <CreateValuationButton societyId={societyId} buildingId={id} />
      </div>

      {/* List */}
      <ValuationList
        valuations={valuations}
        buildingId={id}
        societyId={societyId}
      />
    </div>
  );
}
