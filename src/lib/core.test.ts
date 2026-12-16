import { describe, expect, it } from 'vitest';
import {
  applyFee,
  computeStats,
  invertNet,
  matchWithdrawals,
  type DepositEvent,
  type WithdrawalEvent,
} from './core';

let seq = 0;
function dep(over: Partial<DepositEvent>): DepositEvent {
  seq++;
  return {
    id: `d${seq}`,
    portalId: 'shield-usdc',
    txHash: `0xdep${seq}`,
    blockNumber: 100 + seq,
    timestamp: 1_700_000_000 + seq * 3600,
    sender: '0xsender',
    amountGross: 100_000_000n,
    amountCredit: 99_500_000n, // 100 USDC gross, 0.5% fee -> 99.5 credited
    ...over,
  } as DepositEvent;
}

function wd(over: Partial<WithdrawalEvent>): WithdrawalEvent {
  seq++;
  return {
    id: `w${seq}`,
    portalId: 'shield-usdc',
    txHash: `0xwd${seq}`,
    blockNumber: 1000 + seq,
    timestamp: 1_700_000_000 + 100 * 3600 + seq,
    recipient: '0xrecipient',
    amountNet: 99_002_500n, // 99.5 burned, 0.5% fee -> 99.0025 paid out
    amountBurn: 99_500_000n,
    amountBurnEstimated: false,
    ...over,
  } as WithdrawalEvent;
}

describe('fee math', () => {
  it('applyFee deducts basis points with floor', () => {
    expect(applyFee(100_000_000n, 50)).toBe(99_500_000n);
    expect(applyFee(99_500_000n, 50)).toBe(99_002_500n);
    expect(applyFee(123n, 0)).toBe(123n);
  });

  it('invertNet recovers the burn amount from the net payout', () => {
    // Fee flooring plateaus: 99_499_999 and 99_500_000 both net to 99_002_500;
    // invertNet returns the smallest preimage.
    expect(invertNet(99_002_500n, 50)).toBe(99_499_999n);
    expect(applyFee(invertNet(99_002_500n, 50), 50)).toBe(99_002_500n);
    expect(invertNet(applyFee(1_234_567_890n, 50), 50)).toBeLessThanOrEqual(1_234_567_890n);
    expect(applyFee(invertNet(applyFee(1_234_567_890n, 50), 50), 50)).toBe(applyFee(1_234_567_890n, 50));
    expect(invertNet(555n, 0)).toBe(555n);
  });
});

describe('matchWithdrawals', () => {
  it('links a round-trip withdrawal to its unique deposit by L2 credit', () => {
    const d = dep({});
    const w = wd({});
    const matches = matchWithdrawals([d], [w]);
    expect(matches).toHaveLength(1);
    expect(matches[0].eas).toBe(1);
    expect(matches[0].kind).toBe('exact-credit');
    expect(matches[0].candidateIds).toEqual([d.id]);
  });

  it('counts duplicate-amount deposits as an anonymity set and consumes FIFO', () => {
    const d1 = dep({ blockNumber: 10, timestamp: 1_000 });
    const d2 = dep({ blockNumber: 11, timestamp: 2_000 });
    const w1 = wd({ blockNumber: 100, timestamp: 10_000 });
    const w2 = wd({ blockNumber: 101, timestamp: 11_000 });
    const matches = matchWithdrawals([d1, d2], [w1, w2]);
    expect(matches[0].eas).toBe(2);
    expect(matches[1].eas).toBe(1);
    expect(matches[1].candidateIds).toEqual([d2.id]);
  });

  it('excludes deposits that land after the withdrawal is finalized', () => {
    const late = dep({ blockNumber: 5000, timestamp: 9_999_999 });
    const w = wd({ blockNumber: 100, timestamp: 10_000 });
    const matches = matchWithdrawals([late], [w]);
    expect(matches[0].eas).toBe(0);
    expect(matches[0].kind).toBe('none');
  });

  it('does not match across portals', () => {
    const d = dep({ portalId: 'shield-weth' });
    const w = wd({ portalId: 'shield-usdc' });
    expect(matchWithdrawals([d], [w])[0].eas).toBe(0);
  });

  it('reports feasible single-source and active-pool tiers with split consumption', () => {
    // Aggregation: no single deposit covers the burn, but the pool does.
    const d1 = dep({ amountCredit: 60n, amountGross: 60n, blockNumber: 10, timestamp: 1_000 });
    const d2 = dep({ amountCredit: 40n, amountGross: 40n, blockNumber: 11, timestamp: 2_000 });
    const w = wd({ amountBurn: 100n, amountNet: 100n, blockNumber: 100, timestamp: 10_000 });
    const m = matchWithdrawals([d1, d2], [w]);
    expect(m[0].eas).toBe(0);
    expect(m[0].easSingle).toBe(0);
    expect(m[0].easActive).toBe(2);
    expect(m[0].easPair).toBe(1);
    expect(m[0].pairCandidateIds.sort()).toEqual([d1.id, d2.id].sort());
  });

  it('counts multiple exact-sum pairs and spends the earliest pair', () => {
    const a = dep({ amountCredit: 30n, amountGross: 30n, blockNumber: 10, timestamp: 1_000 });
    const b = dep({ amountCredit: 70n, amountGross: 70n, blockNumber: 11, timestamp: 2_000 });
    const c = dep({ amountCredit: 40n, amountGross: 40n, blockNumber: 12, timestamp: 3_000 });
    const d = dep({ amountCredit: 60n, amountGross: 60n, blockNumber: 13, timestamp: 4_000 });
    const w1 = wd({ amountBurn: 100n, amountNet: 100n, blockNumber: 100, timestamp: 10_000 });
    const w2 = wd({ amountBurn: 100n, amountNet: 100n, blockNumber: 101, timestamp: 11_000 });
    const m = matchWithdrawals([a, b, c, d], [w1, w2]);
    expect(m[0].easPair).toBe(2); // (30,70) and (40,60)
    expect(m[1].easPair).toBe(1); // remaining pair
    expect(m[1].easActive).toBe(2); // counted before this withdrawal spends them
  });

  it('counts deposits that could sole-fund a partial withdrawal', () => {
    const big = dep({ amountCredit: 200n, amountGross: 200n, blockNumber: 10, timestamp: 1_000 });
    const small = dep({ amountCredit: 50n, amountGross: 50n, blockNumber: 11, timestamp: 2_000 });
    const w = wd({ amountBurn: 100n, amountNet: 100n, blockNumber: 100, timestamp: 10_000 });
    const m = matchWithdrawals([big, small], [w]);
    expect(m[0].eas).toBe(0);
    expect(m[0].easSingle).toBe(1);
    expect(m[0].easActive).toBe(2);
  });

  it('spends an exact lot whole instead of FIFO-drawing older deposits', () => {
    const old = dep({ amountCredit: 50n, amountGross: 50n, blockNumber: 10, timestamp: 1_000 });
    const exact = dep({ amountCredit: 100n, amountGross: 100n, blockNumber: 11, timestamp: 2_000 });
    const w1 = wd({ amountBurn: 100n, amountNet: 100n, blockNumber: 100, timestamp: 10_000 });
    const w2 = wd({ amountBurn: 50n, amountNet: 50n, blockNumber: 101, timestamp: 11_000 });
    const m = matchWithdrawals([old, exact], [w1, w2]);
    expect(m[0].candidateIds).toEqual([exact.id]);
    expect(m[1].eas).toBe(1);
    expect(m[1].candidateIds).toEqual([old.id]);
  });

  it('ignores dust lots in the active pool but not exact matches', () => {
    const dust = dep({ amountCredit: 1n, amountGross: 1n, blockNumber: 10, timestamp: 1_000 });
    const real = dep({ amountCredit: 100n, amountGross: 100n, blockNumber: 11, timestamp: 2_000 });
    const w = wd({ amountBurn: 100n, amountNet: 100n, blockNumber: 100, timestamp: 10_000 });
    const m = matchWithdrawals([dust, real], [w], {
      dustThresholdByPortal: { 'shield-usdc': 10n },
    });
    expect(m[0].easActive).toBe(1);
    expect(m[0].eas).toBe(1);
  });

  it('uses the L2 exit time to exclude deposits after the burn but before L1 payout', () => {
    const early = dep({ amountCredit: 100n, amountGross: 100n, blockNumber: 10, timestamp: 1_000 });
    const afterExit = dep({ amountCredit: 100n, amountGross: 100n, blockNumber: 999, timestamp: 9_000 });
    // L1 payout at ts=10000/block 1000; the actual L2 burn happened at ts=5000.
    const w = wd({
      amountBurn: 100n,
      amountNet: 100n,
      blockNumber: 1000,
      timestamp: 10_000,
      l2BlockNumber: 555,
      l2Timestamp: 5_000,
    });
    const m = matchWithdrawals([early, afterExit], [w]);
    expect(m[0].eas).toBe(1);
    expect(m[0].candidateIds).toEqual([early.id]);
    expect(m[0].nearestDeltaHours).toBeCloseTo((5_000 - 1_000) / 3600, 6);
  });

  it('supports per-portal tolerance windows', () => {
    const d = dep({ amountCredit: 99_500_001n });
    const w = wd({});
    expect(matchWithdrawals([d], [w])[0].eas).toBe(0);
    const m = matchWithdrawals([d], [w], { toleranceByPortal: { 'shield-usdc': 2n } });
    expect(m[0].eas).toBe(1);
    expect(m[0].kind).toBe('tolerance');
  });
});

describe('computeStats', () => {
  it('summarizes EAS distribution and unique-credit share', () => {
    const d1 = dep({ amountCredit: 10n });
    const d2 = dep({ amountCredit: 10n });
    const d3 = dep({ amountCredit: 20n });
    const w1 = wd({ amountBurn: 10n, amountNet: 10n });
    const w2 = wd({ amountBurn: 20n, amountNet: 20n });
    const matches = matchWithdrawals([d1, d2, d3], [w1, w2]);
    const stats = computeStats([d1, d2, d3], matches);
    expect(stats).toHaveLength(1);
    expect(stats[0].deposits).toBe(3);
    expect(stats[0].withdrawals).toBe(2);
    expect(stats[0].pctEas1).toBe(0.5);
    expect(stats[0].histogram['2']).toBe(1);
    expect(stats[0].histogram['1']).toBe(1);
    expect(stats[0].uniqueCreditShare).toBe(0.5);
  });
});
