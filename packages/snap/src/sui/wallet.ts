import { SLIP10Node } from '@metamask/key-tree';
import { ed25519 } from '@noble/curves/ed25519';

import { parseAddress, publicKeyToAddress } from './address';

// The Sui key comes from the MetaMask seed on Sui's standard Ed25519 path
// m/44'/784'/0'/0'/0' (SLIP-0010, every step hardened), so the same recovery
// phrase gives the same address in other Sui wallets.
//
// The key is derived each time it is needed and is never written to snap
// state. If derivation fails, the wallet fails: there is no fallback key.

export const SUI_DERIVATION_ROOT = ['m', "44'", "784'"] as const;
const SUI_ACCOUNT_PATH = ["slip10:0'", "slip10:0'", "slip10:0'"] as const;

export type SuiAccount = {
  /** Address text, lowercase with a 0x prefix. */
  address: string;
  /** The same address as 32 bytes. */
  addressBytes: Uint8Array;
  /** 32-byte Ed25519 public key. */
  publicKey: Uint8Array;
};

/**
 * Derive the wallet's Sui private key from the MetaMask seed.
 *
 * @returns The 32-byte private key. Callers must not store it.
 */
async function derivePrivateKey(): Promise<Uint8Array> {
  const root = await snap.request({
    method: 'snap_getBip32Entropy',
    params: { path: [...SUI_DERIVATION_ROOT], curve: 'ed25519' },
  });
  const node = await SLIP10Node.fromJSON(root);
  const account = await node.derive([...SUI_ACCOUNT_PATH]);
  const key = account.privateKeyBytes;
  if (!key || key.length !== 32) {
    throw new Error('Could not derive the Sui key from the MetaMask seed.');
  }
  return Uint8Array.from(key);
}

/**
 * Run a function with the wallet's private key, then wipe the copy.
 *
 * @param use - Function that needs the key
 * @returns Whatever the function returns
 */
export async function withSuiPrivateKey<Result>(
  use: (privateKey: Uint8Array) => Result | Promise<Result>,
): Promise<Result> {
  const privateKey = await derivePrivateKey();
  try {
    return await use(privateKey);
  } finally {
    privateKey.fill(0);
  }
}

/**
 * Get the wallet's public account details. The address is the same on every
 * Sui network.
 *
 * @returns Address and public key
 */
export async function getSuiAccount(): Promise<SuiAccount> {
  const publicKey = await withSuiPrivateKey((privateKey) =>
    ed25519.getPublicKey(privateKey),
  );
  const address = publicKeyToAddress(publicKey);
  return { address, addressBytes: parseAddress(address), publicKey };
}
