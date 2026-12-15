/**
 * Portal registry: live Aztec portal products worth measuring.
 *
 * Addresses are taken only from official product sources and pinned here:
 *  - Shield: https://support.shield.human.tech/contracts (Aztec v6 set, deployment 6.0.0_2026-11-02)
 *  - Oxide:  https://v6-prod.oxide.zk.money/v6/v6-prod/bridges/current.json (bridges manifest, fetched 2026-12-15)
 *  - Nyx:    https://docs.nyx.money/technical-docs/smart-contracts (address list pending; see roadmap)
 *
 * A "shard" is one portal contract = one anonymity pool. Rollup upgrades deploy
 * new portals, so pools reset per deployment; a shard never mixes deployments.
 */

export type AdapterKind = 'shield' | 'oxide' | 'nyx' | 'privacycash';

export interface PortalConfig {
  id: string;
  product: 'Shield' | 'Oxide' | 'Nyx' | 'PrivacyCash';
  asset: string;
  symbol: string;
  decimals: number;
  portal: string;
  token: string;
  l2Token?: string;
  /** Portal fee in basis points applied on deposit and on withdrawal (Shield: 50 = 0.5% each way). */
  feeBps: number;
  /** Per-leg overrides (e.g. PrivacyCash: deposits free, withdrawals 35 bps). */
  depositFeeBps?: number;
  withdrawFeeBps?: number;
  /** Absolute tolerance in base units for matching (e.g. dynamic fee components). */
  toleranceUnits?: string;
  adapter: AdapterKind;
  status: 'live' | 'planned';
  /** First block to scan (deployment block), if known. */
  deployedAtBlock?: number;
  /** Lots at or below this remaining balance (base units) don't count as active pool (dust filtering). */
  dustThresholdUnits?: string;
  deployment: string;
  notes?: string;
}

export const SHIELD_PORTALS: PortalConfig[] = [
  {
    id: 'shield-usdc',
    product: 'Shield',
    asset: 'USDC',
    symbol: 'USDC',
    decimals: 6,
    portal: '0x6c34d66633ffc36be2dfddc7b0c652fbb305e74c',
    token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    l2Token: '0x30112e52178143b74cf6037d047bbba924f4b0db8aab587a340aacfc6ecb4f38',
    feeBps: 50,
    adapter: 'shield',
    status: 'live',
    deployedAtBlock: 26323736,
    dustThresholdUnits: '10000', // $0.01 in USDC base units; Shield emits many 0.000001 deposits
    deployment: 'Shield v6 6.0.0_2026-11-02',
    notes:
      'Deposits may arrive via SwapBridgeRouter (0x6c722f03ada9a1cdb12ea4c0b265f85b82d50288), optionally with a fuel swap leg in the same tx. Deposit events carry net amount+fee; withdrawals have no event, gross is read from calldata.',
  },
  {
    id: 'shield-weth',
    product: 'Shield',
    asset: 'ETH/WETH',
    symbol: 'WETH',
    decimals: 18,
    portal: '0x477a911f76c44a5d3e5e692c59945263f61426c4',
    token: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    l2Token: '0x2a36cedc4f7fa6bd9fbb77ab799737f30d12cd86ffa9d9d63737d51a6e7247fe',
    feeBps: 50,
    adapter: 'shield',
    status: 'live',
    deployedAtBlock: 26331914,
    dustThresholdUnits: '10000000000000', // 1e13 wei ~ $0.03 at $3000/ETH
    deployment: 'Shield v6 6.0.0_2026-11-02',
    notes: 'Native ETH deposits are wrapped to WETH by the router in the same tx; the portal sees WETH transfers.',
  },
];

/** Oxide portals pinned from the live bridges manifest (updatedAt 2026-12-11 in the fetched copy). */
export const OXIDE_PORTALS: PortalConfig[] = [
  {
    id: 'oxide-aztec',
    product: 'Oxide',
    asset: 'AZTEC',
    symbol: 'AZTEC',
    decimals: 18,
    portal: '0x0eBfB56810Fa95e8B0A4cAFe4a58fF1A630F5635',
    token: '0xa27ec0006e59f245217ff08cd52a7e8b169e62d2',
    l2Token: '0x05d6adb6aa27055e4c543dcbbfb2f7f908968cc4bdf60138bd90741de42f756b',
    feeBps: 0,
    adapter: 'oxide',
    status: 'live',
    deployedAtBlock: 26607118,
    deployment: 'Oxide v6-prod dep-v6',
    notes: 'Deposits arrive via single-use stealth addresses swept by a relayer. Payouts may be executor-mediated (2-hop transfers).',
  },
  {
    id: 'oxide-dai',
    product: 'Oxide',
    asset: 'DAI',
    symbol: 'DAI',
    decimals: 18,
    portal: '0xCB99C58Fe81Ae6b2cB4835e46F7b703745879042',
    token: '0x6b175474e89094c44da98b954eedeac495271d0f',
    l2Token: '0x11d2bed21a36289fd6f6a6af93a546b5be7115caf957f0f700f42d56e25fe0a3',
    feeBps: 0,
    adapter: 'oxide',
    status: 'live',
    deployedAtBlock: 26276712,
    deployment: 'Oxide v6-prod dep-v6',
    notes: 'zk.money also accepts USDC/USDT sent to the stealth address and swapped into DAI before deposit (funding leg not yet indexed separately).',
  },
  {
    id: 'oxide-steakusdc',
    product: 'Oxide',
    asset: 'steakUSDC',
    symbol: 'steakUSDC',
    decimals: 18,
    portal: '0x4a29C4b0ED569621f0B38Aa2EF7633A950207bDf',
    token: '0xbeef088055857739c12cd3765f20b7679def0f51',
    l2Token: '0x0860d00c9f0c9c2dbf4003c0c19dc0a3b372dd92234c0ec8c320de659bc03775',
    feeBps: 0,
    adapter: 'oxide',
    status: 'live',
    deployedAtBlock: 26399894,
    deployment: 'Oxide v6-prod dep-v6',
  },
  {
    id: 'oxide-susds',
    product: 'Oxide',
    asset: 'sUSDS',
    symbol: 'sUSDS',
    decimals: 18,
    portal: '0x2EbFEE284bABf94869FAC44BC85eDb3C34e536D8',
    token: '0xa3931d71877c0e7a3148cb7eb4463524fec27fbd',
    l2Token: '0x2905e147613fbf166db8a599524724b1fedce4d97caaf55a9d9b174ba2dc18ac',
    feeBps: 0,
    adapter: 'oxide',
    status: 'live',
    deployedAtBlock: 26276922,
    deployment: 'Oxide v6-prod dep-v6',
  },
  {
    id: 'oxide-wbtc',
    product: 'Oxide',
    asset: 'WBTC',
    symbol: 'WBTC',
    decimals: 8,
    portal: '0x9A7cB6392306A15C48F0DC34475b7cA6bdE3D2E4',
    token: '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599',
    l2Token: '0x0f5725537bc28758b1fe79ae7f74cac2e5d2e6f61e03fc979b3705ffaa5cde6a',
    feeBps: 0,
    adapter: 'oxide',
    status: 'live',
    deployedAtBlock: 26607117,
    deployment: 'Oxide v6-prod dep-v6',
  },
  {
    id: 'oxide-weth',
    product: 'Oxide',
    asset: 'WETH',
    symbol: 'WETH',
    decimals: 18,
    portal: '0x1343b7E36E0B1aA3d6682BCB772196e24363e416',
    token: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    l2Token: '0x19d0cf61db0dfec05d7116830f7800e7377e2020757c1773da1e0cc7dbf2b2b5',
    feeBps: 0,
    adapter: 'oxide',
    status: 'live',
    deployedAtBlock: 26607118,
    deployment: 'Oxide v6-prod dep-v6',
  },
];

/**
 * Nyx fund/send portals (USDC/USDT/WETH), pinned from
 * https://docs.nyx.money/technical-docs/smart-contracts (Nyx Alpha v6 mainnet).
 * Earn side (Token Vault Portal 0xe5a16035ac5566b4e7cc48ab439813e5bef20c34 and
 * waEth* portals) is not indexed yet: vault flows need Aave share-price
 * tolerance and the vault portal moves several tokens through one contract.
 * Fee assumption: none taken between transfer-in and credit / burn and payout
 * (verify against portal contracts when their ABIs are pinned).
 */
export const NYX_PORTALS: PortalConfig[] = [
  {
    id: 'nyx-usdc',
    product: 'Nyx',
    asset: 'USDC',
    symbol: 'USDC',
    decimals: 6,
    portal: '0x32548cfb68d0ee0a32b5aed7aec390099a542a73',
    token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    feeBps: 0,
    adapter: 'nyx',
    status: 'live',
    deployedAtBlock: 26330499,
    dustThresholdUnits: '10000',
    deployment: 'Nyx Alpha v6',
    notes: 'Funding: user -> per-user receiver address -> relayer sweeps receiver into this portal. Withdrawals are relayer-submitted to the recipient.',
  },
  {
    id: 'nyx-usdt',
    product: 'Nyx',
    asset: 'USDT',
    symbol: 'USDT',
    decimals: 6,
    portal: '0x902ee10957b72687b6a44762fc27a32bc8f980bb',
    token: '0xdAC17F9180829353035a14948b045e7D620f779D',
    feeBps: 0,
    adapter: 'nyx',
    status: 'live',
    deployedAtBlock: 26330503,
    dustThresholdUnits: '10000',
    deployment: 'Nyx Alpha v6',
  },
  {
    id: 'nyx-weth',
    product: 'Nyx',
    asset: 'WETH',
    symbol: 'WETH',
    decimals: 18,
    portal: '0x2ab479ba9d6997eaea5c83aea8ceafbbb25d254f',
    token: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    feeBps: 0,
    adapter: 'nyx',
    status: 'live',
    deployedAtBlock: 26330507,
    dustThresholdUnits: '10000000000000',
    deployment: 'Nyx Alpha v6',
  },
];

/**
 * Privacy Cash pools on Ethereum mainnet (for comparison with Aztec portals).
 * Pinned from the official deployment table in Privacy-Cash/privacy-cash-core-evm.
 * Both pools share the Nova-style `transact(Proof, ExtData)` entrypoint:
 * extData carries recipient/extAmount/fee in calldata, so amounts are read
 * exactly; no amount events exist (only NewCommitment/NewNullifier).
 */
export const PRIVACYCASH_PORTALS: PortalConfig[] = [
  {
    id: 'privacycash-eth',
    product: 'PrivacyCash',
    asset: 'ETH',
    symbol: 'ETH',
    decimals: 18,
    portal: '0x77A10AE3E513c2D73D73eb52212c6918C8830dd0',
    token: '0x0000000000000000000000000000000000000000',
    feeBps: 35,
    depositFeeBps: 0,
    withdrawFeeBps: 35,
    adapter: 'privacycash',
    status: 'live',
    deployedAtBlock: 25074681,
    dustThresholdUnits: '10000000000000',
    deployment: 'PrivacyCash EVM mainnet (EtherPool)',
    notes: 'Deposits free; withdrawals 0.35% + dynamic network fee taken by the relayer. Circuit spends at most 2 notes per withdrawal.',
  },
  {
    id: 'privacycash-usdt',
    product: 'PrivacyCash',
    asset: 'USDT',
    symbol: 'USDT',
    decimals: 6,
    portal: '0xC88F4dF2B6EdDd6B6Bdf95A0177f50C90Fa7527f',
    token: '0xdAC17F9180829353035a14948b045e7D620f779D',
    feeBps: 35,
    depositFeeBps: 0,
    withdrawFeeBps: 35,
    adapter: 'privacycash',
    status: 'live',
    deployedAtBlock: 25126917,
    dustThresholdUnits: '10000',
    deployment: 'PrivacyCash EVM mainnet (ERCPool USDT)',
    notes: 'Deposits free; withdrawals 0.35% + dynamic network fee. Amounts taken from transact() extData, cross-checked against ERC20 transfers.',
  },
];

export interface PlannedProduct {
  id: string;
  product: string;
  status: 'planned';
  assets: string;
  notes: string;
}

/** Products not yet indexable on mainnet: testnet-only, PoC, or a different linking mechanism. */
export const PLANNED_PRODUCTS: PlannedProduct[] = [
  {
    id: 'train',
    product: 'TRAIN',
    status: 'planned',
    assets: 'cross-chain HTLC swaps',
    notes:
      'Aztec leg is testnet-only at the time of writing and links by hashlock rather than by pool size; needs a hashlock-equality detector, not the portal matcher.',
  },
  {
    id: 'warptoad',
    product: 'WarpToad',
    status: 'planned',
    assets: 'cross-chain private transfers (testnet)',
    notes:
      'Deployments found are Sepolia/Aztec-testnet only; its shared-pool design also needs commitment/nullifier-level analysis rather than portal transfers.',
  },
  {
    id: 'substance',
    product: 'Substance Aztec-EVM Bridge',
    status: 'planned',
    assets: 'ERC-7683 intents Aztec <-> OP Stack',
    notes: 'Public PoC, explicitly not deployed to mainnet (Sepolia/Base Sepolia + Aztec devnet).',
  },
  {
    id: 'feejuice',
    product: 'Aztec FeeJuicePortal (canonical)',
    status: 'planned',
    assets: 'AZTEC -> Fee Juice (one-way)',
    notes:
      'Canonical portal 0x534361be805ca30bdb6404eC5E6cDAFFB3E9f3b3 names the L2 recipient in the deposit itself and has no user withdrawals (outflows are protocol fee payouts), so the deposit->withdrawal matcher does not apply.',
  },
];

export const ALL_PORTALS: PortalConfig[] = [
  ...SHIELD_PORTALS,
  ...OXIDE_PORTALS,
  ...NYX_PORTALS,
  ...PRIVACYCASH_PORTALS,
];

export function portalsForProduct(product: string): PortalConfig[] {
  if (product === 'all') return ALL_PORTALS.filter((p) => p.status === 'live');
  return ALL_PORTALS.filter((p) => p.status === 'live' && p.product.toLowerCase() === product.toLowerCase());
}
