import { Building2, MapPin, Ruler, ArrowRight } from "lucide-react";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { prisma } from "@/lib/prisma";
import { readSocietyBillingExemption } from "@/lib/plan-limits";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";

// La compilation est volontairement hors base. Lire les disponibilités à la demande.
export const dynamic = "force-dynamic";

const LOT_TYPE_LABELS: Record<string, string> = {
  LOCAL_COMMERCIAL: "Local commercial",
  BUREAUX: "Bureaux",
  LOCAL_ACTIVITE: "Local d'activité",
  ENTREPOT: "Entrepôt",
  APPARTEMENT: "Appartement",
  MAISON: "Maison",
  STUDIO: "Studio",
  PARKING: "Parking",
  CAVE: "Cave",
  TERRASSE: "Terrasse",
  RESERVE: "Réserve",
};

/**
 * Page publique (indexée) : seuls les lots vacants des sociétés du groupe
 * mandataire (exemptées de facturation, cf. `readSocietyBillingExemption`) sont
 * publiés. Les lots des sociétés clientes ne doivent jamais apparaître ici,
 * faute d'un indicateur « publié » choisi par chaque client.
 *
 * Seuls les champs publics sont lus : ni description interne (texte libre),
 * ni valeur locative de marché, ni nom ou adresse précise de l'immeuble.
 */
async function getVacantLots() {
  try {
    const societies = await prisma.building.findMany({
      where: { lots: { some: { status: "VACANT" } } },
      select: { societyId: true },
      distinct: ["societyId"],
    });
    const exemptions = await Promise.all(
      societies.map(async ({ societyId }) => ((await readSocietyBillingExemption(societyId)) ? societyId : null))
    );
    const publishableSocietyIds = exemptions.filter((id): id is string => id !== null);
    if (publishableSocietyIds.length === 0) return [];

    return await prisma.lot.findMany({
      where: { status: "VACANT", building: { societyId: { in: publishableSocietyIds } } },
      select: {
        id: true,
        number: true,
        lotType: true,
        area: true,
        floor: true,
        building: { select: { city: true, postalCode: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  } catch {
    return null;
  }
}

export const metadata = publicPageMetadata({
  title: "Locaux disponibles à la location",
  description:
    "Locaux commerciaux, bureaux, locaux d'activité et logements disponibles à la location, avec ville et surface. Contactez-nous pour une visite ou une candidature.",
  path: "/locaux",
});

export default async function LocauxPage() {
  const lots = await getVacantLots();

  return (
    <SiteVitrine>
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="mb-10">
          <h1 className="text-3xl font-bold mb-2">Locaux disponibles</h1>
          <p className="text-muted-foreground">
            {lots && lots.length > 0
              ? `${lots.length} ${lots.length > 1 ? "locaux disponibles" : "local disponible"}`
              : "Consultez nos disponibilités"}
          </p>
        </div>

        {lots === null ? (
          <p role="status" className="py-12 text-center text-muted-foreground">
            Nous ne pouvons pas vérifier les disponibilités pour le moment. Réessayez plus tard ou{" "}
            <Link href="/contact" className="underline">contactez-nous</Link>.
          </p>
        ) : lots.length === 0 ? (
          <div className="text-center py-24 space-y-4">
            <Building2 className="h-12 w-12 text-muted-foreground mx-auto" />
            <h2 className="text-xl font-semibold">Aucun local disponible en ce moment</h2>
            <p className="text-muted-foreground max-w-md mx-auto">
              Nos disponibilités évoluent régulièrement. Contactez-nous pour connaître
              les prochaines opportunités ou déposer une candidature.
            </p>
            <Button asChild className="mt-4">
              <Link href="/contact">Nous contacter<ArrowRight className="ml-2 h-4 w-4" /></Link>
            </Button>
          </div>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {lots.map((lot) => (
              <div key={lot.id} className="border rounded-xl p-6 space-y-4 bg-card hover:shadow-md transition-shadow">
                <div className="flex items-start justify-between">
                  <Badge variant="secondary">{LOT_TYPE_LABELS[lot.lotType] ?? lot.lotType}</Badge>
                  <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Disponible</Badge>
                </div>
                <div>
                  <h3 className="font-semibold text-lg">Lot {lot.number}</h3>
                  {lot.building && (
                    <div className="flex items-center gap-1 text-sm text-muted-foreground mt-1">
                      <MapPin className="h-3 w-3" />
                      <span>{lot.building.postalCode} {lot.building.city}</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Ruler className="h-4 w-4" />
                  <span>{lot.area} m²</span>
                  {lot.floor && <span>• Étage {lot.floor}</span>}
                </div>
                <Button variant="outline" className="w-full" asChild>
                  <Link href="/contact">Nous contacter<ArrowRight className="ml-2 h-4 w-4" /></Link>
                </Button>
              </div>
            ))}
          </div>
        )}
      </main>

      <Footer />
    </SiteVitrine>
  );
}
