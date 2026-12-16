// Compte collectif des comptes auxiliaires (décision du 16/12/2026, audit A390).
//
// Un compte auxiliaire a un code qui ne commence pas par un chiffre de 1 à 9
// (LOC001, FOURN-EDF…) : sa classe ne se déduit pas du code. Il est rattaché à
// un compte collectif du plan (411000 locataires, 401000 fournisseurs…) dont la
// classe sert au bilan de gestion. Règles pures, sans accès à la base.

/** Code dont la classe ne se déduit pas du premier caractère. */
export function isAuxiliaryAccountCode(code: string): boolean {
  return !/^[1-9]/.test(code.trim());
}

export type CollectiveCodeCheck = { ok: true; code: string } | { ok: false; error: string };

/**
 * Valide un code de compte collectif : chiffres seulement, 3 à 10 caractères,
 * classe de bilan (1 à 5). Les espaces sont retirés.
 */
export function checkCollectiveAccountCode(input: string): CollectiveCodeCheck {
  const code = input.replace(/\s/g, "");
  if (!/^\d{3,10}$/.test(code)) {
    return { ok: false, error: `Compte collectif « ${input.trim()} » invalide : 3 à 10 chiffres attendus (ex. 411000)` };
  }
  if (!/^[1-5]/.test(code)) {
    return { ok: false, error: `Compte collectif ${code} invalide : un compte collectif est un compte de bilan (classes 1 à 5)` };
  }
  return { ok: true, code };
}

/** Classe (premier chiffre) d'un collectif valide, null sinon. */
export function collectiveAccountClass(collectiveCode: string | null | undefined): string | null {
  if (!collectiveCode) return null;
  const check = checkCollectiveAccountCode(collectiveCode);
  return check.ok ? check.code[0] : null;
}

const TENANT_PATTERN = { code: /^(LOC|CLI)/i, label: /locataire|client/i };
const SUPPLIER_PATTERN = { code: /^(FOU|FRN)/i, label: /fournisseur/i };

function preferExisting(prefix: string, fallback: string, existingCodes: readonly string[]): string {
  const match = [...existingCodes].filter((code) => code.trim().startsWith(prefix)).sort()[0];
  return match ? match.trim() : fallback;
}

/**
 * Collectif proposé pour un compte auxiliaire : 411 pour un locataire ou un
 * client (LOC…, CLI…, « locataire »), 401 pour un fournisseur (FOU…, FRN…,
 * « fournisseur ») ; le compte du plan commençant par ce préfixe s'il existe,
 * sinon 411000 / 401000. Null si rien ne permet de proposer (choix laissé à
 * l'utilisateur). La proposition reste modifiable.
 */
export function suggestCollectiveAccount(
  code: string,
  label: string | null | undefined,
  existingCodes: readonly string[] = []
): string | null {
  const text = label ?? "";
  if (TENANT_PATTERN.code.test(code.trim()) || TENANT_PATTERN.label.test(text)) {
    return preferExisting("411", "411000", existingCodes);
  }
  if (SUPPLIER_PATTERN.code.test(code.trim()) || SUPPLIER_PATTERN.label.test(text)) {
    return preferExisting("401", "401000", existingCodes);
  }
  return null;
}

export type CollectiveOption = { code: string; label: string };

/**
 * Collectifs proposés dans les listes de choix : comptes de tiers (classe 4) du
 * plan, plus 411000 et 401000 s'ils n'y figurent pas.
 */
export function collectiveAccountOptions(accounts: ReadonlyArray<{ code: string; label: string }>): CollectiveOption[] {
  const options = new Map<string, string>();
  for (const account of accounts) {
    const code = account.code.trim();
    if (/^4\d{2,9}$/.test(code)) options.set(code, account.label);
  }
  if (![...options.keys()].some((code) => code.startsWith("411"))) options.set("411000", "Locataires");
  if (![...options.keys()].some((code) => code.startsWith("401"))) options.set("401000", "Fournisseurs");
  return [...options.entries()]
    .map(([code, label]) => ({ code, label }))
    .sort((a, b) => a.code.localeCompare(b.code));
}
