"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter, useParams } from "next/navigation";
import { updateBuilding } from "@/actions/building";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { BUILDING_TYPES } from "@/lib/constants";
import { ArrowLeft, Calculator, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";
import { checkNumberFields, numberOr, numberOrNull } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import type { BuildingType } from "@/generated/prisma/client";

type Building = {
  id: string;
  name: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  postalCode: string;
  buildingType: BuildingType;
  yearBuilt: number | null;
  totalArea: number | null;
  marketValue: number | null;
  netBookValue: number | null;
  acquisitionPrice: number | null;
  acquisitionFees: number | null;
  acquisitionTaxes: number | null;
  acquisitionOtherCosts: number | null;
  acquisitionDate: string | null;
  worksCost: number | null;
  description: string | null;
};

export default function ModifierImmeubleePage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();
  const [isLoading, setIsLoading] = useState(false);
  const [isFetching, setIsFetching] = useState(true);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  const [building, setBuilding] = useState<Building | null>(null);
  const [acqPrice, setAcqPrice] = useState("");
  const [acqFees, setAcqFees] = useState("");
  const [acqTaxes, setAcqTaxes] = useState("");
  const [acqOther, setAcqOther] = useState("");
  const [worksCost, setWorksCost] = useState("");
  const acqTotal = useMemo(
    () =>
      numberOr(acqPrice, 0) +
      numberOr(acqFees, 0) +
      numberOr(acqTaxes, 0) +
      numberOr(acqOther, 0),
    [acqPrice, acqFees, acqTaxes, acqOther]
  );
  const totalCost = acqTotal + numberOr(worksCost, 0);

  useEffect(() => {
    async function fetchBuilding() {
      try {
        const res = await fetch(`/api/buildings/${params.id}`);
        if (res.ok) {
          const json = await res.json() as { data: Building };
          const b = json.data;
          setBuilding(b);
          setAcqPrice(b.acquisitionPrice != null ? String(b.acquisitionPrice) : "");
          setAcqFees(b.acquisitionFees != null ? String(b.acquisitionFees) : "");
          setAcqTaxes(b.acquisitionTaxes != null ? String(b.acquisitionTaxes) : "");
          setAcqOther(b.acquisitionOtherCosts != null ? String(b.acquisitionOtherCosts) : "");
          setWorksCost(b.worksCost != null ? String(b.worksCost) : "");
        }
      } finally {
        setIsFetching(false);
      }
    }
    void fetchBuilding();
  }, [params.id]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety) {
      setError("Aucune société sélectionnée");
      return;
    }

    setError("");
    setErrorField(null);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Saisies numériques en texte (virgule acceptée) : contrôlées et converties à l'envoi.
    const numberError = checkNumberFields([
      { id: "yearBuilt", label: "Année de construction", value: data.yearBuilt ?? "", integer: true, min: 1800, max: new Date().getFullYear() },
      { id: "acquisitionPrice", label: "Prix d'acquisition", value: data.acquisitionPrice ?? "" },
      { id: "acquisitionFees", label: "Frais de notaire / frais d'acte", value: data.acquisitionFees ?? "" },
      { id: "acquisitionTaxes", label: "Droits de mutation / taxes", value: data.acquisitionTaxes ?? "" },
      { id: "acquisitionOtherCosts", label: "Autres frais", value: data.acquisitionOtherCosts ?? "" },
      { id: "worksCost", label: "Coût des travaux", value: data.worksCost ?? "", min: 0 },
      { id: "totalArea", label: "Surface totale", value: data.totalArea ?? "" },
      { id: "netBookValue", label: "Valeur comptable nette", value: data.netBookValue ?? "" },
    ]);
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }
    setIsLoading(true);

    const aqPrice = numberOr(data.acquisitionPrice ?? "", 0);
    const aqFees = numberOr(data.acquisitionFees ?? "", 0);
    const aqTaxes = numberOr(data.acquisitionTaxes ?? "", 0);
    const aqOther = numberOr(data.acquisitionOtherCosts ?? "", 0);
    const totalAcq = aqPrice + aqFees + aqTaxes + aqOther;

    const result = await updateBuilding(activeSociety.id, {
      id: params.id,
      name: data.name,
      addressLine1: data.addressLine1,
      addressLine2: data.addressLine2,
      city: data.city,
      postalCode: data.postalCode,
      country: data.country || "France",
      buildingType: data.buildingType as BuildingType,
      yearBuilt: numberOrNull(data.yearBuilt ?? "") ?? undefined,
      totalArea: numberOrNull(data.totalArea ?? "") ?? undefined,
      marketValue: totalAcq > 0 ? totalAcq : (numberOrNull(data.marketValue ?? "") ?? undefined),
      netBookValue: numberOrNull(data.netBookValue ?? "") ?? undefined,
      acquisitionPrice: aqPrice || undefined,
      acquisitionFees: aqFees || undefined,
      acquisitionTaxes: aqTaxes || undefined,
      acquisitionOtherCosts: aqOther || undefined,
      acquisitionDate: data.acquisitionDate || undefined,
      worksCost: numberOrNull(data.worksCost ?? "") ?? undefined,
      description: data.description,
    });

    setIsLoading(false);

    if (result.success) {
      router.push(`/patrimoine/immeubles/${params.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  if (isFetching) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!building) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        Immeuble introuvable
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-4">
        <Button aria-label="Retour" variant="ghost" size="icon" asChild>
          <Link href={`/patrimoine/immeubles/${params.id}`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Modifier l'immeuble
          </h1>
          <p className="text-muted-foreground">{building.name}</p>
        </div>
      </div>

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="whitespace-pre-line rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Identification</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="name">Nom de l'immeuble *</Label>
                <Input
                  id="name"
                  name="name"
                  defaultValue={building.name}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="buildingType">Type *</Label>
                <NativeSelect
                  id="buildingType"
                  name="buildingType"
                  options={[...BUILDING_TYPES]}
                  defaultValue={building.buildingType}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="yearBuilt">Année de construction</Label>
                <Input
                  id="yearBuilt"
                  name="yearBuilt"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-invalid={errorField === "yearBuilt" || undefined}
                  defaultValue={building.yearBuilt ?? ""}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Adresse</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="addressLine1">Adresse *</Label>
              <Input
                id="addressLine1"
                name="addressLine1"
                defaultValue={building.addressLine1}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="addressLine2">Complément d'adresse</Label>
              <Input
                id="addressLine2"
                name="addressLine2"
                defaultValue={building.addressLine2 ?? ""}
              />
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="postalCode">Code postal *</Label>
                <Input
                  id="postalCode"
                  name="postalCode"
                  maxLength={5}
                  defaultValue={building.postalCode}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="city">Ville *</Label>
                <Input
                  id="city"
                  name="city"
                  defaultValue={building.city}
                  required
                />
              </div>
            </div>
            <input type="hidden" name="country" value="France" />
          </CardContent>
        </Card>

        {/* Acquisition + Valeur vénale */}
        <Card>
          <CardHeader>
            <CardTitle>Acquisition</CardTitle>
            <CardDescription>Date et détail du coût d'acquisition</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="acquisitionDate">Date d'acquisition</Label>
                <Input
                  id="acquisitionDate"
                  name="acquisitionDate"
                  type="date"
                  defaultValue={
                    building.acquisitionDate
                      ? building.acquisitionDate.slice(0, 10)
                      : ""
                  }
                />
              </div>
            </div>

            <Separator />

            <div className="space-y-1">
              <p className="text-sm font-medium flex items-center gap-2">
                <Calculator className="h-4 w-4 text-primary" />
                Valeur vénale — détail
              </p>
              <p className="text-xs text-muted-foreground">
                Le total est calculé automatiquement et enregistré comme valeur vénale du bien.
              </p>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="acquisitionPrice">Prix d'acquisition (€)</Label>
                <Input
                  id="acquisitionPrice"
                  name="acquisitionPrice"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "acquisitionPrice" || undefined}
                  placeholder="0,00"
                  value={acqPrice}
                  onChange={(e) => setAcqPrice(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="acquisitionFees">Frais de notaire / frais d'acte (€)</Label>
                <Input
                  id="acquisitionFees"
                  name="acquisitionFees"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "acquisitionFees" || undefined}
                  placeholder="0,00"
                  value={acqFees}
                  onChange={(e) => setAcqFees(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="acquisitionTaxes">Droits de mutation / taxes (€)</Label>
                <Input
                  id="acquisitionTaxes"
                  name="acquisitionTaxes"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "acquisitionTaxes" || undefined}
                  placeholder="0,00"
                  value={acqTaxes}
                  onChange={(e) => setAcqTaxes(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="acquisitionOtherCosts">Autres frais (€)</Label>
                <Input
                  id="acquisitionOtherCosts"
                  name="acquisitionOtherCosts"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "acquisitionOtherCosts" || undefined}
                  placeholder="0,00"
                  value={acqOther}
                  onChange={(e) => setAcqOther(e.target.value)}
                />
              </div>
            </div>

            <Separator />

            {/* Coût des travaux */}
            <div className="space-y-2">
              <Label htmlFor="worksCost">Coût des travaux (€)</Label>
              <Input
                id="worksCost"
                name="worksCost"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "worksCost" || undefined}
                placeholder="0,00"
                value={worksCost}
                onChange={(e) => setWorksCost(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Montant total des travaux réalisés sur l'immeuble</p>
            </div>

            {/* Totaux calculés */}
            <div className="space-y-2">
              <div className="rounded-md bg-muted/50 border p-4 flex items-center justify-between">
                <span className="text-sm font-medium text-muted-foreground">Coût d'acquisition</span>
                <span className="text-base font-semibold tabular-nums">
                  {acqTotal > 0
                    ? acqTotal.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })
                    : "—"}
                </span>
              </div>
              <div className="rounded-md bg-primary/5 border border-primary/20 p-4 flex items-center justify-between">
                <span className="text-sm font-medium">Coût complet (acquisition + travaux)</span>
                <span className="text-lg font-bold text-primary">
                  {totalCost > 0
                    ? totalCost.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })
                    : "—"}
                </span>
              </div>
            </div>
            <input type="hidden" name="marketValue" value={acqTotal > 0 ? acqTotal : ""} />
          </CardContent>
        </Card>

        {/* Valorisation complémentaire */}
        <Card>
          <CardHeader>
            <CardTitle>Valorisation complémentaire</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="totalArea">Surface totale (m²)</Label>
                <Input
                  id="totalArea"
                  name="totalArea"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "totalArea" || undefined}
                  defaultValue={building.totalArea ?? ""}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="netBookValue">Valeur comptable nette (€)</Label>
                <Input
                  id="netBookValue"
                  name="netBookValue"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "netBookValue" || undefined}
                  defaultValue={building.netBookValue ?? ""}
                />
              </div>
            </div>
            <Separator />
            <div className="space-y-2">
              <Label htmlFor="description">Description / Notes</Label>
              <Textarea
                id="description"
                name="description"
                rows={3}
                defaultValue={building.description ?? ""}
              />
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3">
          <Button variant="outline" asChild>
            <Link href={`/patrimoine/immeubles/${params.id}`}>
              Annuler
            </Link>
          </Button>
          <Button type="submit" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enregistrement...
              </>
            ) : (
              "Enregistrer"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
