import { type AnchorProvider } from '@coral-xyz/anchor';
import NodeWallet from '@coral-xyz/anchor/dist/cjs/nodewallet';
import {
  type AddressLookupTableAccount,
  ComputeBudgetProgram,
  MessageV0,
  type Signer,
  type SimulatedTransactionResponse,
  TransactionInstruction,
  VersionedTransaction,
  Transaction,
} from '@solana/web3.js';
import {
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
  MAX_COMPUTE_UNIT_LIMIT,
  SET_COMPUTE_UNIT_LIMIT_DISCRIMINATOR,
} from '@solana-program/compute-budget';
import type { ReadonlyUint8Array } from '@solana/kit';

function budgetIx(data: ReadonlyUint8Array): TransactionInstruction {
  return new TransactionInstruction({
    programId: ComputeBudgetProgram.programId,
    keys: [],
    data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
  });
}

function estimatedLimitIx(
  result: SimulatedTransactionResponse,
): TransactionInstruction {
  if (result.err !== null) {
    throw new Error(`Compute simulation failed: ${JSON.stringify(result.err)}`);
  }
  const consumed = result.unitsConsumed;
  if (
    !consumed ||
    !Number.isSafeInteger(consumed) ||
    consumed < 0 ||
    consumed > MAX_COMPUTE_UNIT_LIMIT
  ) {
    throw new Error('Invalid simulation unitsConsumed');
  }
  const units = Math.min(
    MAX_COMPUTE_UNIT_LIMIT,
    Math.ceil((consumed * 11) / 10),
  );
  return budgetIx(getSetComputeUnitLimitInstruction({ units }).data);
}

export async function sendTransaction(
  provider: AnchorProvider,
  ixs: TransactionInstruction[],
  alts: AddressLookupTableAccount[],
  opts: any = {},
): Promise<string> {
  const connection = provider.connection;
  const additionalSigners = opts?.additionalSigners || [];

  if ((connection as any).banksClient !== undefined) {
    const tx = new Transaction();
    for (const ix of ixs) {
      tx.add(ix);
    }
    tx.feePayer = provider.wallet.publicKey;
    [tx.recentBlockhash] = await (
      connection as any
    ).banksClient.getLatestBlockhash();

    for (const signer of additionalSigners) {
      tx.partialSign(signer);
    }

    await (connection as any).banksClient.processTransaction(tx);
    return '';
  }

  const latestBlockhash =
    opts?.latestBlockhash ??
    (await connection.getLatestBlockhash(
      opts?.preflightCommitment ??
        provider.opts.preflightCommitment ??
        'finalized',
    ));

  const payer = provider.wallet;

  if (opts?.prioritizationFee != null && opts.prioritizationFee !== 0) {
    ixs = [createComputeBudgetIx(opts.prioritizationFee), ...ixs];
  }

  const compile = (instructions: TransactionInstruction[]) =>
    new VersionedTransaction(
      MessageV0.compile({
        payerKey: payer.publicKey,
        instructions,
        recentBlockhash: latestBlockhash.blockhash,
        addressLookupTableAccounts: alts,
      }),
    );

  if (
    opts?.estimateComputeUnitLimit &&
    !ixs.some(
      (ix) =>
        ix.programId.equals(ComputeBudgetProgram.programId) &&
        ix.data[0] === SET_COMPUTE_UNIT_LIMIT_DISCRIMINATOR,
    )
  ) {
    const provisional = getSetComputeUnitLimitInstruction({
      units: MAX_COMPUTE_UNIT_LIMIT,
    });
    const probe = compile([budgetIx(provisional.data), ...ixs]);
    const { value } = await connection.simulateTransaction(probe, {
      sigVerify: false,
      commitment: opts.preflightCommitment ?? provider.opts.preflightCommitment,
    });
    ixs = [estimatedLimitIx(value), ...ixs];
  }
  let vtx = compile(ixs);

  if (additionalSigners !== undefined && additionalSigners.length !== 0) {
    vtx.sign([...additionalSigners]);
  }

  if (
    typeof payer.signTransaction === 'function' &&
    !(payer instanceof NodeWallet || payer.constructor.name === 'NodeWallet')
  ) {
    vtx = (await payer.signTransaction(
      vtx as any,
    )) as unknown as VersionedTransaction;
  } else {
    // Maybe this path is only correct for NodeWallet?
    vtx.sign([(payer as any).payer as Signer]);
  }

  const signature = await connection.sendRawTransaction(vtx.serialize(), {
    skipPreflight: true, // mergedOpts.skipPreflight,
  });

  // console.log(`sent tx base64=${Buffer.from(vtx.serialize()).toString('base64')}`);

  if (
    opts?.postSendTxCallback !== undefined &&
    opts?.postSendTxCallback !== null
  ) {
    try {
      opts.postSendTxCallback({ txid: signature });
    } catch (e) {
      console.warn(`postSendTxCallback error`, e);
    }
  }

  const txConfirmationCommitment =
    opts?.txConfirmationCommitment ?? 'processed';
  let result: any;
  if (
    latestBlockhash.blockhash != null &&
    latestBlockhash.lastValidBlockHeight != null
  ) {
    result = (
      await connection.confirmTransaction(
        {
          signature: signature,
          blockhash: latestBlockhash.blockhash,
          lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
        },
        txConfirmationCommitment,
      )
    ).value;
  } else {
    result = (
      await connection.confirmTransaction(signature, txConfirmationCommitment)
    ).value;
  }
  if (result.err !== '' && result.err !== null) {
    console.warn('Tx failed result: ', result);
    throw new OpenBookError({
      txid: signature,
      message: `${JSON.stringify(result)}`,
    });
  }

  return signature;
}

export const createComputeBudgetIx = (
  microLamports: number,
): TransactionInstruction => {
  return budgetIx(getSetComputeUnitPriceInstruction({ microLamports }).data);
};

class OpenBookError extends Error {
  message: string;
  txid: string;

  constructor({ txid, message }) {
    super();
    this.message = message;
    this.txid = txid;
  }
}
