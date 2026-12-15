import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runIndex } from '../src/lib/indexer';
import { buildFixtureSnapshot } from '../src/lib/fixture';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const fixture = process.argv.includes('--fixture');
  const days = Number(arg('days', '90'));
  const product = arg('product', 'shield');
  // Default: MevBlocker public endpoint (archive-capable, 10k-block eth_getLogs cap
  // matches the indexer's window). Set ETH_RPC_URL to a keyed provider for speed.
  const rpcUrl = process.env.ETH_RPC_URL ?? 'https://rpc.mevblocker.io';

  const useCache = process.argv.includes('--use-cache');
  const snapshot = fixture
    ? buildFixtureSnapshot()
    : await runIndex({ rpcUrl, days, product, useCache });

  const targets = [join(root, 'src/data/snapshot.json'), join(root, 'public/snapshot.json')];
  await Promise.all(targets.map((t) => mkdir(dirname(t), { recursive: true })));
  await Promise.all(targets.map((t) => writeFile(t, JSON.stringify(snapshot, null, 2) + '\n')));
  // eslint-disable-next-line no-console
  console.error(
    `[index] wrote snapshot (${snapshot.source}): ${snapshot.totals.deposits} deposits, ` +
      `${snapshot.totals.withdrawals} withdrawals -> ${targets.join(', ')}`,
  );
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
