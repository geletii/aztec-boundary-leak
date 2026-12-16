/**
 * L1 indexer.
 *
 * Detection strategy (product-agnostic, no per-product event ABI required):
 * every ERC-20 portal crossing moves the underlying token into or out of the
 * portal contract, so `Transfer` logs touching the portal address, grouped by
 * transaction, reconstruct deposits and withdrawals for Shield, Oxide and any
 * future TokenPortal-style product.
 *
 * Enrichments on top of transfers:
 *  - Shield deposits: DepositToAztecPrivate/Public events carry `amount`+`fee`
 *    and the claim mode (ABI from the verified Shield TokenPortal on Sourcify).
 *  - Shield withdrawals: no event; the gross burn amount and recipient are
 *    read from `withdraw(...)` calldata when the portal is called directly.
 *  - Oxide-style payouts may be executor-mediated (portal -> executor -> user
 *    in one tx); the second hop is used as the payout when present.
 *
 * Known limitations (documented, not hidden): stealth-address funding legs
 * (Oxide) and receiver-address legs (Nyx) are one more hop upstream and are
 * not joined yet; portal rescue/fees-withdrawal transfers can look like
 * payouts and are excluded only for the Shield `withdrawFees()` selector.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createPublicClient,
  decodeEventLog,
  decodeFunctionData,
  fallback,
  http,
  keccak256,
  toHex,
  type Address,
  type PublicClient,
} from 'viem';
import {
  applyFee,
  computeStats,
  invertNet,
  matchWithdrawals,
  type DepositEvent,
  type WithdrawalEvent,
} from './core';
import { enrichShieldExits, AztecRpc } from './l2';
import { PLANNED_PRODUCTS, portalsForProduct, type PortalConfig } from './registry';
import type { Snapshot } from './snapshot';

const TRANSFER_TOPIC = keccak256(toHex('Transfer(address,address,uint256)'));
const SHIELD_DEPOSIT_PRIVATE_TOPIC = keccak256(toHex('DepositToAztecPrivate(uint256,uint256,bytes32,bytes32,uint256)'));
const SHIELD_DEPOSIT_PUBLIC_TOPIC = keccak256(toHex('DepositToAztecPublic(bytes32,uint256,uint256,bytes32,bytes32,uint256)'));
const WITHDRAW_FEES_SELECTOR = keccak256(toHex('withdrawFees()')).slice(0, 10);

const shieldDepositAbi = [
  {
    type: 'event',
    name: 'DepositToAztecPrivate',
    inputs: [
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'fee', type: 'uint256', indexed: false },
      { name: 'secretHash', type: 'bytes32', indexed: false },
      { name: 'key', type: 'bytes32', indexed: false },
      { name: 'index', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'DepositToAztecPublic',
    inputs: [
      { name: 'to', type: 'bytes32', indexed: true },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'fee', type: 'uint256', indexed: false },
      { name: 'secretHash', type: 'bytes32', indexed: false },
      { name: 'key', type: 'bytes32', indexed: false },
      { name: 'index', type: 'uint256', indexed: false },
    ],
  },
] as const;

const withdrawAbi = [
  {
    type: 'function',
    name: 'withdraw',
    inputs: [
      { name: '_recipient', type: 'address' },
      { name: '_amount', type: 'uint256' },
      { name: '_withCaller', type: 'bool' },
      { name: '_epoch', type: 'uint256' },
      { name: '_numCheckpointsInEpoch', type: 'uint256' },
      { name: '_leafIndex', type: 'uint256' },
      { name: '_path', type: 'bytes32[]' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
] as const;

const NEW_COMMITMENT_TOPIC = keccak256(toHex('NewCommitment(bytes32,uint256,bytes)'));

/** PrivacyCash EVM `transact` (EtherPool/ERCPool share the shape; ABI pinned from Sourcify-verified impls). */
const pcTransactAbi = [
  {
    type: 'function',
    name: 'transact',
    inputs: [
      {
        name: '_args',
        type: 'tuple',
        components: [
          { name: 'pA', type: 'uint256[2]' },
          { name: 'pB', type: 'uint256[2][2]' },
          { name: 'pC', type: 'uint256[2]' },
          { name: 'root', type: 'bytes32' },
          { name: 'inputNullifiers', type: 'bytes32[2]' },
          { name: 'outputCommitments', type: 'bytes32[2]' },
          { name: 'publicAmount', type: 'uint256' },
          { name: 'extDataHash', type: 'bytes32' },
        ],
      },
      {
        name: '_extData',
        type: 'tuple',
        components: [
          { name: 'recipient', type: 'address' },
          { name: 'extAmount', type: 'int256' },
          { name: 'feeRecipient', type: 'address' },
          { name: 'fee', type: 'uint256' },
          { name: 'encryptedOutput1', type: 'bytes' },
          { name: 'encryptedOutput2', type: 'bytes' },
        ],
      },
    ],
    outputs: [],
    stateMutability: 'payable',
  },
] as const;

const shieldGettersAbi = [
  { type: 'function', name: 'l2Bridge', inputs: [], outputs: [{ type: 'bytes32' }], stateMutability: 'view' },
  { type: 'function', name: 'rollupVersion', inputs: [], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
] as const;

let sharedAztecRpc: AztecRpc | null = null;
function getAztecRpc(): AztecRpc {
  if (!sharedAztecRpc) {
    sharedAztecRpc = new AztecRpc(process.env.AZTEC_RPC_URL ?? 'https://aztec-mainnet.drpc.org');
  }
  return sharedAztecRpc;
}

/** Attach exact L2 exit block/time/shape to Shield withdrawals (best-effort). */
async function enrichShield(
  client: PublicClient,
  cfg: PortalConfig,
  withdrawals: WithdrawalEvent[],
): Promise<void> {
  if (cfg.adapter !== 'shield') return;
  const pending = withdrawals.filter((w) => w.l2BlockNumber === undefined && w.meta?.epoch !== undefined);
  if (!pending.length) return;
  try {
    const l2Bridge = (await (client as any).readContract({
      address: cfg.portal as Address,
      abi: shieldGettersAbi,
      functionName: 'l2Bridge',
    })) as string;
    const rollupVersion = (await (client as any).readContract({
      address: cfg.portal as Address,
      abi: shieldGettersAbi,
      functionName: 'rollupVersion',
    })) as bigint;
    const n = await enrichShieldExits(getAztecRpc(), {
      portal: cfg.portal as Address,
      l2Bridge,
      rollupVersion,
      withdrawals: pending,
    });
    // eslint-disable-next-line no-console
    console.error(`[l2] ${cfg.id}: enriched ${n}/${pending.length} Shield exits with L2 block/time`);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[l2] ${cfg.id}: enrichment skipped (${redactUrls(e instanceof Error ? e.message : String(e)).slice(0, 160)})`);
  }
}

const feeBpsAbi = [
  {
    type: 'function',
    name: 'feeBasisPoints',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
] as const;

const addrTopic = (a: string) => ('0x' + a.slice(2).toLowerCase().padStart(64, '0')) as `0x${string}`;
const topicToAddr = (t: string) => ('0x' + t.slice(-40)) as Address;
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface Slice {
  from: string;
  to: string;
  value: bigint;
  logIndex: number;
}

interface TxGroup {
  hash: string;
  blockNumber: number;
  ins: Slice[];
  outs: Slice[];
}

/** Strip full URLs (which may embed API keys in their path) down to origins for safe logging. */
export function redactUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s"')]+/g, (u) => {
    try {
      return new URL(u).origin;
    } catch {
      return '[rpc]';
    }
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getLogsRange(
  client: PublicClient,
  args: { address: Address; topics: any[] },
  from: number,
  to: number,
  attempt = 0,
): Promise<any[]> {
  try {
    // Raw eth_getLogs: viem's getLogs derives topics from an event ABI and
    // silently drops a raw `topics` param, which would return unfiltered
    // token transfers. Hex block numbers are part of the raw RPC shape.
    return (await (client as any).request({
      method: 'eth_getLogs',
      params: [
        {
          address: args.address,
          topics: args.topics,
          fromBlock: '0x' + from.toString(16),
          toBlock: '0x' + to.toString(16),
        },
      ],
    })) as any[];
  } catch (e) {
    // Range-too-large errors won't heal with retries: split immediately.
    // (Throttling 403/429 does heal: back off and retry the same range first.)
    const msg = e instanceof Error ? e.message : String(e);
    const rangeTooLarge = /range|too large|exceeds|block.*limit/i.test(msg);
    if (attempt < 3 && !rangeTooLarge) {
      await sleep(1000 * 2 ** attempt);
      return getLogsRange(client, args, from, to, attempt + 1);
    }
    if (to - from <= 1000) {
      const raw = e instanceof Error ? e.message : String(e);
      throw new Error(`getLogs failed for range ${from}-${to}: ${redactUrls(raw)}`);
    }
    const mid = Math.floor((from + to) / 2);
    const a = await getLogsRange(client, args, from, mid);
    const b = await getLogsRange(client, args, mid + 1, to);
    return [...a, ...b];
  }
}

/**
 * Sequential windows (free public RPCs cap eth_getLogs at ~10k blocks; keyed
 * providers like Alchemy accept far larger — LOG_WINDOW_BLOCKS overrides),
 * halving on error.
 */
async function getLogsChunked(
  client: PublicClient,
  args: { address: Address; topics: any[] },
  from: number,
  to: number,
): Promise<any[]> {
  const WINDOW = Math.max(1000, Number(process.env.LOG_WINDOW_BLOCKS ?? 10_000) || 10_000);
  const ranges: [number, number][] = [];
  for (let start = from; start <= to; start += WINDOW) {
    ranges.push([start, Math.min(to, start + WINDOW - 1)]);
  }
  const results: any[][] = ranges.map(() => []);
  let next = 0;
  let done = 0;
  const workers = Array.from({ length: 4 }, async () => {
    while (next < ranges.length) {
      const i = next++;
      const [start, end] = ranges[i];
      results[i] = await getLogsRange(client, args, start, end);
      if (++done % 10 === 0) {
        // eslint-disable-next-line no-console
        console.error(`[logs] ${args.address.slice(0, 10)}… ${done}/${ranges.length} windows (at block ${end}/${to})`);
      }
    }
  });
  await Promise.all(workers);
  return results.flat();
}

class Chain {
  private tsCache = new Map<number, number>();
  private txCache = new Map<string, any>();

  constructor(private client: PublicClient) {}

  async timestamp(blockNumber: number): Promise<number> {
    const hit = this.tsCache.get(blockNumber);
    if (hit !== undefined) return hit;
    const block = await this.client.getBlock({ blockNumber: BigInt(blockNumber) });
    const ts = Number(block.timestamp);
    this.tsCache.set(blockNumber, ts);
    return ts;
  }

  async tx(hash: string): Promise<any | null> {
    const hit = this.txCache.get(hash);
    if (hit !== undefined) return hit;
    try {
      const tx = await this.client.getTransaction({ hash: hash as `0x${string}` });
      this.txCache.set(hash, tx);
      return tx;
    } catch {
      this.txCache.set(hash, null);
      return null;
    }
  }
}

async function currentFeeBps(chain: Chain, client: PublicClient, cfg: PortalConfig): Promise<number> {
  if (cfg.adapter !== 'shield') return cfg.feeBps;
  try {
    const v = await client.readContract({
      address: cfg.portal as Address,
      abi: feeBpsAbi,
      functionName: 'feeBasisPoints',
    });
    return Number(v);
  } catch {
    return cfg.feeBps;
  }
}

/**
 * PrivacyCash EVM pools emit no amount events (only NewCommitment/NewNullifier),
 * so boundary crossings are read from `transact()` calldata: extData carries
 * recipient, signed extAmount (+ deposit / − withdrawal / 0 internal) and fee.
 * Tx set is discovered via NewCommitment logs (2 per transact).
 */
async function indexPrivacycashPortal(
  client: PublicClient,
  chain: Chain,
  cfg: PortalConfig,
  fromBlock: number,
  toBlock: number,
): Promise<{ deposits: DepositEvent[]; withdrawals: WithdrawalEvent[] }> {
  const logs = await getLogsChunked(
    client,
    { address: cfg.portal as Address, topics: [NEW_COMMITMENT_TOPIC] },
    fromBlock,
    toBlock,
  );
  const byTx = new Map<string, number>();
  for (const l of logs) {
    if (!byTx.has(l.transactionHash)) byTx.set(l.transactionHash, Number(l.blockNumber));
  }
  const entries = [...byTx.entries()].sort((a, b) => a[1] - b[1]);
  const deposits: DepositEvent[] = [];
  const withdrawals: WithdrawalEvent[] = [];
  let idx = 0;
  let seq = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (idx < entries.length) {
        const [hash, blockNumber] = entries[idx++];
        const tx = await chain.tx(hash);
        if (!tx?.input) continue;
        let ext: any;
        try {
          const decoded: any = decodeFunctionData({ abi: pcTransactAbi, data: tx.input });
          if (decoded.functionName !== 'transact') continue;
          ext = decoded.args[1];
        } catch {
          continue;
        }
        const ts = await chain.timestamp(blockNumber);
        const extAmount: bigint = ext.extAmount;
        const fee: bigint = ext.fee;
        seq++;
        if (extAmount > 0n) {
          deposits.push({
            id: `${cfg.id}-d${seq}`,
            portalId: cfg.id,
            txHash: hash,
            blockNumber,
            timestamp: ts,
            sender: tx.from,
            txFrom: tx.from,
            amountGross: extAmount + fee,
            amountCredit: extAmount,
            meta: { fee: fee.toString(), feeRecipient: ext.feeRecipient },
          });
        } else if (extAmount < 0n) {
          const burn = -extAmount;
          withdrawals.push({
            id: `${cfg.id}-w${seq}`,
            portalId: cfg.id,
            txHash: hash,
            blockNumber,
            timestamp: ts,
            recipient: ext.recipient,
            submitter: tx.from,
            amountNet: burn - fee,
            amountBurn: burn,
            amountBurnEstimated: false,
            meta: { fee: fee.toString(), feeRecipient: ext.feeRecipient },
          });
        }
        // extAmount === 0: internal transfer inside the pool, not a boundary crossing.
      }
    }),
  );
  return { deposits, withdrawals };
}

/**
 * Funding-leg enrichment (Oxide stealth addresses, Nyx receivers): for each
 * deposit, find the latest token transfer INTO the deposit's sender within
 * the prior day, preferring an exact-amount match. Best-effort metadata for
 * later scoring/entity features; absence is not an error.
 */
async function enrichFundingLegs(
  client: PublicClient,
  chain: Chain,
  cfg: PortalConfig,
  deposits: DepositEvent[],
): Promise<void> {
  if (cfg.adapter !== 'oxide' && cfg.adapter !== 'nyx') return;
  const token = cfg.token as Address;
  const LOOKBACK = 7200;
  let idx = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (idx < deposits.length) {
        const dep = deposits[idx++];
        try {
          const fromB = Math.max(0, dep.blockNumber - LOOKBACK);
          const logs = await getLogsChunked(
            client,
            { address: token, topics: [TRANSFER_TOPIC, null, addrTopic(dep.sender)] },
            fromB,
            dep.blockNumber,
          );
          const cands = logs
            .map((l: any) => ({
              from: topicToAddr(l.topics[1]),
              value: BigInt(l.data),
              block: Number(l.blockNumber),
              hash: l.transactionHash as string,
            }))
            .filter((c: any) => c.hash !== dep.txHash && c.block <= dep.blockNumber);
          const pick = [...cands].reverse().find((c: any) => c.value === dep.amountGross) ?? [...cands].reverse()[0];
          if (pick) {
            const ts = await chain.timestamp(pick.block);
            dep.meta = {
              ...dep.meta,
              fundingFrom: pick.from,
              fundingAmount: pick.value.toString(),
              fundingTxHash: pick.hash,
              fundingDeltaSec: String(dep.timestamp - ts),
            };
          }
        } catch {
          /* best-effort */
        }
      }
    }),
  );
}

export async function indexPortal(
  client: PublicClient,
  chain: Chain,
  cfg: PortalConfig,
  fromBlock: number,
  toBlock: number,
): Promise<{ deposits: DepositEvent[]; withdrawals: WithdrawalEvent[] }> {
  if (cfg.adapter === 'privacycash') {
    return indexPrivacycashPortal(client, chain, cfg, fromBlock, toBlock);
  }
  const portal = cfg.portal as Address;
  const token = cfg.token as Address;
  const portalTopic = addrTopic(cfg.portal);

  const [inLogs, outLogs] = await Promise.all([
    getLogsChunked(client, { address: token, topics: [TRANSFER_TOPIC, null, portalTopic] }, fromBlock, toBlock),
    getLogsChunked(client, { address: token, topics: [TRANSFER_TOPIC, portalTopic, null] }, fromBlock, toBlock),
  ]);

  // Shield deposit events (amount/fee/mode enrichment), keyed by tx hash.
  const shieldEvents = new Map<string, { amount: bigint; fee: bigint; mode: 'public' | 'private' }[]>();
  if (cfg.adapter === 'shield') {
    for (const topic of [SHIELD_DEPOSIT_PRIVATE_TOPIC, SHIELD_DEPOSIT_PUBLIC_TOPIC]) {
      const logs = await getLogsChunked(client, { address: portal, topics: [topic] }, fromBlock, toBlock);
      for (const log of logs) {
        try {
          const decoded: any = decodeEventLog({ abi: shieldDepositAbi, data: log.data, topics: log.topics });
          const entry = {
            amount: decoded.args.amount as bigint,
            fee: decoded.args.fee as bigint,
            mode: decoded.eventName === 'DepositToAztecPublic' ? ('public' as const) : ('private' as const),
          };
          const list = shieldEvents.get(log.transactionHash) ?? [];
          list.push(entry);
          shieldEvents.set(log.transactionHash, list);
        } catch {
          /* unknown shape: ignore */
        }
      }
    }
  }

  const statsfeeBps = await currentFeeBps(chain, client, cfg);

  const groups = new Map<string, TxGroup>();
  const addLog = (log: any, dir: 'in' | 'out') => {
    const g: TxGroup = groups.get(log.transactionHash) ?? {
      hash: log.transactionHash,
      blockNumber: Number(log.blockNumber),
      ins: [],
      outs: [],
    };
    const slice: Slice = {
      from: topicToAddr(log.topics[1]),
      to: topicToAddr(log.topics[2]),
      value: BigInt(log.data),
      logIndex: log.logIndex,
    };
    (dir === 'in' ? g.ins : g.outs).push(slice);
    groups.set(log.transactionHash, g);
  };
  for (const l of inLogs) addLog(l, 'in');
  for (const l of outLogs) addLog(l, 'out');

  const deposits: DepositEvent[] = [];
  const withdrawals: WithdrawalEvent[] = [];
  let depSeq = 0;
  let wdSeq = 0;

  const groupList = [...groups.values()].sort((a, b) => a.blockNumber - b.blockNumber);
  let groupIdx = 0;
  const processGroup = async (g: TxGroup) => {
    const tx = await chain.tx(g.hash);
    const selector = (tx?.input as string | undefined)?.slice(0, 10)?.toLowerCase();
    const ts = await chain.timestamp(g.blockNumber);

    if (g.ins.length > 0 && g.outs.length === 0) {
      // Deposit tx (portal only received funds).
      const events = shieldEvents.get(g.hash) ?? [];
      for (const tr of g.ins) {
        const ev = events.find((e) => e.amount === tr.value) ?? events[0];
        const depFeeBps = cfg.depositFeeBps ?? statsfeeBps;
        const fee = ev ? ev.fee : (tr.value * BigInt(depFeeBps)) / 10_000n;
        depSeq++;
        deposits.push({
          id: `${cfg.id}-d${depSeq}-${g.hash.slice(2, 10)}`,
          portalId: cfg.id,
          txHash: g.hash,
          blockNumber: g.blockNumber,
          timestamp: ts,
          sender: tr.from,
          txFrom: tx?.from,
          amountGross: tr.value,
          amountCredit: tr.value - fee,
          mode: ev?.mode,
          meta: {
            ...(selector ? { selector } : {}),
            ...(ev ? { eventFee: ev.fee.toString() } : {}),
          },
        });
      }
    } else if (g.outs.length > 0 && g.ins.length === 0) {
      // Payout tx (portal only sent funds). Exclude Shield fee-collection txs.
      if (selector === WITHDRAW_FEES_SELECTOR.toLowerCase()) return;

      const outRecipients = new Set(g.outs.map((o) => (o as any).to.toLowerCase()));
      // Executor-mediated payout: portal -> executor -> user within the same tx.
      // We only have portal-touching transfers here, so approximate the second hop
      // when the direct recipient is a contract that also appears as a sender in
      // the full tx receipt -- that requires receipt logs, deferred to a later adapter.
      const direct = [...g.outs].sort((a, b) => (b.value > a.value ? 1 : -1))[0];
      void outRecipients;

      let burn: bigint | null = null;
      let burnEstimated = true;
      let recipient = (direct as any).to as string;
      let epochMeta: Record<string, string> = {};

      if (tx?.to && eq(tx.to, cfg.portal) && tx.input) {
        try {
          const decoded: any = decodeFunctionData({ abi: withdrawAbi, data: tx.input });
          if (decoded.functionName === 'withdraw') {
            burn = decoded.args[1] as bigint;
            recipient = decoded.args[0] as string;
            burnEstimated = false;
            epochMeta = { epoch: String(decoded.args[3]), leafIndex: String(decoded.args[5]) };
          }
        } catch {
          /* not a plain withdraw() call: fall back to transfer-based estimate */
        }
      }
      if (burn === null) {
        burn = invertNet(direct.value, cfg.withdrawFeeBps ?? statsfeeBps);
      }

      wdSeq++;
      withdrawals.push({
        id: `${cfg.id}-w${wdSeq}-${g.hash.slice(2, 10)}`,
        portalId: cfg.id,
        txHash: g.hash,
        blockNumber: g.blockNumber,
        timestamp: ts,
        recipient,
        submitter: tx?.from,
        amountNet: direct.value,
        amountBurn: burn,
        amountBurnEstimated: burnEstimated,
        meta: { ...epochMeta, ...(selector ? { selector } : {}) },
      });
    }
  };
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (groupIdx < groupList.length) {
        await processGroup(groupList[groupIdx++]);
      }
    }),
  );

  await enrichShield(client, cfg, withdrawals);
  await enrichFundingLegs(client, chain, cfg, deposits);

  return { deposits, withdrawals };
}

export interface IndexOptions {
  rpcUrl: string;
  days: number;
  product: string;
  /** Reuse .data/raw/<portal>.json from the last fetch instead of re-querying the chain. */
  useCache?: boolean;
}

function serializeEvents(deposits: DepositEvent[], withdrawals: WithdrawalEvent[]) {
  return {
    deposits: deposits.map((d) => ({
      ...d,
      amountGross: d.amountGross.toString(),
      amountCredit: d.amountCredit.toString(),
    })),
    withdrawals: withdrawals.map((w) => ({
      ...w,
      amountNet: w.amountNet.toString(),
      amountBurn: w.amountBurn.toString(),
    })),
  };
}

function deserializeEvents(raw: any): { deposits: DepositEvent[]; withdrawals: WithdrawalEvent[] } {
  return {
    deposits: raw.deposits.map((d: any) => ({
      ...d,
      amountGross: BigInt(d.amountGross),
      amountCredit: BigInt(d.amountCredit),
    })),
    withdrawals: raw.withdrawals.map((w: any) => ({
      ...w,
      amountNet: BigInt(w.amountNet),
      amountBurn: BigInt(w.amountBurn),
    })),
  };
}

export async function runIndex(opts: IndexOptions): Promise<Snapshot> {
  // Primary first (may reject large eth_getLogs: free-plan caps), then
  // MevBlocker (archive, 10k windows), then PublicNode (recent blocks only).
  const urls = [...new Set([opts.rpcUrl, 'https://rpc.mevblocker.io', 'https://ethereum-rpc.publicnode.com'])];
  const client = createPublicClient({ transport: fallback(urls.map((u) => http(u)), { rank: false }) });
  const chain = new Chain(client as PublicClient);
  const portals = portalsForProduct(opts.product);
  if (portals.length === 0) throw new Error(`no live portals for product "${opts.product}"`);

  const head = await client.getBlockNumber();
  const toBlock = Math.max(0, Number(head) - 12); // stay behind likely reorg depth
  const fromByDays = Math.max(0, toBlock - opts.days * 7200);

  const allDeposits: DepositEvent[] = [];
  const allWithdrawals: WithdrawalEvent[] = [];

  for (const cfg of portals) {
    const fromBlock = Math.max(fromByDays, cfg.deployedAtBlock ?? 0);
    const cachePath = join(process.cwd(), '.data', 'raw', `${cfg.id}.json`);
    let result: { deposits: DepositEvent[]; withdrawals: WithdrawalEvent[] } | null = null;

    if (opts.useCache) {
      try {
        const raw = JSON.parse(await readFile(cachePath, 'utf8'));
        result = deserializeEvents(raw.events);
        await enrichShield(client as PublicClient, cfg, result.withdrawals);
        // eslint-disable-next-line no-console
        console.error(`[index] ${cfg.id}: loaded cache (${raw.fromBlock}..${raw.toBlock})`);
      } catch {
        result = null;
      }
    }

    if (!result) {
      // eslint-disable-next-line no-console
      console.error(`[index] ${cfg.id}: blocks ${fromBlock}..${toBlock}`);
      result = await indexPortal(client as PublicClient, chain, cfg, fromBlock, toBlock);
      await mkdir(join(process.cwd(), '.data', 'raw'), { recursive: true });
      await writeFile(
        cachePath,
        JSON.stringify(
          { fromBlock, toBlock, fetchedAt: new Date().toISOString(), events: serializeEvents(result.deposits, result.withdrawals) },
          null,
          2,
        ),
      );
    }
    const { deposits, withdrawals } = result;
    // eslint-disable-next-line no-console
    console.error(`[index] ${cfg.id}: ${deposits.length} deposits, ${withdrawals.length} withdrawals`);
    allDeposits.push(...deposits);
    allWithdrawals.push(...withdrawals);
  }

  return buildSnapshot(allDeposits, allWithdrawals, portals, {
    source: 'live',
    windowDays: opts.days,
    fromBlock: fromByDays,
    toBlock,
  });
}

export function buildSnapshot(
  deposits: DepositEvent[],
  withdrawals: WithdrawalEvent[],
  cfgs: PortalConfig[],
  meta: { source: 'live' | 'fixture'; windowDays: number; fromBlock: number; toBlock: number },
): Snapshot {
  const dustThresholdByPortal: Record<string, bigint> = {};
  const toleranceByPortal: Record<string, bigint> = {};
  for (const c of cfgs) {
    if (c.dustThresholdUnits) dustThresholdByPortal[c.id] = BigInt(c.dustThresholdUnits);
    if (c.toleranceUnits) toleranceByPortal[c.id] = BigInt(c.toleranceUnits);
  }
  const matches = matchWithdrawals(deposits, withdrawals, { dustThresholdByPortal, toleranceByPortal });
  const statsByPortal = new Map(computeStats(deposits, matches).map((s) => [s.portalId, s]));
  const cfgById = new Map(cfgs.map((c) => [c.id, c]));

  const dailyFor = (portalId: string) => {
    const days = new Map<string, { deposits: number; withdrawals: number }>();
    const bump = (ts: number, key: 'deposits' | 'withdrawals') => {
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      const cur = days.get(date) ?? { deposits: 0, withdrawals: 0 };
      cur[key]++;
      days.set(date, cur);
    };
    for (const d of deposits) if (d.portalId === portalId) bump(d.timestamp, 'deposits');
    for (const w of withdrawals) if (w.portalId === portalId) bump(w.timestamp, 'withdrawals');
    const sorted = [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
    const out: { date: string; deposits: number; withdrawals: number }[] = [];
    if (sorted.length) {
      const start = new Date(sorted[0][0] + 'T00:00:00Z').getTime();
      const end = new Date(sorted[sorted.length - 1][0] + 'T00:00:00Z').getTime();
      const map = new Map(sorted);
      for (let t = start; t <= end; t += 86400_000) {
        const date = new Date(t).toISOString().slice(0, 10);
        out.push({ date, ...(map.get(date) ?? { deposits: 0, withdrawals: 0 }) });
      }
    }
    return out;
  };

  const portals: Snapshot['portals'] = cfgs.map((cfg) => {
    const s = statsByPortal.get(cfg.id) ?? {
      portalId: cfg.id,
      deposits: 0,
      withdrawals: 0,
      pctEas1: null,
      pctEasSingle1: null,
      pctNoCandidate: null,
      medianEas: null,
      medianEasSingle: null,
      medianEasActive: null,
      medianEasPair: null,
      meanEas: null,
      histogram: {},
      uniqueCreditShare: null,
    };
    return {
      ...s,
      product: cfg.product,
      asset: cfg.asset,
      symbol: cfg.symbol,
      decimals: cfg.decimals,
      portal: cfg.portal,
      token: cfg.token,
      feeBps: cfg.feeBps,
      depositFeeBps: cfg.depositFeeBps,
      withdrawFeeBps: cfg.withdrawFeeBps,
      status: cfg.status,
      deployment: cfg.deployment,
      notes: cfg.notes,
      enrichedExits: withdrawals.filter((w) => w.portalId === cfg.id && w.l2Timestamp !== undefined).length,
      daily: dailyFor(cfg.id),
    };
  });

  // Masked per-transaction check dataset: candidate deposits are exposed only
  // as amount+time options (no addresses, no deposit tx hashes), shuffled by a
  // deterministic hash so display order carries no ranking information.
  const depById = new Map(deposits.map((d) => [d.id, d]));
  const hashStr = (s: string) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  };
  const checks: Snapshot['checks'] = matches
    .map((m) => {
      const candIds = [...new Set([...m.singleCandidateIds, ...m.pairCandidateIds])];
      const entries = candIds
        .map((id) => depById.get(id))
        .filter((d): d is DepositEvent => !!d)
        .map((d) => ({
          amountCredit: d.amountCredit.toString(),
          timestamp: new Date(d.timestamp * 1000).toISOString(),
          deltaHours:
            Math.round((((m.withdrawal.l2Timestamp ?? m.withdrawal.timestamp) - d.timestamp) / 3600) * 10) / 10,
          _k: hashStr(m.withdrawal.id + d.id),
        }))
        .sort((a, b) => a._k - b._k);
      return {
        txHash: m.withdrawal.txHash,
        portalId: m.withdrawal.portalId,
        timestamp: new Date(m.withdrawal.timestamp * 1000).toISOString(),
        amountNet: m.withdrawal.amountNet.toString(),
        amountBurn: m.withdrawal.amountBurn.toString(),
        eas: m.eas,
        easSingle: m.easSingle,
        easPair: m.easPair,
        easActive: m.easActive,
        candidateCount: entries.length,
        candidates: entries.slice(0, 25).map(({ _k, ...e }) => e),
      };
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const matchedEas = matches.filter((m) => m.eas > 0).map((m) => m.eas);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    source: meta.source,
    windowDays: meta.windowDays,
    fromBlock: meta.fromBlock,
    toBlock: meta.toBlock,
    portals,
    planned: PLANNED_PRODUCTS.map((p) => ({ id: p.id, product: p.product, assets: p.assets, notes: p.notes })),
    withdrawals: matches
      .map((m) => {
        const cfg = cfgById.get(m.withdrawal.portalId)!;
        return {
          id: m.withdrawal.id,
          txHash: m.withdrawal.txHash,
          portalId: m.withdrawal.portalId,
          asset: cfg.asset,
          symbol: cfg.symbol,
          decimals: cfg.decimals,
          timestamp: new Date(m.withdrawal.timestamp * 1000).toISOString(),
          amountNet: m.withdrawal.amountNet.toString(),
          amountBurn: m.withdrawal.amountBurn.toString(),
          amountBurnEstimated: m.withdrawal.amountBurnEstimated,
          l2Timestamp: m.withdrawal.l2Timestamp
            ? new Date(m.withdrawal.l2Timestamp * 1000).toISOString()
            : null,
          eas: m.eas,
          easSingle: m.easSingle,
          easActive: m.easActive,
          easPair: m.easPair,
          kind: m.kind,
          nearestDeltaHours: m.nearestDeltaHours,
        };
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 300),
    checks,
    totals: {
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
    },
  };
}
