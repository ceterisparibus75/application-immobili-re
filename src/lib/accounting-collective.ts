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

/**
 * Collectif SAISI (rattachement dans le plan comptable, choix à l'import) :
 * code valide ET compte de tiers (classe 4), comme les listes de l'écran
 * (décision du 16/12/2026, relecture A389). `checkCollectiveAccountCode` reste
 * la règle de LECTURE (classes 1 à 5) : un collectif déjà enregistré hors
 * classe 4 garde sa classe au bilan.
 */
export function checkTiersCollectiveAccountCode(input: string): CollectiveCodeCheck {
  const check = checkCollectiveAccountCode(input);
  if (!check.ok) return check;
  if (!check.code.startsWith("4")) {
    return {
      ok: false,
      error: `Compte collectif ${check.code} invalide : un compte collectif est un compte de tiers (classe 4, ex. 411000 ou 401000)`,
    };
  }
  return check;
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

export type AccountClassInput = {
  code: string;
  type: string;
  accountType?: string | null;
  collectiveAccountCode?: string | null;
};

/**
 * Classe d'un compte pour le BILAN DE GESTION (`buildAnnualStatements`) :
 * premier chiffre du code (PCG) ; pour un compte auxiliaire (code non
 * numérique, A390), classe de son compte collectif (décision du 16/12/2026), à
 * défaut la classe saisie sur la fiche (un seul chiffre de 1 à 9 : « 61 » n'en
 * est pas une), à défaut sa nature (CHARGE → 6, PRODUIT → 7, ACTIF / PASSIF /
 * ACTIF_NEGATIF → « BILAN »). Null quand rien ne permet de le rattacher : repli
 * selon le solde, avec avertissement.
 */
export function statementAccountClass(account: AccountClassInput): string | null {
  const code = account.code.trim();
  if (/^[1-9]/.test(code)) return code[0];
  const collectiveClass = collectiveAccountClass(account.collectiveAccountCode);
  if (collectiveClass) return collectiveClass;
  if (/^[1-9]$/.test(account.type.trim())) return account.type.trim();
  switch (account.accountType) {
    case "CHARGE":
      return "6";
    case "PRODUIT":
      return "7";
    case "ACTIF":
    case "PASSIF":
    case "ACTIF_NEGATIF":
      return "BILAN";
    default:
      return null;
  }
}

/**
 * Classe STOCKÉE (`type`) d'un compte créé ou importé (audit A561) : premier
 * chiffre d'un code numérique, quelle que soit la classe fournie par le
 * fichier ; pour un compte auxiliaire, classe de son collectif, sinon « AUX ».
 * `corrected` signale une classe fournie contredite par le numéro (« 4 » pour
 * 706100), remplacée et à signaler à l'utilisateur.
 */
export function storedAccountType(
  code: string,
  providedType: string | null | undefined,
  collectiveAccountCode?: string | null
): { type: string; corrected: boolean } {
  const trimmed = code.trim();
  if (isAuxiliaryAccountCode(trimmed)) {
    return { type: collectiveAccountClass(collectiveAccountCode) ?? "AUX", corrected: false };
  }
  const provided = (providedType ?? "").trim().charAt(0);
  // Seule une classe chiffrée contraire est signalée (« Actif » ou vide : rien).
  return { type: trimmed[0], corrected: /^[1-9]$/.test(provided) && provided !== trimmed[0] };
}

/**
 * Frontière résultat / bilan d'un changement de fiche (relecture A389) : un
 * SEUL critère depuis l'audit A561, `statementAccountClass`, qui sert aussi aux
 * à-nouveaux (`src/lib/accounting-opening.ts`). Un compte auxiliaire LOC009 de
 * type « AUX » et de nature CHARGE est au résultat (classe 6) : le rattacher à
 * 411000 le fait passer au bilan.
 */
export function crossesResultBoundary(before: AccountClassInput, after: AccountClassInput): boolean {
  const inResult = (account: AccountClassInput) => {
    const classe = statementAccountClass(account);
    return classe === "6" || classe === "7";
  };
  return inResult(before) !== inResult(after);
}
