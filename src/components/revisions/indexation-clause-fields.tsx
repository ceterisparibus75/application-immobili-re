"use client";

import { Info } from "lucide-react";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { resolveLeaseIndexationRegime, type IndexationRegimeValue } from "@/validations/lease";

export type ComparisonIndexModeValue = "PUBLIE_A_ECHEANCE" | "MEME_TRIMESTRE_A_PARUTION";

const REGIME_LABELS: Record<IndexationRegimeValue, string> = {
  LOI_1989: "Loi 1989 (habitation)",
  ECHELLE_MOBILE: "Clause d'échelle mobile",
  REVISION_TRIENNALE: "Révision triennale",
  CONTRACTUEL: "Contractuel",
};

const REGIME_HELP: Record<IndexationRegimeValue, string> = {
  LOI_1989:
    "Révision annuelle selon l'IRL (art. 17-1 de la loi du 6 juillet 1989) : variation d'une année seulement, effet à la date de la demande, pas de rétroactivité. Fréquence 12 mois.",
  ECHELLE_MOBILE:
    "Indexation automatique à chaque échéance selon la clause du bail, échéances manquées cumulées. Au-delà de +25 % depuis la dernière fixation, révision judiciaire possible (L. 145-39).",
  REVISION_TRIENNALE:
    "Révision légale sur demande, tous les 3 ans au moins (fréquence ≥ 36 mois), plafonnée à la variation de l'indice, effet à la date de la demande faite par LRAR ou acte (L. 145-37/38).",
  CONTRACTUEL:
    "Indexation selon la clause du bail, hors statuts habitation et commercial (bail professionnel, emphytéose, bail à taux fixe…).",
};

const COMPARISON_HELP: Record<ComparisonIndexModeValue, string> = {
  PUBLIE_A_ECHEANCE:
    "À chaque échéance, on retient le dernier indice publié du trimestre de référence. C'est le cas général.",
  MEME_TRIMESTRE_A_PARUTION:
    "À choisir si l'indice de base n'était pas encore publié à la signature : la révision attend la parution du même trimestre de l'année suivante au lieu d'être sans effet.",
};

/**
 * Champs de la clause d'indexation communs aux formulaires de bail (rapide,
 * complet) : régime d'indexation, locataire PME, indice de comparaison, avec
 * une aide contextuelle selon le type de bail et l'indice.
 */
export function IndexationClauseFields({
  leaseType,
  indexType,
  regime,
  onRegimeChange,
  tenantIsSme,
  onTenantIsSmeChange,
  comparisonIndexMode,
  onComparisonIndexModeChange,
  onSuggestFrequency,
}: {
  leaseType: string;
  indexType: string;
  regime: IndexationRegimeValue | "";
  onRegimeChange: (value: IndexationRegimeValue | "") => void;
  tenantIsSme: boolean;
  onTenantIsSmeChange: (value: boolean) => void;
  comparisonIndexMode: ComparisonIndexModeValue | "";
  onComparisonIndexModeChange: (value: ComparisonIndexModeValue | "") => void;
  /** Fréquence imposée par le régime choisi (12 mois en loi 1989, 36 en triennale) */
  onSuggestFrequency?: (months: number) => void;
}) {
  if (!indexType) return null;
  const deduced = resolveLeaseIndexationRegime(null, leaseType);
  const effective = resolveLeaseIndexationRegime(regime || null, leaseType);
  const isFixed = indexType === "POURCENTAGE_FIXE";
  const showSme = indexType === "ILC" || effective === "ECHELLE_MOBILE" || effective === "REVISION_TRIENNALE";

  return (
    <div className="space-y-4 rounded-md border bg-muted/20 p-3">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="indexationRegime">Régime d&apos;indexation</Label>
          <NativeSelect
            id="indexationRegime"
            value={regime}
            onChange={(e) => {
              const value = e.target.value as IndexationRegimeValue | "";
              onRegimeChange(value);
              const next = resolveLeaseIndexationRegime(value || null, leaseType);
              if (next === "LOI_1989") onSuggestFrequency?.(12);
              if (next === "REVISION_TRIENNALE") onSuggestFrequency?.(36);
            }}
            options={[
              { value: "", label: `Déduit du type de bail (${REGIME_LABELS[deduced]})` },
              ...(Object.keys(REGIME_LABELS) as IndexationRegimeValue[]).map((value) => ({
                value,
                label: REGIME_LABELS[value],
              })),
            ]}
          />
          <p className="flex gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3 w-3 shrink-0" />
            {REGIME_HELP[effective]}
          </p>
        </div>
        {!isFixed && (
          <div className="space-y-2">
            <Label htmlFor="comparisonIndexMode">Indice de comparaison</Label>
            <NativeSelect
              id="comparisonIndexMode"
              value={comparisonIndexMode}
              onChange={(e) => onComparisonIndexModeChange(e.target.value as ComparisonIndexModeValue | "")}
              options={[
                { value: "", label: "Dernier publié à l'échéance (défaut)" },
                { value: "MEME_TRIMESTRE_A_PARUTION", label: "Même trimestre N+1, à parution" },
              ]}
            />
            <p className="flex gap-1.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3 w-3 shrink-0" />
              {COMPARISON_HELP[comparisonIndexMode || "PUBLIE_A_ECHEANCE"]}
            </p>
          </div>
        )}
      </div>
      {showSme && (
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            id="tenantIsSme"
            checked={tenantIsSme}
            onChange={(e) => onTenantIsSmeChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-input"
          />
          <div className="space-y-0.5">
            <Label htmlFor="tenantIsSme">Locataire PME</Label>
            <p className="text-xs text-muted-foreground">
              Plafonnement de la variation annuelle de l&apos;ILC à 3,5 % pour les trimestres T2 2022 à T1 2024 (loi
              n° 2022-1158, art. 14). Sans effet sur l&apos;ILAT.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
