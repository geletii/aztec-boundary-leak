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
  status: 'live' | 'planned';
  deployment: string;
  notes?: string;
  daily: DailyCount[];
}

export interface WithdrawalView {
  id: string;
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
  kind: 'exact-credit' | 'tolerance' | 'none';
  nearestDeltaHours: number | null;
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
