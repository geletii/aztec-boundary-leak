/**
 * Core matching engine for portal boundary leakage.
 *
 * Idea: a private Aztec transaction is hidden inside L2, but every L1<->L2
 * crossing through a portal is public: who paid, how much, when. If a user
 * round-trips through one portal, the withdrawal can be matched against the
 * set of deposits of the *same portal* that could have funded it.
 *
 * Amounts are compared in "L2 credit" space: a deposit of gross G with a
 * portal fee of `bps` basis points credits G - fee(G) on L2. A withdrawal
 * that burns B on L2 pays out B - fee(B) on L1. So the correct join is
 * depositCredit == withdrawalBurn, NOT depositGross == withdrawalNet.
 * Adapters are responsible for producing credit/burn amounts; `invertNet`
 * recovers the burn from an observed net payout when calldata is absent.
 *
 * The match is a flow heuristic, not an identity proof: private L2 transfers
 * can split/merge notes. We therefore report the *candidate set size* (EAS,
 * effective anonymity set) at the moment of each withdrawal, under a FIFO
 * consumption assumption (earlier unmatched deposits are spent first).
 */

export interface DepositEvent {
  id: string;
  portalId: string;
  txHash: string;
  blockNumber: number;
  timestamp: number; // unix seconds (L1 block time)
  /** Address that funded the portal in this tx (may be a router/relayer/stealth address). */
  sender: string;
  /** tx.from of the L1 transaction (often the router or relayer, not the end user). */
  txFrom?: string;
  /** Gross amount paid into the portal, in token base units. */
  amountGross: bigint;
  /** Amount credited on L2 (gross minus portal fee), in token base units. */
  amountCredit: bigint;
  /** public | private claim mode, when the portal exposes it. */
  mode?: 'public' | 'private';
  /** Portal-specific extras (router, stealth funding, recipient commitment, ...). */
  meta?: Record<string, string>;
}

export interface WithdrawalEvent {
  id: string;
  portalId: string;
  txHash: string;
  blockNumber: number;
  timestamp: number; // unix seconds (L1 block time of the payout tx)
  /** Payout recipient on L1. */
  recipient: string;
  /** Address that submitted the L1 payout tx (user, or a relayer). */
  submitter?: string;
  /** Net amount received by the recipient, in token base units. */
  amountNet: bigint;
  /** Amount burned on L2, in token base units (from calldata, or inverted from net). */
  amountBurn: bigint;
  amountBurnEstimated: boolean;
  /** Exact L2 block that emitted the exit message, when enriched from an Aztec node. */
  l2BlockNumber?: number;
  /** Timestamp of that L2 block. Eligibility/delta use this instead of the L1 payout time. */
  l2Timestamp?: number;
  meta?: Record<string, string>;
}

export type MatchKind = 'exact-credit' | 'tolerance' | 'none';

export interface WithdrawalMatch {
  withdrawal: WithdrawalEvent;
  /**
   * Exact-amount tier: untouched deposits whose credited amount equals the
   * burn (within tolerance). The strongest link signal.
   */
  eas: number;
  /**
   * Feasible single-source tier: deposits with remaining flow balance >= burn
   * at this moment. Any of these could sole-fund the withdrawal (possibly
   * after spending part of it inside L2).
   */
  easSingle: number;
  /**
   * Active-pool tier: deposits with remaining flow balance above the dust
   * threshold at this moment. All of them jointly form the pool the
   * withdrawal leaked into (aggregation across deposits included).
   */
  easActive: number;
  /**
   * Pair tier: number of unordered pairs of untouched deposits whose credits
   * sum to the burn (within tolerance). PrivacyCash's 2-input circuit makes
   * this an exact model there; on Aztec it captures aggregation.
   */
  easPair: number;
  kind: MatchKind;
  /** Hours from the nearest candidate deposit to this withdrawal, or null. */
  nearestDeltaHours: number | null;
  /** Deposit ids of exact-tier candidates (local CLI use; not rendered by the public dashboard). */
  candidateIds: string[];
  /** Deposit ids of feasible single-source candidates. */
  singleCandidateIds: string[];
  /** Deposit ids flattened from all exact-sum pairs (deduplicated). */
  pairCandidateIds: string[];
}

export interface PortalStats {
  portalId: string;
  deposits: number;
  withdrawals: number;
  /** Share of withdrawals with exactly one exact-tier candidate, 0..1 (null if no withdrawals). */
  pctEas1: number | null;
  /** Share of withdrawals with exactly one feasible single source, 0..1. */
  pctEasSingle1: number | null;
  /** Share of withdrawals with no exact candidate at all, 0..1. */
  pctNoCandidate: number | null;
  medianEas: number | null;
  /** Median feasible single-source set size. */
  medianEasSingle: number | null;
  /** Median active-pool size at withdrawal time. */
  medianEasActive: number | null;
  /** Median number of exact-sum deposit pairs. */
  medianEasPair: number | null;
  meanEas: number | null;
  /** Buckets: 0, 1, 2, 3-5, 6-10, 11-50, >50 */
  histogram: Record<string, number>;
  /** Distinct L2-credit amounts seen among deposits / deposits whose credit is unique in window. */
  uniqueCreditShare: number | null;
}

const HISTOGRAM_KEYS = ['0', '1', '2', '3-5', '6-10', '11-50', '>50'];

function bucket(eas: number): string {
  if (eas === 0) return '0';
  if (eas === 1) return '1';
  if (eas === 2) return '2';
  if (eas <= 5) return '3-5';
  if (eas <= 10) return '6-10';
  if (eas <= 50) return '11-50';
  return '>50';
}

export function feeOf(amount: bigint, feeBps: number): bigint {
  if (feeBps <= 0) return 0n;
  return (amount * BigInt(feeBps)) / 10_000n;
}

/** Net amount after deducting a fee of `feeBps` (integer floor, as in Solidity `a*bps/10000`). */
export function applyFee(amount: bigint, feeBps: number): bigint {
  return amount - feeOf(amount, feeBps);
}

/**
 * Recover the gross/burn amount B such that applyFee(B, feeBps) === net.
 * applyFee is monotone non-decreasing and grows by at most 1 per unit step
 * when feeBps < 10000, so binary search finds an exact preimage.
 */
export function invertNet(net: bigint, feeBps: number): bigint {
  if (feeBps <= 0) return net;
  let lo = net;
  // Upper bound: net / (1 - p) < net * 2 for any sane fee (< 50%).
  let hi = net * 2n + 10n;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if (applyFee(mid, feeBps) < net) lo = mid + 1n;
    else hi = mid;
  }
  return lo;
}

export interface MatchOptions {
  /** Per-portal absolute tolerance in token base units (default 0 = exact credit match). */
  toleranceByPortal?: Record<string, bigint>;
  /** Lots with remaining balance <= threshold don't count toward the active pool (dust deposits). */
  dustThresholdByPortal?: Record<string, bigint>;
}

function before(a: DepositEvent, w: WithdrawalEvent): boolean {
  // A deposit can only fund a withdrawal whose exit burn happened after the
  // deposit landed. With L2 enrichment the relevant moment/block is the L2
  // exit, which precedes the L1 payout by the proving delay; without it we
  // fall back to the L1 payout block (a superset window).
  if (w.l2BlockNumber !== undefined) {
    // Deposit L1 block numbers and L2 block numbers are different chains, so
    // compare by time when L2-enriched.
    return a.timestamp < (w.l2Timestamp ?? w.timestamp);
  }
  if (a.blockNumber !== w.blockNumber) return a.blockNumber < w.blockNumber;
  return a.timestamp < w.timestamp;
}

function effectiveTs(w: WithdrawalEvent): number {
  return w.l2Timestamp ?? w.timestamp;
}

/**
 * Match withdrawals against deposits per portal with flow accounting.
 *
 * Deposits become lots with remaining balances as time advances. For each
 * withdrawal we compute three tiers (exact / feasible-single / active-pool),
 * then consume: an exact lot is spent whole if one exists, otherwise the
 * burn is drawn from the oldest lots first (splits allowed). This mirrors
 * the only hard constraint public data gives us — cumulative burns cannot
 * exceed cumulative credits — without claiming a specific flow happened.
 * Returns one WithdrawalMatch per withdrawal, in input order.
 */
export function matchWithdrawals(
  deposits: DepositEvent[],
  withdrawals: WithdrawalEvent[],
  opts: MatchOptions = {},
): WithdrawalMatch[] {
  const ordered = [...withdrawals].sort((a, b) =>
    a.blockNumber !== b.blockNumber ? a.blockNumber - b.blockNumber : a.timestamp - b.timestamp,
  );
  const byPortal = new Map<string, DepositEvent[]>();
  for (const d of deposits) {
    const list = byPortal.get(d.portalId) ?? [];
    list.push(d);
    byPortal.set(d.portalId, list);
  }
  for (const list of byPortal.values()) list.sort((a, b) => a.blockNumber - b.blockNumber);

  interface Lot {
    dep: DepositEvent;
    remaining: bigint;
  }
  const lotsByPortal = new Map<string, Lot[]>();
  const ptrByPortal = new Map<string, number>();

  const out = new Map<string, WithdrawalMatch>();
  for (const w of ordered) {
    // A burn amount inverted from the net payout is ambiguous by up to 2 base
    // units: fee floor plateaus mean two adjacent gross values can map to the
    // same net. Allow that slack only for inverted (estimated) burns.
    const tol = (opts.toleranceByPortal?.[w.portalId] ?? 0n) + (w.amountBurnEstimated ? 2n : 0n);
    const dust = opts.dustThresholdByPortal?.[w.portalId] ?? 0n;

    const pool = byPortal.get(w.portalId) ?? [];
    let ptr = ptrByPortal.get(w.portalId) ?? 0;
    const lots = lotsByPortal.get(w.portalId) ?? [];
    while (ptr < pool.length && before(pool[ptr], w)) {
      lots.push({ dep: pool[ptr], remaining: pool[ptr].amountCredit });
      ptr++;
    }
    ptrByPortal.set(w.portalId, ptr);
    lotsByPortal.set(w.portalId, lots);

    const exactLots = lots.filter(
      (l) => l.remaining === l.dep.amountCredit && absDiff(l.dep.amountCredit, w.amountBurn) <= tol,
    );
    const singleLots = lots.filter((l) => l.remaining >= w.amountBurn);
    const activeLots = lots.filter((l) => l.remaining > dust);

    let kind: MatchKind = 'none';
    if (exactLots.length > 0) {
      kind = exactLots.some((l) => l.dep.amountCredit === w.amountBurn) ? 'exact-credit' : 'tolerance';
    }
    const nearestPool = exactLots.length ? exactLots : singleLots.length ? singleLots : activeLots;
    const effTs = effectiveTs(w);
    const nearest = nearestPool.length
      ? Math.min(...nearestPool.map((l) => (effTs - l.dep.timestamp) / 3600))
      : null;

    // Pair tier: unordered pairs of untouched lots summing to the burn.
    // Counted by amount groups (two-pointer over sorted unique credits);
    // the chosen pair for consumption is the earliest chronological match.
    const untouched = lots.filter((l) => l.remaining === l.dep.amountCredit);
    const groups = new Map<string, { credit: bigint; lots: Lot[] }>();
    for (const l of untouched) {
      const k = l.dep.amountCredit.toString();
      const g = groups.get(k) ?? { credit: l.dep.amountCredit, lots: [] as Lot[] };
      g.lots.push(l);
      groups.set(k, g);
    }
    const uniq = [...groups.values()].sort((a, b) => (a.credit < b.credit ? -1 : a.credit > b.credit ? 1 : 0));
    let pairCount = 0;
    const pairLotSet = new Set<Lot>();
    for (let i = 0; i < uniq.length; i++) {
      const a = uniq[i];
      const lo = w.amountBurn - tol - a.credit;
      const hi = w.amountBurn + tol - a.credit;
      for (let j = i; j < uniq.length; j++) {
        const b = uniq[j];
        if (b.credit < lo) continue;
        if (b.credit > hi) break;
        pairCount += i === j ? (a.lots.length * (a.lots.length - 1)) / 2 : a.lots.length * b.lots.length;
        for (const lg of a.lots) pairLotSet.add(lg);
        for (const lg of b.lots) pairLotSet.add(lg);
      }
    }
    let chosenPair: [Lot, Lot] | null = null;
    pairSearch: for (let i = 0; i < untouched.length; i++) {
      for (let j = i + 1; j < untouched.length; j++) {
        if (absDiff(untouched[i].dep.amountCredit + untouched[j].dep.amountCredit, w.amountBurn) <= tol) {
          chosenPair = [untouched[i], untouched[j]];
          break pairSearch;
        }
      }
    }

    // Consume: exact round-trip spends that lot whole; else an exact-sum pair
    // spends both lots; otherwise FIFO draw from oldest lots.
    if (exactLots.length > 0) {
      exactLots[0].remaining = 0n;
    } else if (chosenPair) {
      chosenPair[0].remaining = 0n;
      chosenPair[1].remaining = 0n;
    } else {
      let need = w.amountBurn;
      for (const lot of lots) {
        if (need <= 0n) break;
        const take = lot.remaining < need ? lot.remaining : need;
        lot.remaining -= take;
        need -= take;
      }
    }

    out.set(w.id, {
      withdrawal: w,
      eas: exactLots.length,
      easSingle: singleLots.length,
      easActive: activeLots.length,
      easPair: pairCount,
      kind,
      nearestDeltaHours: nearest,
      candidateIds: exactLots.map((l) => l.dep.id),
      singleCandidateIds: singleLots.map((l) => l.dep.id),
      pairCandidateIds: [...pairLotSet].map((l) => l.dep.id),
    });
  }
  return withdrawals.map((w) => out.get(w.id)!);
}

function absDiff(a: bigint, b: bigint): bigint {
  return a >= b ? a - b : b - a;
}

export function computeStats(
  deposits: DepositEvent[],
  matches: WithdrawalMatch[],
): PortalStats[] {
  const portalIds = new Set<string>([
    ...deposits.map((d) => d.portalId),
    ...matches.map((m) => m.withdrawal.portalId),
  ]);
  const stats: PortalStats[] = [];
  for (const portalId of portalIds) {
    const pDeps = deposits.filter((d) => d.portalId === portalId);
    const pMatches = matches.filter((m) => m.withdrawal.portalId === portalId);
    const histogram: Record<string, number> = Object.fromEntries(HISTOGRAM_KEYS.map((k) => [k, 0]));
    for (const m of pMatches) histogram[bucket(m.eas)]++;

    const easValues = pMatches.map((m) => m.eas);
    const medianOf = (vals: number[]) =>
      vals.length ? [...vals].sort((a, b) => a - b)[Math.floor(vals.length / 2)] : null;
    const medianEas = medianOf(easValues);
    const medianEasSingle = medianOf(pMatches.map((m) => m.easSingle));
    const medianEasActive = medianOf(pMatches.map((m) => m.easActive));
    const medianEasPair = medianOf(pMatches.map((m) => m.easPair));
    const meanEas = easValues.length
      ? easValues.reduce((s, v) => s + v, 0) / easValues.length
      : null;

    const creditCounts = new Map<string, number>();
    for (const d of pDeps) creditCounts.set(d.amountCredit.toString(), (creditCounts.get(d.amountCredit.toString()) ?? 0) + 1);
    const uniqueCredits = [...creditCounts.values()].filter((c) => c === 1).length;

    stats.push({
      portalId,
      deposits: pDeps.length,
      withdrawals: pMatches.length,
      pctEas1: pMatches.length ? pMatches.filter((m) => m.eas === 1).length / pMatches.length : null,
      pctEasSingle1: pMatches.length
        ? pMatches.filter((m) => m.easSingle === 1).length / pMatches.length
        : null,
      pctNoCandidate: pMatches.length ? pMatches.filter((m) => m.eas === 0).length / pMatches.length : null,
      medianEas,
      medianEasSingle,
      medianEasActive,
      medianEasPair,
      meanEas,
      histogram,
      uniqueCreditShare: creditCounts.size ? uniqueCredits / creditCounts.size : null,
    });
  }
  return stats;
}

/** Format a base-unit integer string with token decimals, trimming trailing zeros. */
export function formatAmount(raw: string, decimals: number): string {
  if (decimals === 0) return raw;
  const neg = raw.startsWith('-');
  const digits = (neg ? raw.slice(1) : raw).padStart(decimals + 1, '0');
  const intPart = digits.slice(0, -decimals);
  const fracPart = digits.slice(-decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${intPart}${fracPart ? '.' + fracPart : ''}`;
}
