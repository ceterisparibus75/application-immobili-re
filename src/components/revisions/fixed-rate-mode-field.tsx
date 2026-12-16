"use client";

import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { FIXED_RATE_MODE_HINT, FIXED_RATE_MODE_OPTIONS } from "@/lib/labels/fixed-rate-mode";

/**
 * Choix du mode d'application du taux fixe (A194), affiché seulement pour un
 * bail à taux fixe. Contrôlé (`value`/`onChange`) ou non contrôlé (`name`/`defaultValue`).
 */
export function FixedRateModeField({
  id = "fixedRateMode",
  name,
  value,
  defaultValue,
  onChange,
}: {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Taux fixe appliqué</Label>
      <NativeSelect
        id={id}
        name={name}
        options={FIXED_RATE_MODE_OPTIONS}
        {...(value !== undefined ? { value } : { defaultValue: defaultValue ?? "PAR_REVISION" })}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      />
      <p className="text-xs text-muted-foreground">{FIXED_RATE_MODE_HINT}</p>
    </div>
  );
}
