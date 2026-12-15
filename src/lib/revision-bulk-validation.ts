// Validation en masse des révisions en attente (suivi de /baux/revisions) — module pur,
// sans dépendance serveur : les actions sont injectées par le composant client.

export interface BulkValidationCandidate {
  leaseId: string;
  tenantName: string;
  pending: { id: string; newRentHT: number; isStale: boolean } | null;
}

/** Seules les propositions en attente non obsolètes (loyer inchangé) sont sélectionnables. */
export function isBulkValidatable(row: BulkValidationCandidate): boolean {
  return row.pending !== null && !row.pending.isStale;
}

export interface BulkValidationItem {
  revisionId: string;
  leaseId: string;
  tenantName: string;
}

export interface BulkInvoiceImpact {
  /** Brouillons recalculables avec le nouveau loyer */
  recalculable: number;
  /** Factures validées non envoyées (avoir + régénération) */
  validatedUnsent: number;
  /** Factures envoyées à régulariser */
  toRegularize: number;
}

export interface BulkValidationResult extends BulkValidationItem {
  ok: boolean;
  error: string | null;
  newRentHT: number | null;
  effectiveDate: string | null;
  impact: BulkInvoiceImpact | null;
}

type Result<T> = { success: boolean; data?: T; error?: string };

export interface BulkValidationDeps {
  validate: (revisionId: string) => Promise<Result<{ newRentHT: number; effectiveDate: string }>>;
  impact: (revisionId: string) => Promise<Result<{ recalculable: unknown[]; validatedUnsent: unknown[]; toRegularize: unknown[] }>>;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Valide les révisions une à une (validateRevision contrôle le loyer et le
 * statut côté serveur) puis mesure leur impact sur les appels de loyer. Un
 * échec n'interrompt pas la série ; une erreur d'impact n'annule pas la
 * validation.
 */
export async function runSequentialValidation(
  items: BulkValidationItem[],
  deps: BulkValidationDeps,
): Promise<BulkValidationResult[]> {
  const results: BulkValidationResult[] = [];
  for (const item of items) {
    let result: BulkValidationResult;
    try {
      const res = await deps.validate(item.revisionId);
      if (!res.success || !res.data) {
        result = { ...item, ok: false, error: res.error ?? "Validation refusée", newRentHT: null, effectiveDate: null, impact: null };
      } else {
        let impact: BulkInvoiceImpact | null = null;
        try {
          const imp = await deps.impact(item.revisionId);
          if (imp.success && imp.data) {
            impact = {
              recalculable: imp.data.recalculable.length,
              validatedUnsent: imp.data.validatedUnsent.length,
              toRegularize: imp.data.toRegularize.length,
            };
          }
        } catch {
          impact = null;
        }
        result = { ...item, ok: true, error: null, newRentHT: res.data.newRentHT, effectiveDate: res.data.effectiveDate, impact };
      }
    } catch (err) {
      result = {
        ...item,
        ok: false,
        error: err instanceof Error ? err.message : "Erreur inattendue",
        newRentHT: null,
        effectiveDate: null,
        impact: null,
      };
    }
    results.push(result);
    deps.onProgress?.(results.length, items.length);
  }
  return results;
}

export interface BulkValidationSummary {
  succeeded: number;
  failed: number;
  /** Brouillons impactés (recalculables) */
  drafts: number;
  /** Factures émises impactées (validées non envoyées + envoyées) */
  issuedInvoices: number;
  /** Baux dont la facturation est impactée (lien vers la fiche) */
  leasesWithImpact: string[];
}

export function summarizeBulkValidation(results: BulkValidationResult[]): BulkValidationSummary {
  const summary: BulkValidationSummary = { succeeded: 0, failed: 0, drafts: 0, issuedInvoices: 0, leasesWithImpact: [] };
  for (const r of results) {
    if (!r.ok) {
      summary.failed++;
      continue;
    }
    summary.succeeded++;
    if (!r.impact) continue;
    summary.drafts += r.impact.recalculable;
    summary.issuedInvoices += r.impact.validatedUnsent + r.impact.toRegularize;
    if (r.impact.recalculable + r.impact.validatedUnsent + r.impact.toRegularize > 0 && !summary.leasesWithImpact.includes(r.leaseId)) {
      summary.leasesWithImpact.push(r.leaseId);
    }
  }
  return summary;
}
