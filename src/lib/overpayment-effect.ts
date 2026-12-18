import { prisma } from "@/lib/prisma";
import { computeTenantBalanceContext, tenantBalanceFromComponents } from "@/lib/tenant-balances";
import {
  computeBankTransactionShares,
  loadBankTransactionShareInputs,
  tenantShareOfTransaction,
  toCents,
  unallocatedAmount,
  type ShareAdjustment,
  type ShareReconciliation,
} from "@/lib/tenant-bank-share";
import type { OverpaymentEffectStatus } from "@/lib/labels/overpayment-effect";
import { echoReferences } from "@/lib/payment-echo";

export type { OverpaymentEffectStatus } from "@/lib/labels/overpayment-effect";

/**
 * Effet, sur le solde du locataire, de la suppression d'une ancienne reprise
 * « Avoir — trop-perçu sur virement » (nettoyage des trop-perçus, A592 ;
 * décision du 17/12/2026 « Effet affiché par ligne »).
 *
 * Depuis la règle A02/A08 (`tenant-bank-share.ts`), une reprise créditrice
 * n'est pas toujours un doublon : rapprochée, elle consomme sa part du
 * virement et porte seule le crédit ; sur un virement partagé, le reste non
 * affecté n'est compté chez personne. Une ligne n'est supprimable que si elle
 * ne fait perdre aucun crédit réel :
 *   - le total crédité au titre du virement (parts des locataires + reprises
 *     créditrices rattachées) ne descend pas sous min(montant du virement,
 *     total avant suppression) ;
 *   - aucun AUTRE locataire ne reçoit une part non affectée du virement, et
 *     aucun autre solde ne change avec la suppression (crédit désigné ;
 *     relecture R17, règle fine décidée le 17/12/2026). Un autre locataire
 *     reçoit une part non affectée quand il est le seul bénéficiaire du reste
 *     du virement (surplus implicite), avant ou après la suppression, ou quand
 *     il porte sur ce virement une reprise créditrice non rapprochée alors que
 *     le virement n'est pas entièrement affecté (le crédit revendique ce
 *     reste). Un virement entièrement affecté ne protège pas une ancienne
 *     reprise d'un locataire déjà payé, ni celle d'un tiers (cas R9 : le tiers
 *     perd ce crédit) : elle suit son motif ordinaire ;
 *   - exception (décision du 17/12/2026 « Motif à part », relecture R20 cas
 *     R2) : si la seule raison est la reprise d'un tiers et que le locataire
 *     de la ligne reçoit lui-même le reste avant et après la suppression,
 *     la ligne est « RESTE_REVENDIQUE », supprimable après une confirmation
 *     propre (seul son solde change, le tiers garde sa reprise) ;
 *   - le virement existe, et la suppression ne fait pas réapparaître un
 *     paiement manuel jusque-là écarté comme écho du virement.
 *
 * Calcul par virement et par locataire concerné, à partir d'un seul
 * chargement groupé (`loadOverpaymentEffectData`) : jamais un recalcul complet
 * du solde par ligne.
 */

export type OverpaymentLine = { id: string; tenantId: string; transactionId: string | null; amount: number };

export type OverpaymentLineEffect = {
  status: OverpaymentEffectStatus;
  deletable: boolean;
  balanceBefore: number;
  balanceAfter: number;
};

type TxAdjustment = { id: string; tenantId: string; amount: number; isReconciled: boolean };

export type OverpaymentEffectData = {
  balances: Map<string, number>;
  /** Soldes avant l'arrondi final de computeTenantBalances. */
  rawBalances: Map<string, number>;
  /** Composantes du solde (même calcul que computeTenantBalances). */
  components: Awaited<ReturnType<typeof computeTenantBalanceContext>>["components"];
  shares: Awaited<ReturnType<typeof computeTenantBalanceContext>>["shares"];
  flowByTenant: Map<string, Set<string>>;
  reconFlowByTenant: Map<string, Set<string>>;
  txById: Map<string, { id: string; amount: number; reference: string | null }>;
  virementPaymentsByTenantRef: Map<string, Map<string, number>>;
  /** Virements visés (montant, référence). */
  transactions: Map<string, { id: string; amount: number; reference: string | null }>;
  /** Entrées de `computeBankTransactionShares`, par virement. */
  shareReconciliations: Map<string, ShareReconciliation[]>;
  shareAdjustments: Map<string, Array<ShareAdjustment & { id: string }>>;
  /**
   * Virements de comptes rendus seulement (`reportTransactionIdsOf`, lot agence) : passés à
   * chaque `computeBankTransactionShares`, pour que l'écart d'arrondi d'un centime ne soit
   * jamais compté comme reste non affecté ni comme part du locataire.
   */
  reportTransactionIds: Set<string>;
  /** Toutes les reprises de la société rattachées au virement. */
  txAdjustments: Map<string, TxAdjustment[]>;
  /** Locataires comptant le virement par un rapprochement de paiement (index inverse). */
  reconTenantsByTx: Map<string, string[]>;
};

const EPS = 0.005;
const round2 = (v: number) => Math.round(v * 100) / 100;

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

type BalanceClient = Parameters<typeof computeTenantBalanceContext>[2] &
  Pick<typeof prisma, "bankTransaction" | "bankReconciliation" | "tenantBalanceAdjustment">;

/** Chargement groupé (une série de requêtes pour toutes les lignes). */
export async function loadOverpaymentEffectData(
  societyId: string,
  lines: OverpaymentLine[],
  client: BalanceClient = prisma,
): Promise<OverpaymentEffectData> {
  const txIds = [...new Set(lines.map((l) => l.transactionId).filter((id): id is string => Boolean(id)))];
  const [txs, inputs, adjs] = txIds.length > 0
    ? await Promise.all([
        client.bankTransaction.findMany({
          where: { id: { in: txIds } },
          select: { id: true, amount: true, reference: true },
        }),
        loadBankTransactionShareInputs(txIds, societyId, client),
        client.tenantBalanceAdjustment.findMany({
          where: { societyId, reconciledBankTransactionId: { in: txIds } },
          select: { id: true, tenantId: true, amount: true, isReconciled: true, reconciledBankTransactionId: true },
        }),
      ])
    : [[], { reconciliations: [], adjustments: [], reportTransactionIds: new Set<string>() }, []];

  const transactions = new Map((txs ?? []).map((t) => [t.id, { id: t.id, amount: Number(t.amount), reference: t.reference }]));
  const shareReconciliations = new Map<string, ShareReconciliation[]>();
  for (const r of inputs.reconciliations) push(shareReconciliations, r.transactionId, r);
  const shareAdjustments = new Map<string, Array<ShareAdjustment & { id: string }>>();
  for (const a of inputs.adjustments) push(shareAdjustments, a.transactionId, a);
  const txAdjustments = new Map<string, TxAdjustment[]>();
  for (const a of adjs ?? []) {
    if (!a.reconciledBankTransactionId) continue;
    push(txAdjustments, a.reconciledBankTransactionId, {
      id: a.id,
      tenantId: a.tenantId,
      amount: Number(a.amount),
      isReconciled: a.isReconciled !== false,
    });
  }

  const tenantIds = new Set(lines.map((l) => l.tenantId));
  for (const r of inputs.reconciliations) if (r.tenantId) tenantIds.add(r.tenantId);
  for (const a of adjs ?? []) tenantIds.add(a.tenantId);
  const ctx = await computeTenantBalanceContext(societyId, [...tenantIds], client);

  const reconTenantsByTx = new Map<string, string[]>();
  for (const [tenantId, set] of ctx.reconFlowByTenant) {
    for (const txId of set) if (transactions.has(txId)) push(reconTenantsByTx, txId, tenantId);
  }
  return { ...ctx, transactions, shareReconciliations, shareAdjustments, reportTransactionIds: inputs.reportTransactionIds, txAdjustments, reconTenantsByTx };
}

type TxState = {
  credited: number;
  contrib: Map<string, number>;
  flows: Set<string>;
  /** Locataires comptés qui reçoivent le reste non affecté (surplus implicite d'un seul bénéficiaire). */
  implicitTo: Set<string>;
  /** Locataires dont une reprise créditrice non rapprochée revendique le reste d'un virement non entièrement affecté. */
  claimTo: Set<string>;
};

function txState(data: OverpaymentEffectData, txId: string, excluded: Set<string>): TxState | null {
  const tx = data.transactions.get(txId);
  if (!tx) return null;
  const adjs = (data.shareAdjustments.get(txId) ?? []).filter((a) => !excluded.has(a.id));
  const share = computeBankTransactionShares([tx], data.shareReconciliations.get(txId) ?? [], adjs, data.reportTransactionIds).get(txId)!;
  const txAdjs = (data.txAdjustments.get(txId) ?? []).filter((a) => !excluded.has(a.id));

  // Locataires dont le solde compte ce virement (même règle que computeTenantBalances).
  const flows = new Set<string>();
  for (const tenantId of data.reconTenantsByTx.get(txId) ?? []) flows.add(tenantId);
  for (const a of txAdjs) if (a.isReconciled) flows.add(a.tenantId);

  // Centimes entiers, comme les soldes.
  const contrib = new Map<string, number>();
  let credited = 0;
  for (const tenantId of flows) {
    const value = tenantShareOfTransaction(share, tenantId);
    contrib.set(tenantId, value);
    credited += toCents(value);
  }
  for (const a of txAdjs) if (a.amount < 0) credited -= toCents(a.amount);

  // Part non affectée : surplus implicite d'un seul bénéficiaire compté, ou reprise
  // créditrice non rapprochée qui revendique le reste d'un virement non entièrement affecté.
  const implicitTo = new Set<string>();
  const claimTo = new Set<string>();
  const remainder = unallocatedAmount(share);
  if (remainder > 0) {
    for (const tenantId of flows) {
      if (toCents(contrib.get(tenantId) ?? 0) > toCents(share.byTenant.get(tenantId) ?? 0)) implicitTo.add(tenantId);
    }
    for (const a of txAdjs) if (!a.isReconciled && a.amount < 0) claimTo.add(a.tenantId);
  }
  return { credited: credited / 100, contrib, flows, implicitTo, claimTo };
}

function balanceCalculator(data: OverpaymentEffectData) {
  /** Part du virement revenant au locataire, recalculée si une reprise du virement est exclue. */
  const shareValue = (txId: string, tenantId: string, excluded: Set<string>) => {
    const tx = data.transactions.get(txId);
    const adjs = data.shareAdjustments.get(txId);
    if (tx && adjs?.some((a) => excluded.has(a.id))) {
      const share = computeBankTransactionShares(
        [tx],
        data.shareReconciliations.get(txId) ?? [],
        adjs.filter((a) => !excluded.has(a.id)),
        data.reportTransactionIds,
      ).get(txId)!;
      return tenantShareOfTransaction(share, tenantId);
    }
    const share = data.shares.get(txId);
    return share ? tenantShareOfTransaction(share, tenantId) : 0;
  };

  /**
   * Solde du locataire sans les reprises exclues : même calcul que
   * computeTenantBalances (`tenantBalanceFromComponents`, en centimes entiers),
   * donc identique au solde réel après suppression (relectures R17 et R19).
   */
  const balanceWithout = (tenantId: string, excluded: Set<string>) => {
    const c = data.components.get(tenantId);
    if (!c) return { raw: 0, removedFlows: new Set<string>() };
    const removedFlows = new Set<string>();
    for (const txId of c.flows) {
      if (!data.transactions.has(txId)) continue; // virement non visé par le nettoyage : inchangé
      if (data.reconFlowByTenant.get(tenantId)?.has(txId)) continue;
      const keeps = (data.txAdjustments.get(txId) ?? []).some(
        (a) => a.tenantId === tenantId && a.isReconciled && !excluded.has(a.id),
      );
      if (!keeps) removedFlows.add(txId);
    }
    const raw = tenantBalanceFromComponents(c, {
      tenantId,
      shareOf: (txId) => shareValue(txId, tenantId, excluded),
      txReference: (txId) => data.txById.get(txId)?.reference ?? null,
      excludedAdjustmentIds: excluded,
      removedFlows,
    });
    return { raw, removedFlows };
  };

  /** Références des virements comptés : un paiement « virement » de même référence est écarté (écho, `payment-echo.ts`). */
  const flowRefs = (tenantId: string, removedFlows: Set<string>) =>
    echoReferences(
      (data.components.get(tenantId)?.flows ?? [])
        .filter((txId) => !removedFlows.has(txId))
        .map((txId) => data.txById.get(txId)?.reference),
    );

  return { balanceWithout, flowRefs };
}

/**
 * Si chaque virement reste compté par un paiement et qu'aucune reprise visée
 * ne participe au partage, ni les parts ni les échos ne peuvent changer.
 * Seul le montant signé de la reprise sort du solde. Au moindre doute sur
 * le lot entier, conserver le recalcul complet, y compris en mode cumulé.
 */
function fixedFlowAmounts(data: OverpaymentEffectData, lines: OverpaymentLine[]) {
  if (lines.length < 2) return null;
  const targets = new Map<string, string>();
  for (const { id, tenantId, transactionId } of lines) {
    if (!transactionId || targets.has(id) || !data.transactions.has(transactionId)
      || !data.reconFlowByTenant.get(tenantId)?.has(transactionId)
      || !data.txAdjustments.get(transactionId)?.some(a => a.id === id && a.tenantId === tenantId && !a.isReconciled)
      || data.shareAdjustments.get(transactionId)?.some(a => a.id === id)) return null;
    targets.set(id, tenantId);
  }
  const amounts = new Map<string, number>();
  for (const tenantId of new Set(targets.values())) {
    for (const adj of data.components.get(tenantId)?.adjustments ?? []) {
      if (targets.get(adj.id) === tenantId) amounts.set(adj.id, toCents(adj.amount));
    }
  }
  return amounts.size === targets.size ? amounts : null;
}

/**
 * Évalue des lignes dans l'ordre, chacune en tenant compte des lignes déjà
 * retenues (`cumulative: true`, contrôle avant suppression) ou isolément
 * (`cumulative: false`, affichage ligne par ligne).
 */
export function evaluateOverpaymentLines(
  data: OverpaymentEffectData,
  lines: OverpaymentLine[],
  options: {
    cumulative: boolean;
    /**
     * Statuts retenus en mode cumulé (défaut : DOUBLON et SANS_EFFET). La
     * confirmation spécifique passe le seul motif confirmé.
     */
    accept?: (status: OverpaymentEffectStatus) => boolean;
  },
): Map<string, OverpaymentLineEffect> {
  const accept = options.accept ?? ((status: OverpaymentEffectStatus) => status === "DOUBLON" || status === "SANS_EFFET");
  const result = new Map<string, OverpaymentLineEffect>();
  const accepted = new Set<string>();

  const { balanceWithout, flowRefs } = balanceCalculator(data);

  const fixed = fixedFlowAmounts(data, lines);
  const running = new Map<string, number>();
  const none = new Set<string>();
  for (const line of lines) {
    // Ensemble mutable (pas de copie par ligne) : la ligne y est ajoutée pour le calcul
    // « après », puis retirée si elle est refusée.
    const base = options.cumulative ? accepted : none;
    const beforeCalc = fixed && running.has(line.tenantId)
      ? { raw: running.get(line.tenantId)! / 100, removedFlows: none }
      : balanceWithout(line.tenantId, base);
    if (fixed) running.set(line.tenantId, toCents(beforeCalc.raw));
    const before = line.transactionId ? txState(data, line.transactionId, base) : null;
    const excluded = options.cumulative ? accepted : new Set([line.id]);
    excluded.add(line.id);
    const afterCalc = fixed
      ? { raw: (running.get(line.tenantId)! - fixed.get(line.id)!) / 100, removedFlows: none }
      : balanceWithout(line.tenantId, excluded);
    const after = before && line.transactionId ? txState(data, line.transactionId, excluded) : null;
    if (options.cumulative) accepted.delete(line.id);
    const rawBefore = beforeCalc.raw;
    const rawAfter = afterCalc.raw;
    const balanceBefore = round2(rawBefore);
    const balanceAfter = round2(rawAfter);
    const retain = (status: OverpaymentEffectStatus) => {
      if (!options.cumulative || !accept(status)) return;
      accepted.add(line.id);
      if (fixed) running.set(line.tenantId, toCents(rawAfter));
    };
    const refuse = (status: OverpaymentEffectStatus) => {
      result.set(line.id, { status, deletable: false, balanceBefore, balanceAfter });
      retain(status);
    };

    if (!line.transactionId || !before || !after) {
      refuse("VIREMENT_INTROUVABLE");
      continue;
    }

    // Paiement manuel écarté comme écho : réapparaît si sa référence quitte les virements comptés.
    let echo = 0;
    if (!fixed) {
      const refsAfter = flowRefs(line.tenantId, afterCalc.removedFlows);
      for (const ref of flowRefs(line.tenantId, beforeCalc.removedFlows)) {
        if (!refsAfter.has(ref)) echo += data.virementPaymentsByTenantRef.get(line.tenantId)?.get(ref) ?? 0;
      }
    }

    const tx = data.transactions.get(line.transactionId)!;
    const lost = after.credited < Math.min(tx.amount, before.credited) - EPS;
    // Crédit désigné (relecture R17, cas S1 et S8 ; règle fine du 17/12/2026) : un autre
    // locataire reçoit le reste non affecté (surplus implicite), avant ou après la
    // suppression, ou sa part change (son solde changerait) : jamais de report silencieux.
    const others = (set: Set<string>) => [...set].some((tenantId) => tenantId !== line.tenantId);
    let otherChanged = others(before.implicitTo) || others(after.implicitTo);
    for (const tenantId of new Set([...before.contrib.keys(), ...after.contrib.keys()])) {
      if (tenantId === line.tenantId) continue;
      if (toCents(after.contrib.get(tenantId) ?? 0) !== toCents(before.contrib.get(tenantId) ?? 0)) otherChanged = true;
    }
    // Un autre locataire revendique le reste par sa propre reprise non rapprochée.
    const otherClaims = others(before.claimTo) || others(after.claimTo);
    // Le locataire de la ligne reçoit lui-même le reste, avant et après : la suppression
    // ne tranche rien entre lui et l'autre locataire (décision du 17/12/2026 « Motif à
    // part », relecture R20 cas R2) — supprimable après une confirmation propre.
    const lineKeepsRemainder = before.implicitTo.has(line.tenantId) && after.implicitTo.has(line.tenantId);

    // Un paiement manuel ne réapparaît que si le virement de la ligne quitte les virements
    // comptés du locataire ; or « reste revendiqué » exige qu'il le compte encore après la
    // suppression : les deux ne peuvent pas se cumuler (relecture R21).
    if (lost) refuse("CREDIT_REEL");
    else if (otherChanged) refuse("AUTRE_LOCATAIRE");
    else if (otherClaims && !lineKeepsRemainder) refuse("AUTRE_LOCATAIRE");
    else if (otherClaims) refuse("RESTE_REVENDIQUE");
    else if (Math.abs(echo) > EPS) refuse("PAIEMENT_LIE");
    else {
      const status = Math.abs(rawAfter - rawBefore) > EPS ? "DOUBLON" : "SANS_EFFET";
      result.set(line.id, { status, deletable: true, balanceBefore, balanceAfter });
      retain(status);
    }
  }
  return result;
}

export type OverpaymentGroupPreview = {
  /** Lignes que le serveur retiendra (dans l'ordre des identifiants, en cumulé). */
  acceptedIds: string[];
  /** Crédit total retiré par ces lignes. */
  totalCredit: number;
  /** Par locataire : solde avant, solde après la suppression de toutes ses lignes retenues. */
  tenants: Array<{ tenantId: string; lines: number; creditRemoved: number; balanceBefore: number; balanceAfter: number }>;
  /** Lignes que l'évaluation cumulée écartera, avec le motif obtenu. */
  excluded: Array<{ id: string; tenantId: string; amount: number; status: OverpaymentEffectStatus }>;
};

/**
 * Aperçu d'une confirmation de groupe (relecture R19) : les lignes sont
 * évaluées comme le fera le serveur (tri des identifiants, évaluation
 * cumulée, seul le motif confirmé retenu) ; les soldes sont cumulés par
 * locataire, jamais ligne par ligne.
 */
export function previewOverpaymentGroup(
  data: OverpaymentEffectData,
  lines: OverpaymentLine[],
  reason: OverpaymentEffectStatus,
): OverpaymentGroupPreview {
  const sorted = [...lines].sort((a, b) => a.id.localeCompare(b.id));
  const accept = (status: OverpaymentEffectStatus) => status === reason;
  const effects = evaluateOverpaymentLines(data, sorted, { cumulative: true, accept });
  const accepted = new Set<string>();
  const excluded: OverpaymentGroupPreview["excluded"] = [];
  const byTenant = new Map<string, { lines: number; credit: number }>();
  let totalCredit = 0;
  for (const line of sorted) {
    const effect = effects.get(line.id)!;
    if (!accept(effect.status)) {
      excluded.push({ id: line.id, tenantId: line.tenantId, amount: line.amount, status: effect.status });
      continue;
    }
    accepted.add(line.id);
    totalCredit += Math.abs(toCents(line.amount));
    const t = byTenant.get(line.tenantId) ?? { lines: 0, credit: 0 };
    t.lines += 1;
    t.credit += Math.abs(toCents(line.amount));
    byTenant.set(line.tenantId, t);
  }
  const { balanceWithout } = balanceCalculator(data);
  const none = new Set<string>();
  const tenants = [...byTenant].map(([tenantId, t]) => ({
    tenantId,
    lines: t.lines,
    creditRemoved: t.credit / 100,
    balanceBefore: round2(balanceWithout(tenantId, none).raw),
    balanceAfter: round2(balanceWithout(tenantId, accepted).raw),
  }));
  return { acceptedIds: [...accepted], totalCredit: totalCredit / 100, tenants, excluded };
}
