import type { Metadata } from "next";
import { getFullSession } from "@/lib/auth-session";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import Link from "next/link";

export const metadata: Metadata = { title: "Location saisonnière" };
import { Home, Plus, Calendar, TrendingUp, BedDouble, LogIn, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatDate } from "@/lib/utils";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { calendarYearDateRange } from "@/lib/accounting-dates";
import {
  computeSeasonalYearStats,
  currentSeasonalYear,
  INACTIVE_SEASONAL_BOOKING_STATUSES,
} from "@/lib/seasonal-stats";

const PROPERTY_TYPE_LABELS: Record<string, string> = {
  APARTMENT: "Appartement",
  HOUSE: "Maison",
  VILLA: "Villa",
  STUDIO: "Studio",
  ROOM: "Chambre",
  GITE: "Gîte",
  CHALET: "Chalet",
};

export default async function SaisonnierPage() {
  const session = await getFullSession();
  if (!session?.user) redirect("/login");

  const cookieStore = await cookies();
  const societyId = await requirePageSocietyAccess(cookieStore.get("active-society-id")?.value);
  if (!societyId) redirect("/");

  // Réservations actives dont le départ tombe dans l'année en cours ou après :
  // les prochaines arrivées peuvent tomber l'année suivante. Les indicateurs
  // annuels, eux, ne comptent que les nuitées de l'année civile (A114).
  const year = currentSeasonalYear();
  const properties = await prisma.seasonalProperty.findMany({
    where: { societyId },
    include: {
      bookings: {
        where: {
          status: { notIn: [...INACTIVE_SEASONAL_BOOKING_STATUSES] },
          checkOut: { gt: calendarYearDateRange(year).gte },
        },
        select: { id: true, totalPrice: true, netRevenue: true, nights: true, checkIn: true, checkOut: true, status: true },
      },
      pricing: {
        orderBy: { startDate: "asc" },
        take: 1,
        select: { pricePerNight: true },
      },
    },
    orderBy: { name: "asc" },
  });

  // Indicateurs de l'année civile [1er janvier, 1er janvier suivant[ : une
  // réservation à cheval sur deux années compte au prorata de ses nuitées.
  const yearStats = computeSeasonalYearStats(
    properties.flatMap((p) => p.bookings),
    year
  );
  const totalRevenue = yearStats.netRevenue;
  const totalNights = yearStats.nights;
  const activeBookings = properties.reduce(
    (s, p) => s + p.bookings.filter((b) => b.status === "CONFIRMED" || b.status === "CHECKED_IN").length,
    0
  );
  const today = new Date();
  const in14Days = new Date();
  in14Days.setDate(today.getDate() + 14);
  const upcomingArrivals = properties
    .flatMap((property) =>
      property.bookings
        .filter((booking) =>
          booking.status !== "CANCELLED" &&
          booking.status !== "NO_SHOW" &&
          booking.checkIn >= today &&
          booking.checkIn <= in14Days
        )
        .map((booking) => ({ ...booking, propertyName: property.name }))
    )
    .sort((a, b) => a.checkIn.getTime() - b.checkIn.getTime())
    .slice(0, 5);
  const propertiesWithoutPricing = properties.filter((property) => property.pricing.length === 0);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Home className="h-6 w-6 text-[var(--color-brand-cyan)]" />
            Location saisonnière
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Gérez vos biens en location courte durée, tarification et réservations
          </p>
        </div>
        <Button asChild className="gap-1.5 bg-brand-gradient-soft hover:opacity-90 text-white">
          <Link href="/saisonnier/nouveau">
            <Plus className="h-4 w-4" />
            Nouveau bien
          </Link>
        </Button>
      </div>

      {/* Stats */}
      {properties.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
          <StatCard label="Biens" value={properties.length} valueClassName="tabular-nums" />
          <StatCard label="Réservations actives" value={activeBookings} valueClassName="tabular-nums" />
          <StatCard label="Nuitées (année)" value={totalNights} valueClassName="tabular-nums" />
          <StatCard label="Arrivées 14 jours" value={upcomingArrivals.length} valueClassName="tabular-nums" />
          <StatCard label="Revenus nets (année)" value={formatCurrency(totalRevenue)} valueClassName="tabular-nums text-brand-gradient" />
        </div>
      )}

      {properties.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <LogIn className="h-4 w-4" />
                Prochaines arrivées
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {upcomingArrivals.length === 0 ? (
                <p className="py-5 text-center text-sm text-muted-foreground">Aucune arrivée dans les 14 prochains jours</p>
              ) : (
                upcomingArrivals.map((booking) => (
                  <div key={booking.id} className="flex items-center justify-between gap-3 rounded-md border p-3">
                    <div>
                      <p className="text-sm font-medium">{booking.propertyName}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatDate(booking.checkIn)} → {formatDate(booking.checkOut)}
                      </p>
                    </div>
                    <Badge variant="outline">{booking.status}</Badge>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <AlertTriangle className="h-4 w-4" />
                Points à compléter
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {propertiesWithoutPricing.length === 0 ? (
                <p className="py-5 text-center text-sm text-muted-foreground">Tous les biens ont une grille tarifaire</p>
              ) : (
                propertiesWithoutPricing.slice(0, 5).map((property) => (
                  <Link
                    key={property.id}
                    href={`/saisonnier/${property.id}`}
                    className="flex items-center justify-between rounded-md border p-3 text-sm hover:bg-accent/30"
                  >
                    <span className="font-medium">{property.name}</span>
                    <span className="text-xs text-muted-foreground">Tarif manquant</span>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Properties list */}
      {properties.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16">
            <Home className="h-12 w-12 text-muted-foreground/30 mb-4" />
            <p className="text-lg font-medium mb-1">Aucun bien saisonnier</p>
            <p className="text-sm text-muted-foreground mb-6">
              Ajoutez votre premier bien en location courte durée
            </p>
            <Button asChild className="gap-1.5">
              <Link href="/saisonnier/nouveau">
                <Plus className="h-4 w-4" />
                Ajouter un bien
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {properties.map((prop) => {
            const propertyYearStats = computeSeasonalYearStats(prop.bookings, year);
            const yearRevenue = propertyYearStats.netRevenue;
            const yearNights = propertyYearStats.nights;
            const occupancyRate = propertyYearStats.occupancyRate;
            const basePrice = prop.pricing[0]?.pricePerNight;
            const currentBooking = prop.bookings.find(
              (b) => (b.status === "CONFIRMED" || b.status === "CHECKED_IN") &&
                new Date(b.checkIn) <= new Date() &&
                new Date(b.checkOut) >= new Date()
            );

            return (
              <Link key={prop.id} href={`/saisonnier/${prop.id}`}>
                <Card className="hover:shadow-brand-lg transition-shadow cursor-pointer h-full">
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-base">{prop.name}</CardTitle>
                      {currentBooking ? (
                        <Badge className="bg-success text-success-foreground text-xs">Occupé</Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs">Disponible</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {PROPERTY_TYPE_LABELS[prop.propertyType]} · {prop.city}
                    </p>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex items-center gap-4 text-sm">
                      <span className="flex items-center gap-1 text-muted-foreground">
                        <BedDouble className="h-3.5 w-3.5" />
                        {prop.bedrooms} ch.
                      </span>
                      <span className="text-muted-foreground">
                        {prop.capacity} pers.
                      </span>
                      {basePrice && (
                        <span className="ml-auto font-semibold tabular-nums">
                          {formatCurrency(basePrice)}/nuit
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        {yearNights} nuitées
                      </span>
                      <span className="flex items-center gap-1">
                        <TrendingUp className="h-3 w-3" />
                        {occupancyRate}% occupation
                      </span>
                    </div>

                    {/* Occupancy bar */}
                    <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-brand-gradient-soft transition-all"
                        style={{ width: `${Math.min(100, occupancyRate)}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs text-muted-foreground">Revenu net</span>
                      <span className="text-sm font-bold tabular-nums">{formatCurrency(yearRevenue)}</span>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
