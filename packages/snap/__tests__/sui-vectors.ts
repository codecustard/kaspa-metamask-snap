/* eslint-disable n/no-sync */
import { SLIP10Node } from '@metamask/key-tree';
import { readFileSync } from 'fs';
import { join } from 'path';

import { hexToBytes } from '../src/kaspa/bytes';
import type { Transfer } from '../src/sui/transaction';

// Loads fixtures/sui-vectors.json, which scripts/sui-fixtures.mjs writes
// with the official Sui SDK. Shared by the Sui tests.

export type KeyVector = {
  mnemonic: string;
  path: string;
  publicKey: string;
  address: string;
};

export type TransferVector = {
  name: string;
  mnemonic: string;
  sender: string;
  recipient: string;
  amount: string;
  gasPrice: string;
  gasBudget: string;
  epoch: string;
  payment: { objectId: string; version: string; digest: string }[];
  bcs: string;
  signingDigest: string;
  digest: string;
  signature: string;
};

export const vectors: { keys: KeyVector[]; transfers: TransferVector[] } =
  JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'sui-vectors.json'), 'utf8'),
  );

/**
 * Get a key vector by position.
 *
 * @param index - Position in the fixture file
 * @returns The key vector
 */
export function keyVector(index: number): KeyVector {
  const key = vectors.keys[index];
  if (!key) {
    throw new Error(`no key vector ${index}`);
  }
  return key;
}

/**
 * Get a transfer vector by position.
 *
 * @param index - Position in the fixture file
 * @returns The transfer vector
 */
export function transferVector(index: number): TransferVector {
  const transfer = vectors.transfers[index];
  if (!transfer) {
    throw new Error(`no transfer vector ${index}`);
  }
  return transfer;
}

/**
 * Turn a vector into the snap's transfer type.
 *
 * @param vector - A transfer from the fixtures
 * @returns The transfer
 */
export function toTransfer(vector: TransferVector): Transfer {
  return {
    sender: hexToBytes(vector.sender.slice(2)),
    recipient: hexToBytes(vector.recipient.slice(2)),
    amount: BigInt(vector.amount),
    payment: vector.payment.map((ref) => ({
      objectId: hexToBytes(ref.objectId.slice(2)),
      version: BigInt(ref.version),
      digest: ref.digest,
    })),
    gasPrice: BigInt(vector.gasPrice),
    gasBudget: BigInt(vector.gasBudget),
    expirationEpoch: BigInt(vector.epoch),
  };
}

/**
 * Derive a node of a test phrase's Sui key tree.
 *
 * @param mnemonic - A published test phrase
 * @param rest - Path steps after m/44'/784'
 * @returns The node
 */
export async function suiNode(
  mnemonic: string,
  rest: `slip10:${number}'`[] = [],
): Promise<SLIP10Node> {
  return await SLIP10Node.fromDerivationPath({
    curve: 'ed25519',
    derivationPath: [`bip39:${mnemonic}`, "slip10:44'", "slip10:784'", ...rest],
  });
}

/**
 * Derive the Sui private key of a test phrase on m/44'/784'/0'/0'/0'.
 *
 * @param mnemonic - A published test phrase
 * @returns The 32-byte private key
 */
export async function privateKeyOf(mnemonic: string): Promise<Uint8Array> {
  const node = await suiNode(mnemonic, ["slip10:0'", "slip10:0'", "slip10:0'"]);
  return Uint8Array.from(node.privateKeyBytes as Uint8Array);
}
