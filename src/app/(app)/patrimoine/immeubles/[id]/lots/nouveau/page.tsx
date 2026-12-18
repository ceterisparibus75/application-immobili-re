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
import { checkNumberFields, numberOr, numberOrNull } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import type { LotType } from "@/generated/prisma/client";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { useConfirm } from "@/components/ui/confirm-dialog";

export default function NouveauLotPage() {
  const confirmEndOfPeriod = useConfirm();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);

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
      { id: "area", label: "Surface privative", value: data.area ?? "", required: true, min: 0 },
      { id: "commonShares", label: "Tantièmes", value: data.commonShares ?? "", integer: true, min: 0 },
      { id: "marketRentValue", label: "Valeur locative de marché", value: data.marketRentValue ?? "", min: 0 },
      { id: "currentRent", label: "Loyer pratiqué", value: data.currentRent ?? "", min: 0 },
    ]);
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }
    setIsLoading(true);

    const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => createLot(activeSociety.id, {
      buildingId: params.id,
      number: data.number,
      lotType: data.lotType as LotType,
      area: numberOr(data.area ?? "", 0),
      commonShares: numberOrNull(data.commonShares ?? "") ?? undefined,
      floor: data.floor,
      position: data.position,
      description: data.description,
      status: (data.status as "OCCUPE" | "VACANT" | "EN_TRAVAUX" | "RESERVE") || "VACANT",
      fiscalRegime: (data.fiscalRegime as "MICRO_FONCIER" | "REEL_FONCIER" | "LMNP_MICRO_BIC" | "LMNP_REEL" | "LMP" | "MEUBLE_TOURISME" | "") || undefined,
      marketRentValue: numberOrNull(data.marketRentValue ?? "") ?? undefined,
      currentRent: numberOrNull(data.currentRent ?? "") ?? undefined,
      // Valeur issue du select A–G (ou vide) ; revalidée par dpeClassSchema côté serveur.
      dpeClass: (data.dpeClass || null) as "A" | "B" | "C" | "D" | "E" | "F" | "G" | null,
    },
      { acceptEndOfPeriodWarning }), confirmEndOfPeriod);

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
        <Button aria-label="Retour" variant="ghost" size="icon" asChild>
          <Link href={`/patrimoine/immeubles/${params.id}`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Nouveau lot</h1>
          <p className="text-muted-foreground">
            Ajouter un lot à cet immeuble
          </p>
        </div>
      </div>

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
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
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "area" || undefined}
                  placeholder="0,00"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="commonShares">Tantièmes</Label>
                <Input
                  id="commonShares"
                  name="commonShares"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-invalid={errorField === "commonShares" || undefined}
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
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "marketRentValue" || undefined}
                  placeholder="0,00"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="currentRent">Loyer pratiqué (€ HT/mois)</Label>
                <Input
                  id="currentRent"
                  name="currentRent"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "currentRent" || undefined}
                  placeholder="0,00"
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
              <p className="text-xs text-muted-foreground">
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
          <Button variant="outline" asChild>
            <Link href={`/patrimoine/immeubles/${params.id}`}>
              Annuler
            </Link>
          </Button>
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
