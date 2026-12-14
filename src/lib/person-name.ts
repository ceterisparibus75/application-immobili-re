/**
 * Découpe un nom complet « Prénom Nom » quand le compte n'a pas de prénom et
 * de nom distincts (inscription par fournisseur externe, anciens comptes).
 */
export function splitFullName(fullName: string | null | undefined): { firstName: string; lastName: string } {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}
