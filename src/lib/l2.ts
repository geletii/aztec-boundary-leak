/**
 * Aztec L2 enrichment: locate the exact L2 transaction that emitted a
 * withdrawal's L2->L1 message, using the epoch + message hash recomputed
 * from public L1 calldata.
 *
 * Message hash (Aztec v6, types/hash.nr `compute_l2_to_l1_message_hash`):
 *   sha256_to_field(148 bytes =
 *     contract_address(32B BE) || rollup_version(32B BE) ||
 *     recipient_eth_address(20B) || chain_id(32B BE) || content(32B BE))
 * where content for token portals is
 *   sha256_to_field(abi.encodeWithSignature(
 *     "withdraw(address,uint256,address)", payoutRecipient, burnAmount, caller))
 * and sha256_to_field(x) = 0x00 || sha256(x)[0..31].
 *
 * Epochs: L2 header `slotNumber` advances one per checkpoint slot and an
 * epoch covers 32 slots, so epoch E spans slots [32E, 32E+31]. Blocks are
 * located by binary search on slotNumber (cached headers), then scanned for
 * a TxEffect whose l2ToL1Msgs contains the target hash.
 */
import { createHash } from 'node:crypto';
import { encodeAbiParameters, keccak256, toHex, type Address } from 'viem';
import type { WithdrawalEvent } from './core';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest();
export const sha256ToFieldHex = (b: Buffer): string => '0x00' + sha256(b).toString('hex').slice(0, 62);

export function withdrawContentHash(recipient: Address, amount: bigint, caller: Address): string {
  const selector = keccak256(toHex('withdraw(address,uint256,address)')).slice(0, 10);
  const enc = encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'address' }],
    [recipient, amount, caller],
  );
  return sha256ToFieldHex(
    Buffer.concat([Buffer.from(selector.slice(2), 'hex'), Buffer.from(enc.slice(2), 'hex')]),
  );
}

export function l2ToL1MessageHash(opts: {
  contractAddress: string; // L2 bridge AztecAddress, 0x-prefixed 32 bytes
  recipient: Address; // L1 portal contract
  content: string; // 0x-prefixed 32 bytes
  rollupVersion: bigint;
  chainId?: bigint;
}): string {
  const buf = Buffer.alloc(148);
  Buffer.from(opts.contractAddress.slice(2), 'hex').copy(buf, 0);
  Buffer.from(opts.rollupVersion.toString(16).padStart(64, '0'), 'hex').copy(buf, 32);
  Buffer.from(opts.recipient.slice(2), 'hex').copy(buf, 64);
  Buffer.from((opts.chainId ?? 1n).toString(16).padStart(64, '0'), 'hex').copy(buf, 84);
  Buffer.from(opts.content.slice(2), 'hex').copy(buf, 116);
  return sha256ToFieldHex(buf);
}

interface L2BlockHeader {
  slot: number;
  timestamp: number;
}

export interface L2TxEffectShape {
  txIndex: number;
  noteHashes: number;
  nullifiers: number;
  publicWrites: number;
  l2ToL1Msgs: number;
  privateLogs?: number;
  publicLogs?: number;
}

export class AztecRpc {
  private headerCache = new Map<number, L2BlockHeader>();
  private blockCache = new Map<number, any>();
  private headCache: number | null = null;

  constructor(private url: string) {}

  private async rpc(method: string, params: any[]): Promise<any> {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await fetch(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        const j: any = await r.json();
        if (j.error) throw new Error(JSON.stringify(j.error).slice(0, 300));
        return j.result;
      } catch (e) {
        lastErr = e;
        await new Promise((res) => setTimeout(res, 500 * 2 ** attempt));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  async head(): Promise<number> {
    if (this.headCache === null) this.headCache = Number(await this.rpc('aztec_getBlockNumber', []));
    return this.headCache;
  }

  async header(n: number): Promise<L2BlockHeader> {
    const hit = this.headerCache.get(n);
    if (hit) return hit;
    const b = await this.rpc('aztec_getBlockData', [n]);
    const gv = (b.header ?? b).globalVariables;
    const h = { slot: Number(BigInt(gv.slotNumber)), timestamp: Number(BigInt(gv.timestamp)) };
    this.headerCache.set(n, h);
    return h;
  }

  async blockWithTxs(n: number): Promise<any> {
    const hit = this.blockCache.get(n);
    if (hit) return hit;
    const b = await this.rpc('aztec_getBlock', [n, { includeTransactions: true }]);
    this.blockCache.set(n, b);
    return b;
  }

  /** First block whose slotNumber >= slotLo (slot is monotone in block number). */
  async firstBlockOfSlot(slotLo: number): Promise<number> {
    let lo = 1;
    let hi = await this.head();
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await this.header(mid)).slot >= slotLo) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /**
   * Find the TxEffect in `epoch` containing one of `targetHashes`.
   * Returns block number + shape, or null. Cached blocks make repeated
   * lookups in the same epoch nearly free.
   */
  async findExitInEpoch(
    epoch: number,
    targetHashes: Set<string>,
  ): Promise<{ blockNumber: number; timestamp: number; shape: L2TxEffectShape } | null> {
    const slotLo = epoch * 32;
    const slotHi = slotLo + 31;
    let n = await this.firstBlockOfSlot(slotLo);
    const headN = await this.head();
    while (n <= headN) {
      const h = await this.header(n);
      if (h.slot > slotHi) break;
      const b = await this.blockWithTxs(n);
      const txs: any[] = b?.body?.txEffects ?? [];
      for (let ti = 0; ti < txs.length; ti++) {
        const msgs: string[] = (txs[ti].l2ToL1Msgs ?? []).map((x: string) => String(x).toLowerCase());
        if (msgs.some((mh: string) => targetHashes.has(mh))) {
          const tx = txs[ti];
          return {
            blockNumber: n,
            timestamp: h.timestamp,
            shape: {
              txIndex: ti,
              noteHashes: tx.noteHashes?.length ?? 0,
              nullifiers: tx.nullifiers?.length ?? 0,
              publicWrites: tx.publicDataWrites?.length ?? 0,
              l2ToL1Msgs: tx.l2ToL1Msgs?.length ?? 0,
              privateLogs: Array.isArray(tx.privateLogs) ? tx.privateLogs.length : undefined,
              publicLogs: Array.isArray(tx.publicLogs) ? tx.publicLogs.length : undefined,
            },
          };
        }
      }
      n++;
    }
    return null;
  }
}

const ZERO_ADDR = '0x0000000000000000000000000000000000000000' as Address;

/**
 * Enrich Shield withdrawals with their exact L2 exit block/timestamp/shape.
 * Requires portal getters (l2Bridge, rollupVersion) and the epoch recorded
 * from withdraw() calldata during indexing. Mutates withdrawal objects.
 */
export async function enrichShieldExits(
  rpc: AztecRpc,
  opts: {
    portal: Address;
    l2Bridge: string;
    rollupVersion: bigint;
    withdrawals: WithdrawalEvent[];
  },
): Promise<number> {
  let enriched = 0;
  for (const w of opts.withdrawals) {
    const epochRaw = w.meta?.epoch;
    if (epochRaw === undefined) continue;
    const epoch = Number(epochRaw);
    if (!Number.isFinite(epoch)) continue;
    const recipient = w.recipient as Address;
    const callers = [ZERO_ADDR, ...(w.submitter ? [w.submitter as Address] : [])];
    const targets = new Set(
      callers.map((caller) =>
        l2ToL1MessageHash({
          contractAddress: opts.l2Bridge,
          recipient: opts.portal,
          content: withdrawContentHash(recipient, w.amountBurn, caller),
          rollupVersion: opts.rollupVersion,
        }).toLowerCase(),
      ),
    );
    try {
      const hit = await rpc.findExitInEpoch(epoch, targets);
      if (hit) {
        w.l2BlockNumber = hit.blockNumber;
        w.l2Timestamp = hit.timestamp;
        w.meta = {
          ...w.meta,
          exitBlock: String(hit.blockNumber),
          exitNotes: String(hit.shape.noteHashes),
          exitNullifiers: String(hit.shape.nullifiers),
          exitPublicWrites: String(hit.shape.publicWrites),
        };
        enriched++;
      }
    } catch {
      /* enrichment is best-effort */
    }
  }
  return enriched;
}
