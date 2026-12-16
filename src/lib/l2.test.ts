import { describe, expect, it } from 'vitest';
import { l2ToL1MessageHash, withdrawContentHash } from './l2';

// Regression vector from a real Shield USDC withdrawal (L1 block 26631208):
// burn 10009700, payout recipient below, caller = address(0) (withCaller=false),
// found on-chain in L2 block 91461. Portal/bridge/rollup values are public.
describe('l2 message hash', () => {
  it('matches the on-chain L2->L1 message hash for a known Shield withdrawal', () => {
    const content = withdrawContentHash(
      '0xa76147B3e2593951742813bcC7AAEb3E95ceB127',
      10009700n,
      '0x0000000000000000000000000000000000000000',
    );
    const hash = l2ToL1MessageHash({
      contractAddress: '0x023aafff7595c5698625486a010e385144a4a960d268df8ccb205f9134afd775',
      recipient: '0x6c34d66633ffc36be2dfddc7b0c652fbb305e74c',
      content,
      rollupVersion: 2070860440n,
    });
    expect(hash.toLowerCase()).toBe('0x0052e09853ee445d808fa03357b7e1a9ed5f5ee0a294a2ac839f111436409c49');
  });
});
