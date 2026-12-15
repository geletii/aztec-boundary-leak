import {
  applyFee,
  computeStats,
  matchWithdrawals,
  type DepositEvent,
  type WithdrawalEvent,
} from './core';
import { portalsForProduct } from './registry';
import type { Snapshot } from './snapshot';

/** Deterministic PRNG so the demo snapshot is reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Synthetic demo data: plausible portal flows (round amounts, sparse days) run
 * through the *real* matcher, so every statistic on the demo dashboard is
 * computed by the same code path as live data. Clearly labelled as fixture.
 */
export function buildFixtureSnapshot(nowSec = Math.floor(Date.now() / 1000)): Snapshot {
  const rand = mulberry32(20261215);
  const portals = portalsForProduct('shield').concat(portalsForProduct('oxide').slice(0, 1));
  const deposits: DepositEvent[] = [];
  const withdrawals: WithdrawalEvent[] = [];
  let seq = 0;

  for (const p of portals) {
    const roundAmounts =
      p.decimals === 6
        ? [10n, 25n, 50n, 100n, 250n, 500n, 1000n].map((v) => v * 1_000_000n)
        : [5n, 10n, 25n, 50n, 100n, 200n].map((v) => v * 10n ** 16n); // 0.05 .. 2 ETH
    const localDeps: DepositEvent[] = [];
    for (let i = 0; i < 90; i++) {
      const dayOffset = Math.floor(rand() * 60);
      const ts = nowSec - dayOffset * 86400 - Math.floor(rand() * 86400);
      const gross = roundAmounts[Math.floor(rand() * roundAmounts.length)];
      const credit = applyFee(gross, p.feeBps);
      seq++;
      const d: DepositEvent = {
        id: `${p.id}-d${seq}`,
        portalId: p.id,
        txHash: `0xfixture${seq}`,
        blockNumber: 26_000_000 + seq * 1000,
        timestamp: ts,
        sender: '0xfixtureSender',
        amountGross: gross,
        amountCredit: credit,
        mode: rand() > 0.5 ? 'private' : 'public',
      };
      deposits.push(d);
      localDeps.push(d);
    }
    // Withdrawals: ~55% of deposits round-trip untouched, a few split.
    for (const d of localDeps) {
      if (rand() > 0.55) continue;
      seq++;
      const burn = d.amountCredit;
      withdrawals.push({
        id: `${p.id}-w${seq}`,
        portalId: p.id,
        txHash: `0xfixturew${seq}`,
        blockNumber: d.blockNumber + 5000 + Math.floor(rand() * 50000),
        timestamp: d.timestamp + 3600 * (2 + Math.floor(rand() * 240)),
        recipient: '0xfixtureRecipient',
        amountNet: applyFee(burn, p.feeBps),
        amountBurn: burn,
        amountBurnEstimated: false,
      });
    }
  }

  const dustThresholdByPortal: Record<string, bigint> = {};
  for (const p of portals) {
    if (p.dustThresholdUnits) dustThresholdByPortal[p.id] = BigInt(p.dustThresholdUnits);
  }
  const matches = matchWithdrawals(deposits, withdrawals, { dustThresholdByPortal });
  const statsByPortal = new Map(computeStats(deposits, matches).map((s) => [s.portalId, s]));
  const portalById = new Map(portals.map((p) => [p.id, p]));

  const views = matches
    .map((m) => {
      const cfg = portalById.get(m.withdrawal.portalId)!;
      return {
        id: m.withdrawal.id,
        portalId: m.withdrawal.portalId,
        asset: cfg.asset,
        symbol: cfg.symbol,
        decimals: cfg.decimals,
        timestamp: new Date(m.withdrawal.timestamp * 1000).toISOString(),
        amountNet: m.withdrawal.amountNet.toString(),
        amountBurn: m.withdrawal.amountBurn.toString(),
        amountBurnEstimated: m.withdrawal.amountBurnEstimated,
        eas: m.eas,
        easSingle: m.easSingle,
        easActive: m.easActive,
        kind: m.kind,
        nearestDeltaHours: m.nearestDeltaHours,
      };
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 300);

  const matchedEas = matches.filter((m) => m.eas > 0).map((m) => m.eas);
  const totals = {
    deposits: deposits.length,
    withdrawals: withdrawals.length,
    pctEas1OfMatched: matchedEas.length
      ? matchedEas.filter((e) => e === 1).length / matchedEas.length
      : null,
    pctExact1OfAll: withdrawals.length
      ? matches.filter((m) => m.eas === 1).length / withdrawals.length
      : null,
    pctSingle1OfAll: withdrawals.length
      ? matches.filter((m) => m.easSingle === 1).length / withdrawals.length
      : null,
    pctNoCandidate: withdrawals.length
      ? matches.filter((m) => m.eas === 0).length / withdrawals.length
      : null,
    medianEas: matchedEas.length ? [...matchedEas].sort((a, b) => a - b)[Math.floor(matchedEas.length / 2)] : null,
    medianEasSingle: matches.length
      ? [...matches.map((m) => m.easSingle)].sort((a, b) => a - b)[Math.floor(matches.length / 2)]
      : null,
  };

  return {
    version: 1,
    generatedAt: new Date(nowSec * 1000).toISOString(),
    source: 'fixture',
    windowDays: 60,
    fromBlock: 26_000_000,
    toBlock: 26_900_000,
    portals: portals.map((p) => {
      const s = statsByPortal.get(p.id);
      const days = new Map<string, { deposits: number; withdrawals: number }>();
      for (const d of deposits.filter((x) => x.portalId === p.id)) {
        const date = new Date(d.timestamp * 1000).toISOString().slice(0, 10);
        const cur = days.get(date) ?? { deposits: 0, withdrawals: 0 };
        cur.deposits++;
        days.set(date, cur);
      }
      for (const w of withdrawals.filter((x) => x.portalId === p.id)) {
        const date = new Date(w.timestamp * 1000).toISOString().slice(0, 10);
        const cur = days.get(date) ?? { deposits: 0, withdrawals: 0 };
        cur.withdrawals++;
        days.set(date, cur);
      }
      return {
        ...(s ?? {
          portalId: p.id,
          deposits: 0,
          withdrawals: 0,
          pctEas1: null,
          pctEasSingle1: null,
          pctNoCandidate: null,
          medianEas: null,
          medianEasSingle: null,
          medianEasActive: null,
          meanEas: null,
          histogram: {},
          uniqueCreditShare: null,
        }),
        product: p.product,
        asset: p.asset,
        symbol: p.symbol,
        decimals: p.decimals,
        portal: p.portal,
        token: p.token,
        feeBps: p.feeBps,
        status: p.status,
        deployment: p.deployment,
        notes: p.notes,
        daily: [...days.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, v]) => ({ date, ...v })),
      };
    }),
    planned: [],
    withdrawals: views,
    totals,
  };
}
