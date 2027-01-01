"use client";

import { useEffect, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { createMaintenance, maintenanceProviders } from "@/actions/maintenance";
import { getBuildingLotOptions } from "@/actions/lot";
import { NativeSelect } from "@/components/ui/native-select";
import { LOT_TYPE_LABELS } from "@/lib/lists/lot-list";
import type { LotType } from "@/generated/prisma/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";
import { checkNumberField, numberOrNull } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

export default function NouvelleMaintenancePage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  // Lots de l'immeuble : l'intervention peut viser un lot précis (synthèse
  // fiscale du lot) ou, par défaut, tout l'immeuble.
  const [lots, setLots] = useState<{ id: string; number: string; lotType: LotType }[]>([]);

  useEffect(() => {
    if (!activeSociety) return;
    let cancelled = false;
    getBuildingLotOptions(activeSociety.id, params.id)
      .then((rows) => {
        if (!cancelled) setLots(rows);
      })
      .catch(() => {
        // Sans liste, l'intervention reste rattachée à tout l'immeuble.
      });
    return () => {
      cancelled = true;
    };
  }, [activeSociety, params.id]);

  const [providers, setProviders] = useState<{ society: string; rows: Awaited<ReturnType<typeof maintenanceProviders>> }>();
  const society = activeSociety?.id;
  useEffect(() => {
    if (!society) return;
    let current = true;
    maintenanceProviders(society)
      .then(rows => { if (current) setProviders({ society, rows }); })
      .catch(() => { if (current) setProviders(undefined); });
    return () => { current = false; };
  }, [society]);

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

    // Montant saisi en texte (virgule acceptée) : contrôlé et converti à l'envoi.
    const costError = checkNumberField({ id: "cost", label: "Montant TTC", value: data.cost ?? "", min: 0 });
    if (costError) {
      setError(costError.message);
      setErrorField(costError.id);
      return;
    }
    setIsLoading(true);

    const result = await createMaintenance(activeSociety.id, {
      buildingId: params.id,
      contactId: data.contactId || undefined,
      lotId: data.lotId || null,
      title: data.title,
      description: data.description,
      scheduledAt: data.scheduledAt || null,
      completedAt: data.completedAt || null,
      cost: numberOrNull(data.cost ?? "") ?? undefined,
      isPaid: data.isPaid === "on",
      notes: data.notes,
      nature:
        (data.nature as "ENTRETIEN_COURANT" | "GROSSE_REPARATION" | "AMELIORATION") ||
        "ENTRETIEN_COURANT",
    });

    setIsLoading(false);

    if (result.success) {
      router.push(`/patrimoine/immeubles/${params.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button aria-label="Retour" variant="ghost" size="icon" asChild>
          <Link href={`/patrimoine/immeubles/${params.id}`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Nouvelle intervention
          </h1>
          <p className="text-muted-foreground">
            Travaux, maintenance, sinistre...
          </p>
        </div>
      </div>

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-danger-soft border border-danger-border p-3 text-sm text-danger outline-none">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Intervention</CardTitle>
            <CardDescription>
              Travaux, réparation, maintenance préventive...
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="title">Titre *</Label>
              <Input
                id="title"
                name="title"
                placeholder="Ex: Réfection toiture, Remplacement chaudière..."
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="lotId">Lot concerné</Label>
              <NativeSelect
                id="lotId"
                name="lotId"
                defaultValue=""
                options={[
                  { value: "", label: "Tout l'immeuble" },
                  ...lots.map((lot) => ({
                    value: lot.id,
                    label: `Lot ${lot.number} — ${LOT_TYPE_LABELS[lot.lotType] ?? lot.lotType}`,
                  })),
                ]}
              />
              <p className="text-xs text-muted-foreground">
                Une intervention rattachée à un lot entre dans la synthèse fiscale de ce lot.
              </p>
            </div>

            {providers && providers.society === society && providers.rows.length > 0 && (
              <div className="space-y-2">
                <Label htmlFor="contactId">Prestataire (facultatif)</Label>
                <select id="contactId" key={society} name="contactId" className="block w-full rounded-md border bg-background p-2 text-sm">
                  <option value="">Sans prestataire</option>
                  {providers.rows.map(contact => <option key={contact.id} value={contact.id}>
                    {[contact.company, contact.name].filter(Boolean).join(" · ")}
                  </option>)}
                </select>
                <p className="text-sm text-muted-foreground">Ce rattachement ne prévient pas le prestataire.</p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="description">Description</Label>
              <Textarea
                id="description"
                name="description"
                rows={3}
                placeholder="Détails de l'intervention..."
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="scheduledAt">Date prévue</Label>
                <Input id="scheduledAt" name="scheduledAt" type="date" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="completedAt">Date de réalisation</Label>
                <Input id="completedAt" name="completedAt" type="date" />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="nature">Nature de l&apos;intervention</Label>
              <select
                id="nature"
                name="nature"
                defaultValue="ENTRETIEN_COURANT"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
              >
                <option value="ENTRETIEN_COURANT">
                  Entretien courant (art. 605 CC — usufruitier)
                </option>
                <option value="GROSSE_REPARATION">
                  Grosse réparation art. 606 CC (toiture, gros murs… — nu-propriétaire)
                </option>
                <option value="AMELIORATION">
                  Amélioration / extension (nu-propriétaire)
                </option>
              </select>
              <p className="text-xs text-muted-foreground">
                Détermine l&apos;imputation fiscale en cas de démembrement.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Coût</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="cost">Montant TTC (€)</Label>
                <Input
                  id="cost"
                  name="cost"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "cost" || undefined}
                  placeholder="0,00"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    name="isPaid"
                    className="h-4 w-4 rounded border-input"
                  />
                  <span className="text-sm">Facture payée</span>
                </label>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="notes">Notes internes</Label>
              <Textarea
                id="notes"
                name="notes"
                rows={2}
                placeholder="Prestataire, numéro de devis, garantie..."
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
              "Enregistrer l'intervention"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
