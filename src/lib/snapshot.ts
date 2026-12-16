import type { PortalStats } from './core';

export interface DailyCount {
  date: string; // YYYY-MM-DD (UTC)
  deposits: number;
  withdrawals: number;
}

export interface PortalSnapshot extends PortalStats {
  product: string;
  asset: string;
  symbol: string;
  decimals: number;
  portal: string;
  token: string;
  feeBps: number;
  depositFeeBps?: number;
  withdrawFeeBps?: number;
  status: 'live' | 'planned';
  deployment: string;
  notes?: string;
  /** Withdrawals enriched with an exact L2 exit block (Shield only, for now). */
  enrichedExits?: number;
  daily: DailyCount[];
}

export interface WithdrawalView {
  id: string;
  txHash: string;
  /** Exact L2 exit block timestamp (ISO) when enriched from an Aztec node, else null. */
  l2Timestamp: string | null;
  portalId: string;
  asset: string;
  symbol: string;
  decimals: number;
  /** ISO timestamp of the L1 payout. */
  timestamp: string;
  amountNet: string;
  amountBurn: string;
  amountBurnEstimated: boolean;
  eas: number;
  easSingle: number;
  easActive: number;
  easPair: number;
  kind: 'exact-credit' | 'tolerance' | 'none';
  nearestDeltaHours: number | null;
}

/**
 * Single-transaction check entry (public dashboard dataset).
 * Deliberately contains NO addresses and NO deposit tx hashes: candidates are
 * shown only as amount + time options, never as an asserted linked wallet.
 */
export interface TxCheckCandidate {
  amountCredit: string;
  timestamp: string;
  deltaHours: number;
}

export interface TxCheck {
  txHash: string;
  portalId: string;
  timestamp: string;
  amountNet: string;
  amountBurn: string;
  eas: number;
  easSingle: number;
  easPair: number;
  easActive: number;
  /** Total feasible candidate deposits (single-source ∪ pair members). */
  candidateCount: number;
  /** Shuffled sample (max 25) of those candidates, amount+time only. */
  candidates: TxCheckCandidate[];
}

export interface PlannedProductView {
  id: string;
  product: string;
  assets: string;
  notes: string;
}

export interface Snapshot {
  version: 1;
  generatedAt: string;
  source: 'live' | 'fixture';
  windowDays: number;
  fromBlock: number;
  toBlock: number;
  /** Per-portal stats. Includes live-indexed portals only; planned products are separate. */
  portals: PortalSnapshot[];
  planned: PlannedProductView[];
  /** Recent withdrawals with their anonymity-set sizes (aggregates only; no candidate pairs). */
  withdrawals: WithdrawalView[];
  /** Per-withdrawal masked candidate sets for the single-transaction check UI. */
  checks: TxCheck[];
  totals: {
    deposits: number;
    withdrawals: number;
    /** Withdrawals with exactly one candidate / all withdrawals with at least one candidate. */
    pctEas1OfMatched: number | null;
    /** Share of ALL withdrawals with exactly one exact-tier candidate. */
    pctExact1OfAll: number | null;
    /** Share of ALL withdrawals with exactly one feasible single source. */
    pctSingle1OfAll: number | null;
    pctNoCandidate: number | null;
    medianEas: number | null;
    medianEasSingle: number | null;
  };
}
