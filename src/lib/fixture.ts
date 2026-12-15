import {
  applyFee,
  type DepositEvent,
  type WithdrawalEvent,
} from './core';
import { buildSnapshot } from './indexer';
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
 * through the *real* matcher and snapshot builder, so every statistic on the
 * demo dashboard is computed by the same code path as live data.
 * Clearly labelled as fixture.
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

  return buildSnapshot(deposits, withdrawals, portals, {
    source: 'fixture',
    windowDays: 60,
    fromBlock: 26_000_000,
    toBlock: 26_900_000,
  });
}
