/* eslint-disable no-bitwise */
import { schnorr } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';

import type { ScriptPublicKey } from './address';
import { schnorrScriptPublicKey } from './address';
import { bytesEqual, bytesToHex, concatBytes, hexToBytes } from './bytes';

// Transaction model and signing for Kaspa version-0 transactions.
// Reference: rusty-kaspa consensus/core/src/hashing/sighash.rs.

export const SIGHASH_ALL = 0x01;
export const SIGHASH_NONE = 0x02;
export const SIGHASH_SINGLE = 0x04;
export const SIGHASH_ANYONECANPAY = 0x80;

/** The native subnetwork: 20 zero bytes. */
export const SUBNETWORK_ID_NATIVE = new Uint8Array(20);

const SIGNING_HASH_KEY = new TextEncoder().encode('TransactionSigningHash');
const ZERO_HASH = new Uint8Array(32);
const MAX_U64 = 0xffff_ffff_ffff_ffffn;

export type Outpoint = {
  /** Transaction id, 64 hex characters. */
  transactionId: string;
  index: number;
};

/** A spendable output as reported by the network. */
export type Utxo = {
  outpoint: Outpoint;
  amount: bigint;
  scriptPublicKey: ScriptPublicKey;
  isCoinbase: boolean;
};

export type TransactionInput = {
  previousOutpoint: Outpoint;
  signatureScript: Uint8Array;
  sequence: bigint;
  sigOpCount: number;
  /** The output being spent. Its amount and script are part of what is signed. */
  utxo: Pick<Utxo, 'amount' | 'scriptPublicKey'>;
};

export type TransactionOutput = {
  amount: bigint;
  scriptPublicKey: ScriptPublicKey;
};

export type Transaction = {
  version: 0;
  inputs: TransactionInput[];
  outputs: TransactionOutput[];
  lockTime: bigint;
  subnetworkId: Uint8Array;
  gas: bigint;
  payload: Uint8Array;
};

/**
 * Incremental hasher with the little-endian writers the signing hash uses.
 */
class SigningHasher {
  readonly #hasher = blake2b.create({ dkLen: 32, key: SIGNING_HASH_KEY });

  bytes(data: Uint8Array): this {
    this.#hasher.update(data);
    return this;
  }

  u8(value: number): this {
    return this.bytes(Uint8Array.of(value & 0xff));
  }

  u16(value: number): this {
    return this.bytes(Uint8Array.of(value & 0xff, (value >> 8) & 0xff));
  }

  u32(value: number): this {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return this.bytes(out);
  }

  u64(value: bigint): this {
    if (value < 0n || value > MAX_U64) {
      throw new Error('Value does not fit in 64 bits.');
    }
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, value, true);
    return this.bytes(out);
  }

  varBytes(data: Uint8Array): this {
    return this.u64(BigInt(data.length)).bytes(data);
  }

  finalize(): Uint8Array {
    return this.#hasher.digest();
  }
}

/**
 * Hash an outpoint into a hasher.
 *
 * @param hasher - Target hasher
 * @param outpoint - Outpoint to write
 */
function writeOutpoint(hasher: SigningHasher, outpoint: Outpoint): void {
  const id = hexToBytes(outpoint.transactionId);
  if (id.length !== 32) {
    throw new Error('Transaction id must be 32 bytes.');
  }
  hasher.bytes(id).u32(outpoint.index);
}

/**
 * Hash a script public key into a hasher.
 *
 * @param hasher - Target hasher
 * @param script - Script public key to write
 */
function writeScriptPublicKey(
  hasher: SigningHasher,
  script: ScriptPublicKey,
): void {
  hasher.u16(script.version).varBytes(script.script);
}

/**
 * Hash an output into a hasher.
 *
 * @param hasher - Target hasher
 * @param output - Output to write
 */
function writeOutput(hasher: SigningHasher, output: TransactionOutput): void {
  hasher.u64(output.amount);
  writeScriptPublicKey(hasher, output.scriptPublicKey);
}

/**
 * Compute the hash that an input's Schnorr signature commits to.
 *
 * It covers every input and output, plus the amount and script of the output
 * being spent, so a signature cannot be reused for a different transaction
 * and wrong UTXO data from a server yields an invalid transaction, not a
 * different payment.
 *
 * @param tx - The transaction
 * @param inputIndex - Index of the input being signed
 * @param hashType - Signature hash type
 * @returns The 32-byte signature hash
 */
export function calcSchnorrSignatureHash(
  tx: Transaction,
  inputIndex: number,
  hashType: number = SIGHASH_ALL,
): Uint8Array {
  const input = tx.inputs[inputIndex];
  if (!input) {
    throw new Error('Input index out of range.');
  }
  if (tx.version !== 0) {
    throw new Error('Only version 0 transactions are supported.');
  }
  if (tx.subnetworkId.length !== 20) {
    throw new Error('Subnetwork id must be 20 bytes.');
  }

  const anyoneCanPay = (hashType & SIGHASH_ANYONECANPAY) !== 0;
  const base = hashType & ~SIGHASH_ANYONECANPAY;
  const isNone = base === SIGHASH_NONE;
  const isSingle = base === SIGHASH_SINGLE;

  let previousOutputsHash = ZERO_HASH;
  if (!anyoneCanPay) {
    const hasher = new SigningHasher();
    tx.inputs.forEach((txInput) =>
      writeOutpoint(hasher, txInput.previousOutpoint),
    );
    previousOutputsHash = hasher.finalize();
  }

  let sequencesHash = ZERO_HASH;
  if (!anyoneCanPay && !isNone && !isSingle) {
    const hasher = new SigningHasher();
    tx.inputs.forEach((txInput) => hasher.u64(txInput.sequence));
    sequencesHash = hasher.finalize();
  }

  let sigOpCountsHash = ZERO_HASH;
  if (!anyoneCanPay) {
    const hasher = new SigningHasher();
    tx.inputs.forEach((txInput) => hasher.u8(txInput.sigOpCount));
    sigOpCountsHash = hasher.finalize();
  }

  let outputsHash = ZERO_HASH;
  if (isSingle) {
    const output = tx.outputs[inputIndex];
    if (output) {
      const hasher = new SigningHasher();
      writeOutput(hasher, output);
      outputsHash = hasher.finalize();
    }
  } else if (!isNone) {
    const hasher = new SigningHasher();
    tx.outputs.forEach((output) => writeOutput(hasher, output));
    outputsHash = hasher.finalize();
  }

  let payloadHash = ZERO_HASH;
  const isNative = bytesEqual(tx.subnetworkId, SUBNETWORK_ID_NATIVE);
  if (!isNative || tx.payload.length > 0) {
    payloadHash = new SigningHasher().varBytes(tx.payload).finalize();
  }

  const hasher = new SigningHasher()
    .u16(tx.version)
    .bytes(previousOutputsHash)
    .bytes(sequencesHash)
    .bytes(sigOpCountsHash);
  writeOutpoint(hasher, input.previousOutpoint);
  writeScriptPublicKey(hasher, input.utxo.scriptPublicKey);
  return hasher
    .u64(input.utxo.amount)
    .u64(input.sequence)
    .u8(input.sigOpCount)
    .bytes(outputsHash)
    .u64(tx.lockTime)
    .bytes(tx.subnetworkId)
    .u64(tx.gas)
    .bytes(payloadHash)
    .u8(hashType)
    .finalize();
}

/**
 * Sign every input of a transaction with one Schnorr key and fill in the
 * signature scripts.
 *
 * Nonces follow BIP-340: derived by hashing the key, the message and fresh
 * randomness, never taken straight from a random number generator. Each
 * signature is verified before it is used, and every input must be locked to
 * the signing key, so the key never signs for a script it does not own.
 *
 * @param tx - Transaction with empty signature scripts
 * @param privateKey - 32-byte private key
 * @returns The same transaction object, signed
 */
export function signTransaction(
  tx: Transaction,
  privateKey: Uint8Array,
): Transaction {
  const publicKey = schnorr.getPublicKey(privateKey);
  const ownScript = schnorrScriptPublicKey(publicKey);

  tx.inputs.forEach((input, index) => {
    if (
      input.utxo.scriptPublicKey.version !== ownScript.version ||
      !bytesEqual(input.utxo.scriptPublicKey.script, ownScript.script)
    ) {
      throw new Error(`Input ${index} is not locked to this wallet's key.`);
    }
    if (input.sigOpCount !== 1) {
      throw new Error(`Input ${index} must declare exactly one signature.`);
    }

    const hash = calcSchnorrSignatureHash(tx, index, SIGHASH_ALL);
    const signature = schnorr.sign(hash, privateKey);
    if (
      signature.length !== 64 ||
      !schnorr.verify(signature, hash, publicKey)
    ) {
      throw new Error('Refusing to use a signature that does not verify.');
    }
    // OP_DATA_65 <64-byte signature || sighash type>
    input.signatureScript = concatBytes(
      Uint8Array.of(0x41),
      signature,
      Uint8Array.of(SIGHASH_ALL),
    );
  });

  return tx;
}

/**
 * Serialize a signed transaction as the JSON body the REST API expects.
 *
 * Amounts are 64-bit integers and can exceed what a JavaScript number holds
 * exactly, so they are written as raw integer literals, not through
 * `JSON.stringify` on a number.
 *
 * @param tx - Signed transaction
 * @returns JSON text for `POST /transactions`
 */
export function serializeForSubmit(tx: Transaction): string {
  const marker = (value: bigint) => `__u64__${value.toString()}`;
  const body = {
    transaction: {
      version: tx.version,
      inputs: tx.inputs.map((input) => {
        if (input.signatureScript.length === 0) {
          throw new Error('Transaction is not fully signed.');
        }
        return {
          previousOutpoint: {
            transactionId: input.previousOutpoint.transactionId,
            index: input.previousOutpoint.index,
          },
          signatureScript: bytesToHex(input.signatureScript),
          sequence: marker(input.sequence),
          sigOpCount: input.sigOpCount,
        };
      }),
      outputs: tx.outputs.map((output) => ({
        amount: marker(output.amount),
        scriptPublicKey: {
          version: output.scriptPublicKey.version,
          scriptPublicKey: bytesToHex(output.scriptPublicKey.script),
        },
      })),
      lockTime: marker(tx.lockTime),
      subnetworkId: bytesToHex(tx.subnetworkId),
      gas: marker(tx.gas),
      payload: bytesToHex(tx.payload),
    },
    allowOrphan: false,
  };
  return JSON.stringify(body).replace(/"__u64__(\d+)"/gu, '$1');
}
