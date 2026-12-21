import { address, getProgramDerivedAddress } from '@solana/kit';
import { PublicKey } from '@solana/web3.js';

export async function deriveProgramAddress(
  programId: PublicKey,
  seeds: readonly (string | Uint8Array)[],
): Promise<PublicKey> {
  const [derivedAddress] = await getProgramDerivedAddress({
    programAddress: address(programId.toBase58()),
    seeds: [...seeds],
  });
  return new PublicKey(derivedAddress);
}
