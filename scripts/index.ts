import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactUrls, runIndex } from '../src/lib/indexer';
import { buildFixtureSnapshot } from '../src/lib/fixture';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

type SnapshotT = Awaited<ReturnType<typeof runIndex>>;

/**
 * Merge a per-product run into the existing live snapshot (instead of
 * replacing other products' shards). Totals are recomputed from the merged
 * portal stats / withdrawal list.
 */
async function mergeWithExisting(fresh: SnapshotT): Promise<SnapshotT> {
  let existing: SnapshotT | null = null;
  try {
    existing = JSON.parse(await readFile(join(root, 'public/snapshot.json'), 'utf8'));
  } catch {
    return fresh;
  }
  if (!existing || existing.source !== 'live') return fresh;

  const freshIds = new Set(fresh.portals.map((p) => p.portalId));
  const portals = [...existing.portals.filter((p) => !freshIds.has(p.portalId)), ...fresh.portals];
  const freshWIds = new Set(fresh.withdrawals.map((w) => w.id));
  const withdrawals = [
    ...existing.withdrawals.filter((w) => !freshWIds.has(w.id)),
    ...fresh.withdrawals,
  ]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 300);

  const totalWd = portals.reduce((s, p) => s + p.withdrawals, 0);
  const weighted = (pick: (p: (typeof portals)[number]) => number | null) => {
    let num = 0;
    let den = 0;
    for (const p of portals) {
      const v = pick(p);
      if (v !== null && p.withdrawals > 0) {
        num += v * p.withdrawals;
        den += p.withdrawals;
      }
    }
    return den ? num / den : null;
  };
  const singles = withdrawals.map((w) => w.easSingle).sort((a, b) => a - b);

  return {
    ...fresh,
    portals,
    planned: fresh.planned.length ? fresh.planned : existing.planned,
    withdrawals,
    fromBlock: Math.min(existing.fromBlock, fresh.fromBlock),
    totals: {
      deposits: portals.reduce((s, p) => s + p.deposits, 0),
      withdrawals: totalWd,
      pctEas1OfMatched: weighted((p) => p.pctEas1),
      pctExact1OfAll: weighted((p) => p.pctEas1),
      pctSingle1OfAll: weighted((p) => p.pctEasSingle1),
      pctNoCandidate: weighted((p) => p.pctNoCandidate),
      medianEas: null,
      medianEasSingle: singles.length ? singles[Math.floor(singles.length / 2)] : null,
    },
  };
}

async function main() {
  const fixture = process.argv.includes('--fixture');
  const days = Number(arg('days', '90'));
  const product = arg('product', 'shield');
  // Default: MevBlocker public endpoint (archive-capable, 10k-block eth_getLogs cap
  // matches the indexer's window). Set ETH_RPC_URL to a keyed provider for speed.
  const rpcUrl = process.env.ETH_RPC_URL ?? 'https://rpc.mevblocker.io';

  const useCache = process.argv.includes('--use-cache');
  const fresh = fixture ? buildFixtureSnapshot() : await runIndex({ rpcUrl, days, product, useCache });
  const snapshot = fixture || product === 'all' ? fresh : await mergeWithExisting(fresh);

  const targets = [join(root, 'public/snapshot.json')];
  await Promise.all(targets.map((t) => mkdir(dirname(t), { recursive: true })));
  await Promise.all(targets.map((t) => writeFile(t, JSON.stringify(snapshot, null, 2) + '\n')));
  // eslint-disable-next-line no-console
  console.error(
    `[index] wrote snapshot (${snapshot.source}): ${snapshot.totals.deposits} deposits, ` +
      `${snapshot.totals.withdrawals} withdrawals -> ${targets.join(', ')}`,
  );
}

main().catch((e) => {
  // Redact URLs before logging: a keyed RPC URL embeds its API key in the path.
  // eslint-disable-next-line no-console
  console.error(redactUrls(e instanceof Error ? e.message : String(e)));
  process.exit(1);
});
