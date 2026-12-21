import assert from 'node:assert/strict';
import { AnchorProvider, Wallet } from '@coral-xyz/anchor';
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  VersionedTransaction,
} from '@solana/web3.js';
import { OpenBookV2Client } from '../ts/client/src/client';

const payer = Keypair.fromSeed(Buffer.alloc(32, 41));
const recipient = Keypair.fromSeed(Buffer.alloc(32, 42)).publicKey;
const blockhash = payer.publicKey.toBase58();
const computeBudgetProgram = ComputeBudgetProgram.programId.toBase58();

type Simulation = { err: unknown; unitsConsumed?: number };

function computeUnitLimit(transaction: VersionedTransaction): number[] {
  return transaction.message.compiledInstructions
    .filter(
      (ix) =>
        transaction.message.staticAccountKeys[ix.programIdIndex].toBase58() ===
        computeBudgetProgram,
    )
    .filter((ix) => ix.data[0] === 2)
    .map(
      (ix) =>
        ix.data[1] |
        (ix.data[2] << 8) |
        (ix.data[3] << 16) |
        (ix.data[4] << 24),
    );
}

function fixture(
  simulation?: Simulation,
  expectedSent: number[] = [353_102],
  expectedPrice?: number,
) {
  let simulated = 0;
  let sent = 0;
  const connection = {
    commitment: 'processed',
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 900 }),
    simulateTransaction: async (transaction: VersionedTransaction) => {
      simulated += 1;
      assert.ok(
        transaction.signatures.every((sig) => sig.every((byte) => byte === 0)),
      );
      assert.deepEqual(computeUnitLimit(transaction), [1_400_000]);
      return { value: simulation ?? { err: null, unitsConsumed: 321_001 } };
    },
    sendRawTransaction: async (raw: Buffer) => {
      sent += 1;
      const tx = VersionedTransaction.deserialize(raw);
      assert.deepEqual(computeUnitLimit(tx), expectedSent);
      if (expectedPrice !== undefined) {
        const price = ComputeBudgetProgram.setComputeUnitPrice({
          microLamports: expectedPrice,
        });
        assert.deepEqual(
          Buffer.from(tx.message.compiledInstructions[1].data),
          price.data,
        );
      }
      return 'signature';
    },
    confirmTransaction: async () => ({ value: { err: null } }),
  };
  const wallet = new Wallet(payer);
  const provider = new AnchorProvider(connection as never, wallet, {
    commitment: 'processed',
  });
  return { provider, counts: () => ({ simulated, sent }) };
}

function transfer() {
  return SystemProgram.transfer({
    fromPubkey: payer.publicKey,
    toPubkey: recipient,
    lamports: 1,
  });
}

describe('OpenBook compute-budget estimation', () => {
  it('simulates with the provisional limit and applies a rounded safety margin', async () => {
    const { provider, counts } = fixture();
    const client = new OpenBookV2Client(provider, PublicKey.default, {
      estimateComputeUnitLimit: true,
    });

    await client.sendAndConfirmTransaction([transfer()]);

    assert.deepEqual(counts(), { simulated: 1, sent: 1 });
  });

  it('caps the margin and preserves the price instruction', async () => {
    const { provider, counts } = fixture(
      { err: null, unitsConsumed: 1_300_000 },
      [1_400_000],
      50_000,
    );
    const client = new OpenBookV2Client(provider, PublicKey.default, {
      estimateComputeUnitLimit: true,
      prioritizationFee: 50_000,
    });
    const input = [transfer()];
    await client.sendAndConfirmTransaction(input);
    assert.equal(input.length, 1);
    assert.deepEqual(counts(), { simulated: 1, sent: 1 });
  });

  it('does not simulate or duplicate an explicit compute-unit instruction', async () => {
    const { provider, counts } = fixture(undefined, [500_000]);
    const client = new OpenBookV2Client(provider, PublicKey.default, {
      estimateComputeUnitLimit: true,
    });

    await client.sendAndConfirmTransaction([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 }),
      transfer(),
    ]);

    assert.deepEqual(counts(), { simulated: 0, sent: 1 });
  });

  it('keeps the existing behavior when estimation is disabled', async () => {
    const { provider, counts } = fixture(undefined, []);
    const client = new OpenBookV2Client(provider, PublicKey.default);

    await client.sendAndConfirmTransaction([transfer()]);

    assert.deepEqual(counts(), { simulated: 0, sent: 1 });
  });

  it('lets a transaction disable the client default', async () => {
    const { provider, counts } = fixture(undefined, []);
    const client = new OpenBookV2Client(provider, PublicKey.default, {
      estimateComputeUnitLimit: true,
    });

    await client.sendAndConfirmTransaction([transfer()], {
      estimateComputeUnitLimit: false,
    });

    assert.deepEqual(counts(), { simulated: 0, sent: 1 });
  });

  it('rejects failed and unusable simulations before sending', async () => {
    for (const simulation of [
      { err: { InstructionError: [0, 'Custom'] } },
      { err: null },
      { err: null, unitsConsumed: 0 },
      { err: null, unitsConsumed: 1_400_001 },
    ]) {
      const { provider, counts } = fixture(simulation);
      const client = new OpenBookV2Client(provider, PublicKey.default, {
        estimateComputeUnitLimit: true,
      });

      await assert.rejects(client.sendAndConfirmTransaction([transfer()]));
      assert.deepEqual(counts(), { simulated: 1, sent: 0 });
    }
  });
});
