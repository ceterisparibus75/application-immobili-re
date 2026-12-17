// Règles de report des à-nouveaux (audit A560 / A561, 16/12/2026). Module pur,
// sans accès à la base : partagé par la génération des à-nouveaux
// (`generateOpeningEntries`) et par le contrôle de reprise du bilan de gestion
// (`getAnnualStatements`), pour qu'un seul critère décide de ce qui est
// reporté, porté au résultat ou bloquant.
//
// - Critère unique de classe : `statementAccountClass` (premier chiffre d'un
//   code numérique, collectif d'un auxiliaire, puis classe ou nature saisies).
//   La classe stockée `type` d'un compte numérique n'est plus lue : 706100 de
//   classe « 4 » venue d'un fichier reste un produit (A561).
// - Classes 6 et 7 : résultat, reporté sur 120000 (bénéfice) ou 129000 (perte).
// - Classes 1 à 5 et « BILAN » (auxiliaire de nature ACTIF / PASSIF) : solde
//   reporté compte par compte.
// - Auxiliaire sans collectif valide (quelles que soient sa classe stockée et
//   sa nature), classes 8 et 9, toute autre classe, au solde non nul : AUCUNE
//   règle de report. La génération est
//   bloquée avec la liste des comptes (A560 : LOC001 et FOU001, soldes opposés
//   de 850 €, disparaissaient sans déséquilibrer le bilan).

import {
  collectiveAccountClass,
  isAuxiliaryAccountCode,
  statementAccountClass,
  type AccountClassInput,
} from "@/lib/accounting-collective";

export const OPENING_PROFIT_ACCOUNT = { code: "120000", label: "Résultat de l'exercice (bénéfice)" } as const;
export const OPENING_LOSS_ACCOUNT = { code: "129000", label: "Résultat de l'exercice (perte)" } as const;

export type OpeningAccountBalance = AccountClassInput & {
  accountId: string;
  label: string;
  /** Solde de clôture signé (débit − crédit), en centimes entiers. */
  balanceCents: number;
};

export type OpeningRule = "RESULTAT" | "REPORT" | null;

/**
 * Règle de report d'un compte selon le critère unique de classe. Compte
 * auxiliaire SANS collectif valide : aucune règle, quelles que soient sa
 * classe stockée et sa nature (relecture A560, scénario G : LOC001 et FOU001
 * de classe « 6 », héritée de l'ancien import du plan, étaient portés au
 * résultat et leurs soldes disparaissaient sans bruit). Seul le rattachement à
 * un collectif décide de son report.
 */
export function openingRule(account: AccountClassInput): OpeningRule {
  if (isAuxiliaryAccountCode(account.code) && !collectiveAccountClass(account.collectiveAccountCode)) return null;
  const classe = statementAccountClass(account);
  if (classe === "6" || classe === "7") return "RESULTAT";
  if (classe === "BILAN" || (classe !== null && ["1", "2", "3", "4", "5"].includes(classe))) return "REPORT";
  return null;
}

export type OpeningPlan = {
  /** Comptes de bilan au solde non nul, reportés tels quels (triés par code). */
  carried: OpeningAccountBalance[];
  /** Résultat (produits − charges), en centimes : > 0 bénéfice, < 0 perte. */
  resultCents: number;
  /** Comptes au solde non nul sans règle de report : la génération est bloquée. */
  withoutRule: OpeningAccountBalance[];
};

/** Répartit les soldes de clôture entre report, résultat et comptes sans règle. */
export function buildOpeningPlan(accounts: Iterable<OpeningAccountBalance>): OpeningPlan {
  const carried: OpeningAccountBalance[] = [];
  const withoutRule: OpeningAccountBalance[] = [];
  let resultCents = 0;
  for (const account of [...accounts].sort((a, b) => a.code.localeCompare(b.code))) {
    const rule = openingRule(account);
    if (rule === "RESULTAT") {
      // Charge au solde débiteur, produit au solde créditeur : résultat = −Σ soldes.
      resultCents -= account.balanceCents;
      continue;
    }
    // Centimes entiers, sans tolérance (A106) : un solde de 0,01 € compte.
    if (account.balanceCents === 0) continue;
    if (rule === "REPORT") carried.push(account);
    else withoutRule.push(account);
  }
  return { carried, resultCents, withoutRule };
}

/**
 * Soldes d'ouverture attendus, par code de compte (débit − crédit, centimes) :
 * comptes reportés, plus le résultat sur 120000 ou 129000 (ajouté au solde de
 * clôture de ce compte s'il en a un, comme le fait la génération).
 */
export function expectedOpeningBalances(plan: OpeningPlan): Map<string, { label: string; cents: number }> {
  const expected = new Map<string, { label: string; cents: number }>();
  const add = (code: string, label: string, cents: number) => {
    const key = code.trim();
    const current = expected.get(key);
    expected.set(key, { label: current?.label ?? label, cents: (current?.cents ?? 0) + cents });
  };
  for (const account of plan.carried) add(account.code, account.label, account.balanceCents);
  if (plan.resultCents > 0) add(OPENING_PROFIT_ACCOUNT.code, OPENING_PROFIT_ACCOUNT.label, -plan.resultCents);
  else if (plan.resultCents < 0) add(OPENING_LOSS_ACCOUNT.code, OPENING_LOSS_ACCOUNT.label, -plan.resultCents);
  return expected;
}

export type OpeningDiscrepancy = {
  code: string;
  label: string;
  /** Solde d'ouverture attendu (débit − crédit), en euros. */
  expected: number;
  /** Solde d'ouverture constaté dans le journal d'à-nouveaux, en euros. */
  actual: number;
};

/**
 * Rapprochement compte par compte (A560) : chaque solde attendu doit se
 * retrouver au centime dans les à-nouveaux, et aucun compte ne doit y
 * apparaître sans solde attendu. Complète le contrôle d'équilibre global, qui
 * ne voit ni deux soldes opposés omis ni des à-nouveaux doublés.
 */
export function compareOpeningBalances(
  expected: ReadonlyMap<string, { label: string; cents: number }>,
  actual: ReadonlyMap<string, { label: string; cents: number }>
): OpeningDiscrepancy[] {
  const codes = new Set([...expected.keys(), ...actual.keys()]);
  const discrepancies: OpeningDiscrepancy[] = [];
  for (const code of [...codes].sort((a, b) => a.localeCompare(b))) {
    const want = expected.get(code)?.cents ?? 0;
    const got = actual.get(code)?.cents ?? 0;
    if (want === got) continue;
    discrepancies.push({
      code,
      label: expected.get(code)?.label ?? actual.get(code)?.label ?? code,
      expected: want / 100,
      actual: got / 100,
    });
  }
  return discrepancies;
}

const EUROS = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function describeBalance(cents: number): string {
  return `${EUROS.format(Math.abs(cents) / 100)} € ${cents > 0 ? "débiteur" : "créditeur"}`;
}

/** Solde net, par compte, des écritures déjà présentes dans le journal des à-nouveaux. */
export type OpeningResidual = { code: string; label: string; cents: number };

/**
 * Écritures AN existantes neutralisées (décision du 17/12/2026, « Accepter si
 * annulées ») : vrai si leur solde net est nul au centime sur chaque compte,
 * c'est-à-dire si elles ont été contre-passées dans le journal des à-nouveaux.
 */
export function openingEntriesCancelOut(residual: ReadonlyArray<OpeningResidual>): boolean {
  return residual.every((account) => account.cents === 0);
}

/** Liste « code intitulé (solde) » des comptes dont les écritures AN ne s'annulent pas, 10 au plus puis le nombre restant. */
export function listOpeningResidual(residual: ReadonlyArray<OpeningResidual>): string {
  const open = residual.filter((account) => account.cents !== 0);
  const list = open
    .slice(0, 10)
    .map((account) => `${account.code.trim()} ${account.label} (${describeBalance(account.cents)})`)
    .join(" ; ");
  return open.length > 10 ? `${list} ; et ${open.length - 10} autre(s)` : list;
}

/** Compte de classe 8 ou 9 (code numéroté) : comptes spéciaux, jamais repris aux à-nouveaux. */
export function isSpecialClassAccount(code: string): boolean {
  return /^[89]/.test(code.trim());
}

/** Liste « code intitulé (solde) » des comptes sans règle de report, 20 au plus puis le nombre restant. */
export function listAccountsWithoutOpeningRule(accounts: ReadonlyArray<OpeningAccountBalance>): string {
  const list = accounts
    .slice(0, 20)
    .map((account) => `${account.code.trim()} ${account.label} (${describeBalance(account.balanceCents)})`)
    .join(" ; ");
  return accounts.length > 20 ? `${list} ; et ${accounts.length - 20} autre(s)` : list;
}

/** Message de blocage : comptes non soldés sans règle de report (A560). */
export function formatAccountsWithoutOpeningRule(accounts: ReadonlyArray<OpeningAccountBalance>, sourceYear: number): string {
  const hasAuxiliary = accounts.some((account) => isAuxiliaryAccountCode(account.code));
  const hasNumbered = accounts.some((account) => !isAuxiliaryAccountCode(account.code));
  const remedies = [
    hasAuxiliary
      ? "Rattachez chaque compte auxiliaire à un compte collectif (Comptabilité › Plan comptable › « Compte collectif »), puis relancez la génération."
      : null,
    hasNumbered
      ? `Un compte de classe 8 ou 9 n'est pas repris aux à-nouveaux : la clôture exige désormais qu'il soit soldé. ` +
        `L'exercice ${sourceYear} étant clos, il ne peut plus recevoir d'écriture et ` +
        `l'application ne permet pas de le rouvrir : saisissez vous-même l'écriture d'à-nouveaux dans l'exercice ` +
        `suivant (Comptabilité › Nouvelle écriture, journal « À nouveaux », ou import d'écritures), en reprenant les ` +
        `comptes de bilan, en accord avec votre expert-comptable ; les états annuels signaleront l'écart sur les ` +
        `comptes de classe 8 ou 9.`
      : null,
  ].filter(Boolean);
  return (
    `À-nouveaux non générés : ${accounts.length} compte(s) non soldé(s) à la clôture de l'exercice ${sourceYear} ` +
    `n'ont pas de règle de report — ${listAccountsWithoutOpeningRule(accounts)}. ${remedies.join(" ")}`
  );
}
