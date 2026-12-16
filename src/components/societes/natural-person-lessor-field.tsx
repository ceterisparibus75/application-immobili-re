"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NATURAL_PERSON_LESSOR_LABEL } from "@/lib/lessor-type";

/**
 * Case « Bailleur personne physique ou assimilé » de la fiche de la société
 * (décision du 16/12/2026) : durée de la reconduction tacite d'un bail
 * d'habitation vide et durée initiale minimale (art. 10 de la loi du 6 juillet
 * 1989 : 3 ans, sinon 6 ans).
 */
export function NaturalPersonLessorField({
  checked,
  onCheckedChange,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3 rounded-md border p-3">
      <Checkbox
        id="naturalPersonLessor"
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        className="mt-0.5"
      />
      <div className="space-y-1">
        <Label htmlFor="naturalPersonLessor" className="cursor-pointer">
          {NATURAL_PERSON_LESSOR_LABEL}
        </Label>
        <p className="text-xs text-muted-foreground">
          Bail d&apos;habitation vide : durée minimale et reconduction tacite de 3 ans si la case est cochée, de 6 ans
          sinon (bailleur personne morale), quelle que soit la durée initiale — art. 10 de la loi du 6 juillet 1989.
          Cochée d&apos;office pour une personne physique ou une entreprise individuelle ; à cocher pour un bailleur
          défini à l&apos;article 13 de cette loi.
        </p>
      </div>
    </div>
  );
}
