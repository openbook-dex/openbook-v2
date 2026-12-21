import assert from 'node:assert/strict';
import { utils } from '@coral-xyz/anchor';
import {
  PublicKey,
  type Connection,
  type LoadedAddresses,
} from '@solana/web3.js';
import { OPENBOOK_PROGRAM_ID as programId } from '../ts/client/src/client';
import { findAllMarkets } from '../ts/client/src/market';

const [authority] = PublicKey.findProgramAddressSync(
  [Buffer.from('__event_authority')],
  programId,
);
const market = new PublicKey(Buffer.alloc(32, 1));
const baseMint = new PublicKey(Buffer.alloc(32, 2));
const quoteMint = new PublicKey(Buffer.alloc(32, 3));

// An eight-byte CPI prefix followed by an Anchor MarketMetaDataLog event.
const data = utils.bytes.bs58.encode(
  Buffer.concat([
    Buffer.alloc(8),
    Buffer.from('0VfU7KQ6PHU=', 'base64'), // event discriminator
    market.toBuffer(),
    Buffer.from([3, 0, 0, 0]), // Borsh string length
    Buffer.from('A/B'),
    baseMint.toBuffer(),
    quoteMint.toBuffer(),
    Buffer.alloc(18), // two decimals and two i64 lot sizes
  ]),
);

function marketTx(
  staticAccountKeys: PublicKey[],
  loadedAddresses?: LoadedAddresses,
) {
  const instructions = Array.from({ length: 12 }, (_, i) => ({
    programIdIndex: 0,
    accounts: i === 11 ? [2] : [],
    data: i === 11 ? data : '',
  }));
  return {
    transaction: { message: { staticAccountKeys } },
    meta: { loadedAddresses, innerInstructions: [{ index: 0, instructions }] },
    blockTime: 123,
  };
}

async function discover(
  signatures: string[],
  tx?: ReturnType<typeof marketTx>,
) {
  const batches: string[][] = [];
  const connection = {
    getSignaturesForAddress: async () =>
      signatures.map((signature) => ({ signature })),
    getTransactions: async (batch: string[]) => {
      batches.push(batch);
      return batch.map(() => tx ?? null);
    },
  } as unknown as Connection;
  const markets = await findAllMarkets(connection, programId, { connection });
  return { batches, markets };
}

describe('findAllMarkets', () => {
  it('skips the transaction RPC when there are no signatures', async () => {
    assert.deepEqual((await discover([])).batches, []);
  });

  it('fetches each signature once, including the final partial batch', async () => {
    const signatures = Array.from({ length: 101 }, (_, i) => String(i));
    const { batches } = await discover(signatures);
    assert.deepEqual(
      batches.map((batch) => batch.length),
      [50, 50, 1],
    );
    assert.deepEqual(batches.flat(), signatures);
  });

  const expected = {
    market: market.toBase58(),
    name: 'A/B',
    baseMint: baseMint.toBase58(),
    quoteMint: quoteMint.toBase58(),
    timestamp: 123,
  };

  it('reads the event authority from legacy static keys', async () => {
    const tx = marketTx([programId, market, authority]);
    assert.deepEqual((await discover(['legacy'], tx)).markets, [expected]);
  });

  it('resolves readonly V0 keys after static and writable keys', async () => {
    const tx = marketTx([programId], {
      writable: [market],
      readonly: [authority],
    });
    assert.deepEqual((await discover(['v0'], tx)).markets, [expected]);
  });

  it('skips an instruction with an unresolved account index', async () => {
    const tx = marketTx([programId]);
    assert.deepEqual((await discover(['missing'], tx)).markets, []);
  });
});
