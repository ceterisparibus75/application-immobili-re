"use client";

import type { CollectiveOption } from "@/lib/accounting-collective";

/**
 * Choix du compte collectif d'un compte auxiliaire (décision du 16/12/2026,
 * audit A390) : comptes de tiers du plan, « Non rattaché » en tête. Une valeur
 * absente de la liste (collectif saisi ailleurs) reste affichée.
 */
export function CollectiveAccountSelect({
  value,
  options,
  onChange,
  disabled,
  id,
  ariaLabel,
  className,
}: {
  value: string;
  options: CollectiveOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const all = value && !options.some((option) => option.code === value) ? [{ code: value, label: "" }, ...options] : options;
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={
        "flex h-8 rounded-md border border-input bg-transparent px-2 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring " +
        (className ?? "w-56")
      }
    >
      <option value="">Non rattaché</option>
      {all.map((option) => (
        <option key={option.code} value={option.code}>
          {option.label ? `${option.code} — ${option.label}` : option.code}
        </option>
      ))}
    </select>
  );
}
