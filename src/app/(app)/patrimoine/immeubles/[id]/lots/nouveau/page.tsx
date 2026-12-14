"use client";

import { useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { createLot } from "@/actions/lot";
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
import { LOT_TYPES, LOT_STATUSES, FISCAL_REGIMES } from "@/lib/constants";
import { ArrowLeft, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";

export default function NouveauLotPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety) {
      setError("Aucune société sélectionnée");
      return;
    }

    setError("");
    setIsLoading(true);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    const result = await createLot(activeSociety.id, {
      buildingId: params.id,
      number: data.number,
      lotType: data.lotType as
        | "LOCAL_COMMERCIAL"
        | "BUREAUX"
        | "LOCAL_ACTIVITE"
        | "RESERVE"
        | "PARKING"
        | "CAVE"
        | "TERRASSE"
        | "ENTREPOT"
        | "APPARTEMENT",
      area: parseFloat(data.area),
      commonShares: data.commonShares ? parseInt(data.commonShares) : undefined,
      floor: data.floor,
      position: data.position,
      description: data.description,
      status: (data.status as "OCCUPE" | "VACANT" | "EN_TRAVAUX" | "RESERVE") || "VACANT",
      fiscalRegime: (data.fiscalRegime as "MICRO_FONCIER" | "REEL_FONCIER" | "LMNP_MICRO_BIC" | "LMNP_REEL" | "LMP" | "MEUBLE_TOURISME" | "") || undefined,
      marketRentValue: data.marketRentValue ? parseFloat(data.marketRentValue) : undefined,
      currentRent: data.currentRent ? parseFloat(data.currentRent) : undefined,
      // Valeur issue du select A–G (ou vide) ; revalidée par dpeClassSchema côté serveur.
      dpeClass: (data.dpeClass || null) as "A" | "B" | "C" | "D" | "E" | "F" | "G" | null,
    });

    setIsLoading(false);

    if (result.success && result.data) {
      router.push(`/patrimoine/immeubles/${params.id}/lots/${result.data.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-4">
        <Link href={`/patrimoine/immeubles/${params.id}`}>
          <Button aria-label="Retour" variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Nouveau lot</h1>
          <p className="text-muted-foreground">
            Ajouter un lot à cet immeuble
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Identification */}
        <Card>
          <CardHeader>
            <CardTitle>Identification du lot</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="number">Numéro de lot *</Label>
                <Input
                  id="number"
                  name="number"
                  placeholder="Ex: 101, A1, RDC-01"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="lotType">Type *</Label>
                <NativeSelect
                  id="lotType"
                  name="lotType"
                  options={[...LOT_TYPES]}
                  required
                />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="floor">Étage</Label>
                <Input
                  id="floor"
                  name="floor"
                  placeholder="Ex: RDC, 1, 2"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="position">Position</Label>
                <Input
                  id="position"
                  name="position"
                  placeholder="Ex: Aile gauche, Façade"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="status">Statut</Label>
                <NativeSelect
                  id="status"
                  name="status"
                  options={[...LOT_STATUSES]}
                  defaultValue="VACANT"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Surface et tantièmes */}
        <Card>
          <CardHeader>
            <CardTitle>Surface et charges</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="area">Surface privative (m²) *</Label>
                <Input
                  id="area"
                  name="area"
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="0.00"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="commonShares">Tantièmes</Label>
                <Input
                  id="commonShares"
                  name="commonShares"
                  type="number"
                  min={0}
                  placeholder="0"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Loyer */}
        <Card>
          <CardHeader>
            <CardTitle>Valeur locative</CardTitle>
            <CardDescription>
              Informations sur le loyer pratiqué ou de marché
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="marketRentValue">
                  Valeur locative de marché (€ HT/mois)
                </Label>
                <Input
                  id="marketRentValue"
                  name="marketRentValue"
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="currentRent">Loyer pratiqué (€ HT/mois)</Label>
                <Input
                  id="currentRent"
                  name="currentRent"
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="space-y-2 md:w-1/2">
              <Label htmlFor="dpeClass">Classe DPE (logement)</Label>
              <NativeSelect
                id="dpeClass"
                name="dpeClass"
                options={[
                  { value: "", label: "Non renseignée (déduite du diagnostic DPE)" },
                  ...["A", "B", "C", "D", "E", "F", "G"].map((c) => ({ value: c, label: c })),
                ]}
                defaultValue=""
              />
              <p className="text-xs text-muted-foreground">
                Classes F et G : loyer gelé (aucune révision possible depuis le 24/08/2022).
              </p>
            </div>

            <Separator />

            <div className="space-y-2">
              <Label htmlFor="fiscalRegime">Régime fiscal du lot</Label>
              <NativeSelect
                id="fiscalRegime"
                name="fiscalRegime"
                options={[{ value: "", label: "Hérité de la société" }, ...FISCAL_REGIMES]}
              />
              <p className="text-[11px] text-muted-foreground">
                Si different du regime de la societe (ex: un lot en LMNP et un autre en location nue).
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Description / Notes</Label>
              <Textarea
                id="description"
                name="description"
                rows={2}
                placeholder="Informations complémentaires sur le lot..."
              />
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3">
          <Link href={`/patrimoine/immeubles/${params.id}`}>
            <Button variant="outline" type="button">
              Annuler
            </Button>
          </Link>
          <Button type="submit" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Création...
              </>
            ) : (
              "Créer le lot"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
