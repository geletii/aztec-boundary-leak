# PortalScope — Aztec Boundary Leakage Analyzer

Open-source measurement of **boundary leakage** in Aztec portal products.

Aztec hides amounts inside L2: private transfers reveal neither sender,
recipient, nor value. But value must cross public L1 portals to enter and
leave, and every crossing is public: who paid, how much, when. For products
like **Shield** (human.tech), **Oxide / zk.money** (Aztec Labs) and **Nyx**,
each portal is its own tiny anonymity pool. **PrivacyCash** on Ethereum is
not an Aztec product — it is a competing privacy pool included as an
external reference, measured with the same matcher. This tool joins deposits
→ withdrawals per portal by exact L2-credited amount and time, and reports
the **effective anonymity set (EAS)** of every withdrawal: how many earlier
deposits of the same portal could have funded it.

The public dashboard shows aggregates only (EAS distributions, medians,
shares). Full candidate sets stay in the local snapshot for your own analysis.

## What it measures

| Product | Portals indexed | Pool notes |
|---|---|---|
| Shield | USDC + WETH TokenPortals (v6) | 0.5% fee each way; deposits via `SwapBridgeRouter` (optional fuel-swap leg); total deposits capped at $100k/month at launch |
| Oxide / zk.money | AZTEC, DAI, steakUSDC, sUSDS, WBTC, WETH portals | Single-use stealth deposit addresses swept by relayers; executor-mediated payouts |
| Nyx | USDC/USDT/WETH fund portals | Per-user receiver addresses swept by a relayer; Aave Earn vault portals not yet indexed (need share-price tolerance) |
| PrivacyCash (Ethereum) | ETH + USDT pools | **External reference, not an Aztec product.** Competing Ethereum privacy pool; deposits free, withdrawals 0.35% read from `transact()` calldata |
| TRAIN | _planned_ | HTLC hashlock linking instead of pool size; Aztec leg testnet-only today |

Addresses are pinned only from official sources (Shield contracts page,
Oxide bridges manifest) and verified against chain state. See
`src/lib/registry.ts`.

## Method (one paragraph)

Index ERC-20 `Transfer` logs into/out of each portal (grouped by tx), enrich
Shield deposits with their net `amount`+`fee` events and Shield withdrawals
with `withdraw()` calldata. Convert to L2 amounts: deposits at credited
amount (gross − fee), withdrawals at burned amount (calldata, or inverted
from the net payout). Deposits become flow lots with remaining balances;
per withdrawal we count three tiers — untouched deposits matching the burn
exactly, deposits whose remaining balance could sole-fund it, and the whole
active pool (dust lots excluded). Exact lots are spent whole, other burns
draw down oldest lots first. Details and limitations are in
`src/lib/core.ts` and on the dashboard.

Raw indexed events are cached in `.data/raw/<portal>.json` (gitignored) so
matcher iterations don't re-query the chain: re-run with `--use-cache`.

Shield exits are additionally enriched from an Aztec node: the exact L2
block that emitted each withdrawal message is located by recomputing its
hash from public calldata (see `src/lib/l2.ts`, with an on-chain regression
test), and candidate eligibility uses that exit time instead of the later
L1 payout. Internal Aztec transfers move value only within one product's
token silo (Oxide notes stay Oxide, Nyx stays Nyx, Shield cUSDC stays
cUSDC); crossing products requires a new observable L1 deposit — the
boundary this analyzer measures.

**Limitations.** Exact-amount matching is a lower bound on linkability:
private internal transfers/splits/merges widen the true set. Upstream legs
(Oxide stealth funding, Nyx receivers) and historical fee changes are not
joined yet. Pools reset at every deployment/rollup upgrade.

## Quick start

```bash
npm install
npm test            # matcher unit tests
npm run index:fixture   # synthetic demo snapshot (same matcher, no network)
npm run dev         # dashboard against the fixture snapshot
```

Live data (Ethereum mainnet, archive-capable RPC required):

```bash
# defaults to the MevBlocker public endpoint (10k-block eth_getLogs cap);
# set ETH_RPC_URL to a keyed provider (Alchemy/Infura/dRPC) for speed
ETH_RPC_URL=https://rpc.mevblocker.io npm run index -- --product shield --days 90
npm run build
```

`npm run index` writes `public/snapshot.json` (fetched by the web app at runtime)
and `public/snapshot.json`. Flags: `--product shield|oxide|all`, `--days N`.

## Deployment

Static site — deploy `dist/` anywhere (Cloudflare Pages, GitHub Pages).
`.github/workflows/deploy-pages.yml` builds and publishes to GitHub Pages on
push to `main`. Refresh data by running the indexer on a schedule and
committing the updated snapshot.

## Ethics & disclosure

Defensive measurement on public chain data, reported in aggregate.
Per-withdrawal candidate identities are not published by the dashboard.
Systematic findings are disclosed to the affected product teams before
public release. Ground-truth validation uses only the authors' own small
deposits through the products' normal, compliant flows.

## License

MIT. Not affiliated with Aztec Labs, human.tech, Nyx, or any product measured.
