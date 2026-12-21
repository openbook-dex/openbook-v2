import { strict as assert } from 'assert';
import { AnchorProvider, BN, Wallet } from '@coral-xyz/anchor';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
import { OpenBookV2Client, getAssociatedTokenAddress } from '../ts/client/src';
import { deriveProgramAddress } from '../ts/client/src/utils/pda';

describe('Kit program addresses', () => {
  const provider = new AnchorProvider(
    new Connection('http://127.0.0.1:8899'),
    new Wallet(Keypair.generate()),
    {},
  );
  const client = new OpenBookV2Client(provider);
  const owner = new PublicKey(new Uint8Array(32).fill(7));
  const mint = new PublicKey(new Uint8Array(32).fill(11));

  it('uses the wallet by default for the indexer', async () => {
    const [expected] = PublicKey.findProgramAddressSync(
      [Buffer.from('OpenOrdersIndexer'), provider.wallet.publicKey.toBytes()],
      client.programId,
    );
    assert.ok((await client.findOpenOrdersIndexer()).equals(expected));
  });

  it('encodes an explicit owner and four little-endian index bytes', async () => {
    const [expected] = PublicKey.findProgramAddressSync(
      [Buffer.from('OpenOrders'), owner.toBytes(), Uint8Array.of(4, 3, 2, 1)],
      client.programId,
    );
    assert.ok(
      (await client.findOpenOrderAtIndex(owner, new BN(0x01020304))).equals(
        expected,
      ),
    );
  });

  it('matches web3.js for both market authority seeds', async () => {
    for (const seeds of [['__event_authority'], ['Market', mint.toBytes()]]) {
      const [expected] = PublicKey.findProgramAddressSync(
        seeds.map((seed) =>
          typeof seed === 'string' ? Buffer.from(seed) : seed,
        ),
        client.programId,
      );
      assert.ok(
        (await deriveProgramAddress(client.programId, seeds)).equals(expected),
      );
    }
  });

  it('keeps off-curve rejection and the selected token program', async () => {
    const authority = await client.findOpenOrdersIndexer(owner);
    await assert.rejects(
      getAssociatedTokenAddress(mint, authority, false),
      /TokenOwnerOffCurve/,
    );
    const token = await getAssociatedTokenAddress(
      mint,
      authority,
      true,
      TOKEN_2022_PROGRAM_ID,
    );
    assert.ok(
      token.equals(
        getAssociatedTokenAddressSync(
          mint,
          authority,
          true,
          TOKEN_2022_PROGRAM_ID,
        ),
      ),
    );
  });
});
