// Types utilitaires + helpers de calcul/vérification — pas de "use server".

import { computeExpectedManagementAmounts, type ExpectedAmountsLease } from "@/lib/management-fees";

export interface StatementFilters {
  buildingId?: string;
  leaseId?: string;
  type?: "APPEL_FONDS" | "DECOMPTE_CHARGES" | "DECOMPTE_GESTION";
  status?: string;
}

export interface VerificationLineResult {
  /** Identifiant de la ligne du décompte ; absent pour un constat du contrôle (ligne manquante). */
  lineId?: string;
  lineType: string;
  label: string;
  amount: number;
  expectedAmount: number | null;
  ecart: number | null;
  verificationStatus: "OK" | "ECART" | "INFO" | "ANOMALIE";
  /** Explication en français (doublon, cumul, ligne manquante). */
  message?: string;
  leaseId?: string;
  leaseName?: string;
}

export interface LeaseVerificationResult {
  leaseId: string;
  leaseName: string;
  tenantName: string;
  status: "CONFORME" | "ECART" | "ANOMALIE";
  lines: VerificationLineResult[];
}

export interface VerificationResult {
  overallStatus: "CONFORME" | "ECART" | "ANOMALIE";
  lines: VerificationLineResult[];
  byLease?: LeaseVerificationResult[];
  periodMonths: number;
  computedAt: string;
}

export interface LeaseForVerification extends ExpectedAmountsLease {
  id: string;
  leaseNumber: string | null;
  lot?: { number: string } | null;
  tenant?: { firstName: string; lastName: string; companyName?: string | null } | null;
}

export type ExpectedAmounts = {
  expectedRent: number;
  expectedProvisions: number;
  expectedFees: number | null;
};

/**
 * Montants attendus d'un bail sur `months` mois — moteur unique de
 * `src/lib/management-fees.ts` (aligné sur la facturation : loyer par
 * échéance, provisions à leur propre taux de TVA, honoraires par appel).
 */
export function computeExpectedAmounts(lease: LeaseForVerification, months: number): ExpectedAmounts {
  const { expectedRent, expectedProvisions, expectedFees } = computeExpectedManagementAmounts(lease, months);
  return { expectedRent, expectedProvisions, expectedFees };
}

// ─── Vérification d'un décompte de gestion locative ──────────────────

type LineNature = "LOYER" | "PROVISIONS" | "HONORAIRES";

const NATURE_LABELS: Record<LineNature, string> = {
  LOYER: "loyer",
  PROVISIONS: "provisions sur charges",
  HONORAIRES: "honoraires",
};

/** Nature contrôlée d'une ligne (loyer, provisions, honoraires), `null` si la ligne n'est pas contrôlée. */
export function lineNature(line: { lineType: string; label: string }): LineNature | null {
  const labelLower = line.label.toLowerCase();
  if (line.lineType === "ENCAISSEMENT") {
    if (labelLower.includes("loyer") || labelLower.includes("lover")) return "LOYER";
    if (labelLower.includes("provision") || labelLower.includes("charge")) return "PROVISIONS";
    return null;
  }
  if (line.lineType === "HONORAIRES") return "HONORAIRES";
  return null;
}

function expectedFor(nature: LineNature, expected: ExpectedAmounts): number | null {
  if (nature === "LOYER") return expected.expectedRent;
  if (nature === "PROVISIONS") return expected.expectedProvisions;
  return expected.expectedFees;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function statusFor(amount: number, expectedAmount: number): "OK" | "ECART" | "ANOMALIE" {
  const ecart = Math.abs(amount - expectedAmount);
  if (ecart < 1) return "OK";
  if (ecart < Math.abs(expectedAmount) * 0.1) return "ECART";
  return "ANOMALIE";
}

function formatEuros(amount: number): string {
  return `${amount.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

export function verifyLine(
  line: { lineType: string; label: string; amount: number },
  expected: ExpectedAmounts
): VerificationLineResult {
  const nature = lineNature(line);
  const expectedAmount = nature ? expectedFor(nature, expected) : null;
  return {
    lineType: line.lineType,
    label: line.label,
    amount: line.amount,
    expectedAmount,
    ecart: expectedAmount !== null ? round2(line.amount - expectedAmount) : null,
    verificationStatus: expectedAmount !== null ? statusFor(line.amount, expectedAmount) : "INFO",
  };
}

export type StatementLineForVerification = {
  id: string;
  leaseId: string | null;
  lineType: string;
  label: string;
  amount: number;
};

function aggregateStatus(results: VerificationLineResult[]): "CONFORME" | "ECART" | "ANOMALIE" {
  if (results.some((r) => r.verificationStatus === "ANOMALIE")) return "ANOMALIE";
  if (results.some((r) => r.verificationStatus === "ECART")) return "ECART";
  return "CONFORME";
}

/**
 * Contrôle des lignes d'un bail sur la période du décompte :
 * - doublon : deux lignes du même bail, de même nature et de même libellé et
 *   montant (le décompte porte sur une seule période) → ANOMALIE ;
 * - cumul : plusieurs lignes d'une même nature (ex. un loyer par mois sur un
 *   décompte trimestriel) sont additionnées et leur total est comparé au montant
 *   attendu sur la période ;
 * - exhaustivité : un bail dont un loyer est attendu sans aucune ligne
 *   d'encaissement de loyer → constat ANOMALIE (sans ligne rattachée).
 */
function verifyLeaseLines(
  lines: StatementLineForVerification[],
  expected: ExpectedAmounts,
  leaseName: string,
): VerificationLineResult[] {
  const results = new Map<string, VerificationLineResult>();
  const groups = new Map<LineNature, StatementLineForVerification[]>();
  for (const line of lines) {
    results.set(line.id, {
      lineId: line.id,
      lineType: line.lineType,
      label: line.label,
      amount: line.amount,
      expectedAmount: null,
      ecart: null,
      verificationStatus: "INFO",
    });
    const nature = lineNature(line);
    if (nature) groups.set(nature, [...(groups.get(nature) ?? []), line]);
  }

  for (const [nature, group] of groups) {
    const expectedAmount = expectedFor(nature, expected);
    if (expectedAmount === null) continue;

    const seen = new Map<string, StatementLineForVerification>();
    const duplicates = new Set<string>();
    for (const line of group) {
      const key = `${line.label.trim().toLowerCase().replace(/\s+/g, " ")}|${line.amount.toFixed(2)}`;
      const first = seen.get(key);
      if (first) {
        duplicates.add(line.id);
        const result = results.get(line.id)!;
        result.expectedAmount = null;
        result.ecart = null;
        result.verificationStatus = "ANOMALIE";
        result.message = `Doublon : même bail, même période et même nature (${NATURE_LABELS[nature]}) qu'une autre ligne « ${first.label} » de ${formatEuros(first.amount)}.`;
      } else {
        seen.set(key, line);
      }
    }

    if (group.length === 1) {
      const result = results.get(group[0].id)!;
      result.expectedAmount = expectedAmount;
      result.ecart = round2(group[0].amount - expectedAmount);
      result.verificationStatus = statusFor(group[0].amount, expectedAmount);
      continue;
    }

    const total = round2(group.reduce((s, l) => s + l.amount, 0));
    const groupStatus = statusFor(total, expectedAmount);
    const message = `Cumul de ${group.length} lignes de ${NATURE_LABELS[nature]} : ${formatEuros(total)} déclarés pour ${formatEuros(expectedAmount)} attendus sur la période.`;
    for (const line of group) {
      if (duplicates.has(line.id)) continue;
      const result = results.get(line.id)!;
      result.verificationStatus = groupStatus;
      result.message = message;
    }
  }

  const out = lines.map((l) => results.get(l.id)!);
  if (expected.expectedRent > 0 && !groups.has("LOYER")) {
    out.push({
      lineType: "ENCAISSEMENT",
      label: "Loyer — aucune ligne d'encaissement",
      amount: 0,
      expectedAmount: expected.expectedRent,
      ecart: round2(-expected.expectedRent),
      verificationStatus: "ANOMALIE",
      message: `Aucune ligne d'encaissement de loyer pour le bail ${leaseName} : ${formatEuros(expected.expectedRent)} attendus sur la période.`,
    });
  }
  return out;
}

function leaseDisplayName(lease: LeaseForVerification): string {
  return `${lease.lot?.number ?? ""} — ${lease.leaseNumber ?? ""}`.trim();
}

/**
 * Vérification complète d'un décompte de gestion déléguée. Chaque résultat
 * porte l'identifiant de sa ligne (`lineId`) : l'enregistrement se fait par
 * identifiant, jamais par position dans le tableau.
 */
export function verifyStatementLines(input: {
  leases: LeaseForVerification[];
  lines: StatementLineForVerification[];
  months: number;
}): Pick<VerificationResult, "overallStatus" | "lines" | "byLease"> {
  const { leases, lines, months } = input;
  const lineResults: VerificationLineResult[] = [];

  if (leases.length === 1) {
    const lease = leases[0];
    lineResults.push(...verifyLeaseLines(lines, computeExpectedAmounts(lease, months), leaseDisplayName(lease)));
    return { overallStatus: aggregateStatus(lineResults), lines: lineResults, byLease: undefined };
  }

  const byLease: LeaseVerificationResult[] = [];
  const leaseIds = new Set(leases.map((l) => l.id));
  for (const lease of leases) {
    const leaseName = leaseDisplayName(lease);
    const tenantName = lease.tenant
      ? (lease.tenant.companyName || `${lease.tenant.firstName} ${lease.tenant.lastName}`)
      : "Inconnu";
    const leaseResults = verifyLeaseLines(
      lines.filter((l) => l.leaseId === lease.id),
      computeExpectedAmounts(lease, months),
      leaseName,
    ).map((r) => ({ ...r, leaseId: lease.id, leaseName }));
    lineResults.push(...leaseResults);
    byLease.push({ leaseId: lease.id, leaseName, tenantName, status: aggregateStatus(leaseResults), lines: leaseResults });
  }

  // Lignes non affectées à un bail du décompte : informatives.
  for (const line of lines) {
    if (line.leaseId && leaseIds.has(line.leaseId)) continue;
    lineResults.push({
      lineId: line.id,
      lineType: line.lineType,
      label: line.label,
      amount: line.amount,
      expectedAmount: null,
      ecart: null,
      verificationStatus: "INFO",
    });
  }

  return { overallStatus: aggregateStatus(lineResults), lines: lineResults, byLease };
}

// ─── Rapprochement bancaire avec un décompte de gestion ─────────────

