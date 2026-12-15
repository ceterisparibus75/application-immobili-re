import { headers } from "next/headers";
import { redirect, notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getOrCreateAllocationKey } from "@/actions/allocation-key";
import { AllocationKeyForm } from "./_components/allocation-key-form";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ArrowLeft, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Clés de répartition" };

export default async function AllocationKeysPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const { id: categoryId } = await params;

  const category = await prisma.chargeCategory.findFirst({
    where: { id: categoryId, societyId },
    include: { building: { select: { name: true, id: true } } },
  });

  if (!category) notFound();

  const keyResult = await getOrCreateAllocationKey(societyId, categoryId);
  if (!keyResult.success) redirect("/charges");

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour aux charges" variant="ghost" size="icon">
          <Link href="/charges">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5" />
            Clés de répartition
          </h1>
          <p className="text-muted-foreground text-sm">
            {category.building.name} &middot; {category.name}
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Répartition par lot</CardTitle>
          <CardDescription>
            Définissez le pourcentage de charges de cette catégorie imputé à chaque lot.
            La somme doit être égale à 100 %.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {keyResult.data!.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              Aucun lot trouve pour cet immeuble.
            </p>
          ) : (
            <AllocationKeyForm
              societyId={societyId}
              categoryId={categoryId}
              categoryName={category.name}
              initialData={keyResult.data!}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}