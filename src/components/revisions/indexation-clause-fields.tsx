"use client";

import { AlertTriangle, Info } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { parseNumberInput } from "@/lib/number-input";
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

/** Jurisprudence citée dans l'alerte « hausse uniquement » (bail commercial). */
const UP_ONLY_CASE_LAW_SHORT = "Cass. 3e civ., 14/01/2016 et 29/11/2018";

/**
 * Clauses particulières d'indexation : hausse uniquement, plancher et plafond
 * contractuels de variation par révision. Utilisable en mode contrôlé
 * (`onUpOnlyChange`…) ou non contrôlé (`default*`, lecture via FormData : les
 * champs portent les noms `indexationUpOnly`, `indexationFloorPct`,
 * `indexationCapPct`). Plancher et plafond sont saisis en texte (virgule
 * acceptée) : l'appelant les convertit à l'envoi avec `numberOrNull`
 * (src/lib/number-input.ts) — en non contrôlé, la valeur lue dans le FormData
 * peut contenir une virgule. Le message sous le champ ne bloque rien : l'appelant
 * bloque l'envoi avec `checkIndexationClauseInput` (src/lib/indexation-clause-input.ts).
 */
export function IndexationSpecialClauseFields({
  regime,
  upOnly,
  onUpOnlyChange,
  floorPct,
  onFloorPctChange,
  capPct,
  onCapPctChange,
  defaultUpOnly,
  defaultFloorPct,
  defaultCapPct,
}: {
  /** Régime effectif (aide contextuelle) */
  regime: IndexationRegimeValue | null;
  upOnly?: boolean;
  onUpOnlyChange?: (value: boolean) => void;
  floorPct?: string;
  onFloorPctChange?: (value: string) => void;
  capPct?: string;
  onCapPctChange?: (value: string) => void;
  defaultUpOnly?: boolean;
  defaultFloorPct?: number | null;
  defaultCapPct?: number | null;
}) {
  const controlled = onUpOnlyChange !== undefined;
  const upOnlyValue = controlled ? Boolean(upOnly) : Boolean(defaultUpOnly);
  const floorValue = controlled ? floorPct ?? "" : defaultFloorPct != null ? String(defaultFloorPct) : "";
  const capValue = controlled ? capPct ?? "" : defaultCapPct != null ? String(defaultCapPct) : "";
  const floorParsed = parseNumberInput(floorValue);
  const capParsed = parseNumberInput(capValue);
  // Saisie illisible (« 2a ») ou hors bornes : signalée sous le champ.
  const floorInvalid = floorParsed !== null && (Number.isNaN(floorParsed) || floorParsed < -50 || floorParsed > 50);
  const capInvalid = capParsed !== null && (Number.isNaN(capParsed) || capParsed < -50 || capParsed > 50);
  const floorNum = floorParsed === null || Number.isNaN(floorParsed) ? null : floorParsed;
  const capNum = capParsed === null || Number.isNaN(capParsed) ? null : capParsed;
  const isHabitation = regime === "LOI_1989";
  const isCommercial = regime === "ECHELLE_MOBILE" || regime === "REVISION_TRIENNALE";
  const upOnlyRisk = isCommercial && controlled && (upOnlyValue || (floorNum !== null && floorNum >= 0));
  const floorAboveCap = controlled && floorNum !== null && capNum !== null && floorNum > capNum;
  // aria-invalid : saisie illisible ou hors bornes, ou plancher > plafond (les deux champs).
  const floorAriaInvalid = floorInvalid || floorAboveCap;
  const capAriaInvalid = capInvalid || floorAboveCap;

  return (
    <div className="space-y-3 rounded-md border border-dashed p-3">
      <div>
        <p className="text-sm font-medium">Clauses particulières</p>
        <p className="text-xs text-muted-foreground">
          Bornes de variation prévues au bail, appliquées à chaque révision après les plafonds légaux (le plus
          restrictif l&apos;emporte).
        </p>
      </div>
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          id="indexationUpOnly"
          name="indexationUpOnly"
          {...(controlled
            ? { checked: upOnlyValue, onChange: (e: React.ChangeEvent<HTMLInputElement>) => onUpOnlyChange(e.target.checked) }
            : { defaultChecked: upOnlyValue })}
          className="mt-0.5 h-4 w-4 rounded border-input"
        />
        <div className="space-y-0.5">
          <Label htmlFor="indexationUpOnly">Indexation à la hausse uniquement</Label>
          <p className="text-xs text-muted-foreground">
            {isHabitation
              ? "Sans effet en habitation (loi 1989) : la baisse de l'IRL s'applique au loyer."
              : `Le loyer n'est jamais révisé à la baisse. En bail commercial, une telle clause est réputée non écrite (${UP_ONLY_CASE_LAW_SHORT}) : elle est appliquée au calcul mais signalée à chaque révision.`}
          </p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="indexationFloorPct">Plancher de variation par révision (%)</Label>
          <Input
            id="indexationFloorPct"
            name="indexationFloorPct"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ex : -2"
            aria-invalid={floorAriaInvalid || undefined}
            aria-describedby={floorInvalid ? "indexationFloorPct-error" : floorAboveCap ? "indexationBounds-error" : undefined}
            {...(controlled
              ? { value: floorValue, onChange: (e: React.ChangeEvent<HTMLInputElement>) => onFloorPctChange?.(e.target.value) }
              : { defaultValue: floorValue })}
          />
          <p className="text-xs text-muted-foreground">
            {isHabitation
              ? "Ignoré en habitation : le loyer suit la variation de l'IRL."
              : "Variation minimale à chaque révision (négatif : baisse limitée). Jamais au-delà d'un plafond légal."}
          </p>
          {floorInvalid && (
            <p id="indexationFloorPct-error" className="text-xs text-destructive">
              Saisissez un pourcentage entre -50 et 50 (ex. -2 ou -1,5).
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="indexationCapPct">Plafond de variation par révision (%)</Label>
          <Input
            id="indexationCapPct"
            name="indexationCapPct"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ex : 3"
            aria-invalid={capAriaInvalid || undefined}
            aria-describedby={capInvalid ? "indexationCapPct-error" : floorAboveCap ? "indexationBounds-error" : undefined}
            {...(controlled
              ? { value: capValue, onChange: (e: React.ChangeEvent<HTMLInputElement>) => onCapPctChange?.(e.target.value) }
              : { defaultValue: capValue })}
          />
          <p className="text-xs text-muted-foreground">Variation maximale à chaque révision (tous régimes).</p>
          {capInvalid && (
            <p id="indexationCapPct-error" className="text-xs text-destructive">
              Saisissez un pourcentage entre -50 et 50 (ex. 3 ou 2,5).
            </p>
          )}
        </div>
      </div>
      {floorAboveCap && (
        <p id="indexationBounds-error" className="text-xs text-destructive">
          Le plancher doit être inférieur ou égal au plafond.
        </p>
      )}
      {upOnlyRisk && (
        <p className="flex gap-1.5 rounded-md border border-warning-border bg-warning-soft/50 p-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Clause empêchant toute baisse : réputée non écrite en bail commercial ({UP_ONLY_CASE_LAW_SHORT}). Elle sera
          appliquée mais signalée à chaque révision ; faites-la valider juridiquement.
        </p>
      )}
    </div>
  );
}

/**
 * Champs de la clause d'indexation communs aux formulaires de bail (rapide,
 * complet) : régime d'indexation, locataire PME, indice de comparaison, avec
 * une aide contextuelle selon le type de bail et l'indice. Les clauses
 * particulières (hausse uniquement, plancher, plafond) sont affichées si les
 * gestionnaires correspondants sont fournis.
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
  indexationUpOnly,
  onIndexationUpOnlyChange,
  indexationFloorPct,
  onIndexationFloorPctChange,
  indexationCapPct,
  onIndexationCapPctChange,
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
  indexationUpOnly?: boolean;
  onIndexationUpOnlyChange?: (value: boolean) => void;
  indexationFloorPct?: string;
  onIndexationFloorPctChange?: (value: string) => void;
  indexationCapPct?: string;
  onIndexationCapPctChange?: (value: string) => void;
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
      {onIndexationUpOnlyChange && (
        <IndexationSpecialClauseFields
          regime={effective}
          upOnly={indexationUpOnly}
          onUpOnlyChange={onIndexationUpOnlyChange}
          floorPct={indexationFloorPct}
          onFloorPctChange={onIndexationFloorPctChange}
          capPct={indexationCapPct}
          onCapPctChange={onIndexationCapPctChange}
        />
      )}
    </div>
  );
}
