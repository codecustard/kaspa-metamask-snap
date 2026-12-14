import { SLIP10Node } from '@metamask/key-tree';
import { schnorr } from '@noble/curves/secp256k1';

import type { ScriptPublicKey } from './address';
import {
  AddressVersion,
  encodeAddress,
  schnorrScriptPublicKey,
} from './address';
import type { KaspaNetwork } from './network';

// The Kaspa key comes from the MetaMask seed on Kaspa's standard path
// m/44'/111111'/0'/0/0, so the same recovery phrase gives the same address in
// other Kaspa wallets.
//
// The key is derived each time it is needed and is never written to snap
// state. If derivation fails, the wallet fails: there is no fallback key.

export const KASPA_DERIVATION_ROOT = ['m', "44'", "111111'"] as const;
const KASPA_ACCOUNT_PATH = ["bip32:0'", 'bip32:0', 'bip32:0'] as const;

export type KaspaAccount = {
  address: string;
  /** 32-byte x-only public key. */
  publicKey: Uint8Array;
  /** Locking script of the address. */
  script: ScriptPublicKey;
};

/**
 * Derive the wallet's Kaspa private key from the MetaMask seed.
 *
 * @returns The 32-byte private key. Callers must not store it.
 */
async function derivePrivateKey(): Promise<Uint8Array> {
  const root = await snap.request({
    method: 'snap_getBip32Entropy',
    params: { path: [...KASPA_DERIVATION_ROOT], curve: 'secp256k1' },
  });
  const node = await SLIP10Node.fromJSON(root);
  const account = await node.derive([...KASPA_ACCOUNT_PATH]);
  const key = account.privateKeyBytes;
  if (!key || key.length !== 32) {
    throw new Error('Could not derive the Kaspa key from the MetaMask seed.');
  }
  return Uint8Array.from(key);
}

/**
 * Run a function with the wallet's private key, then wipe the copy.
 *
 * @param use - Function that needs the key
 * @returns Whatever the function returns
 */
export async function withKaspaPrivateKey<Result>(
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
 * Get the wallet's public account details for a network.
 *
 * @param network - Network whose address prefix to use
 * @returns Address, public key and locking script
 */
export async function getKaspaAccount(
  network: KaspaNetwork,
): Promise<KaspaAccount> {
  const publicKey = await withKaspaPrivateKey((privateKey) =>
    schnorr.getPublicKey(privateKey),
  );
  return {
    address: encodeAddress(network.prefix, AddressVersion.PubKey, publicKey),
    publicKey,
    script: schnorrScriptPublicKey(publicKey),
  };
}
