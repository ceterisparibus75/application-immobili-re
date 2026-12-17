"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { IS_FURNISHED_LABEL, SUBLEASE_ESTIMATE_NOTE } from "@/lib/lease-furnished";

/**
 * Case « Logement meublé » d'une colocation ou d'une sous-location (décision du
 * 16/12/2026) : règle de reconduction tacite, durée minimale et dépôt de garantie
 * (meublé : 1 an et 2 mois ; vide : 3 ou 6 ans selon le bailleur et 1 mois).
 * `value` null = non renseigné (bail antérieur) : la case reste décochée et un
 * bouton confirme un logement vide. Sous-location : durées et reconduction présentées
 * comme une estimation (décision du 17/12/2026, art. 8), sans plafond de dépôt.
 */
export function IsFurnishedField({
  value,
  onChange,
  leaseType,
}: {
  value: boolean | null;
  onChange: (value: boolean) => void;
  leaseType?: string | null;
}) {
  return (
    <div className="flex items-start gap-3 rounded-md border p-3">
      <Checkbox
        id="isFurnished"
        checked={value === true}
        onCheckedChange={(checked) => onChange(checked === true)}
        className="mt-0.5"
      />
      <div className="space-y-1">
        <Label htmlFor="isFurnished" className="cursor-pointer">
          {IS_FURNISHED_LABEL}
        </Label>
        {leaseType === "SOUS_LOCATION" ? (
          <p className="text-xs text-muted-foreground">
            Cochée : meublé (durée et reconduction d&apos;un an). Décochée : vide (3 ans, ou 6 ans pour un bailleur
            personne morale). Durées et terme : {SUBLEASE_ESTIMATE_NOTE}.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Cochée : meublé (durée minimale et reconduction d&apos;un an, dépôt de 2 mois au plus). Décochée : vide (3 ans,
            ou 6 ans pour un bailleur personne morale ; dépôt d&apos;un mois au plus).
          </p>
        )}
        {value === null && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-warning">
            <span>Logement meublé non renseigné : terme à vérifier.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => onChange(false)}>
              Logement vide
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
