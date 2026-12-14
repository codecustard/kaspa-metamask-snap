import { ed25519 } from '@noble/curves/ed25519';
import { blake2b } from '@noble/hashes/blake2b';

import { ED25519_FLAG, formatAddress, publicKeyToAddress } from './address';
import { MAX_U64 } from './amount';
import { base58Decode, base58Encode } from './base58';
import { concatBytes } from '../kaspa/bytes';

// The snap builds exactly one kind of Sui transaction: send an amount of SUI
// from the wallet's own coins to one address.
//
//   SplitCoins(GasCoin, [amount])      take the amount out of the gas coin
//   TransferObjects([that coin], to)   give it to the recipient
//
// The bytes are Sui's BCS encoding of TransactionData (version 1). The
// encoder below writes only this shape, so there is no way to make it emit a
// Move call, a different command or a second recipient. The tests compare
// its output byte for byte with the official SDK.

export type ObjectRef = {
  /** 32-byte object id. */
  objectId: Uint8Array;
  version: bigint;
  /** Object digest, base58 of 32 bytes. */
  digest: string;
};

export type Transfer = {
  /** 32-byte sender address. It also pays for gas. */
  sender: Uint8Array;
  /** 32-byte recipient address. */
  recipient: Uint8Array;
  /** Amount to send, in MIST. */
  amount: bigint;
  /** The sender's SUI coins that fund the amount and the gas. */
  payment: ObjectRef[];
  /** Price per gas unit, in MIST. */
  gasPrice: bigint;
  /** Most the transaction may cost, in MIST. The network enforces it. */
  gasBudget: bigint;
  /** Last epoch in which the transaction is valid. */
  expirationEpoch: bigint;
};

/** The network accepts at most this many gas coins in one transaction. */
export const MAX_GAS_COINS = 256;

/**
 * Encode an unsigned 64-bit integer, little-endian.
 *
 * @param value - Value to encode
 * @returns 8 bytes
 */
function u64(value: bigint): Uint8Array {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64) {
    throw new Error('Value does not fit in 64 bits.');
  }
  const out = new Uint8Array(8);
  let rest = value;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(rest % 256n);
    rest /= 256n;
  }
  return out;
}

/**
 * Encode a length as ULEB128, the way BCS prefixes vectors.
 *
 * @param length - Length to encode
 * @returns The encoded bytes
 */
function uleb(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new Error('Invalid length.');
  }
  const out: number[] = [];
  let rest = length;
  do {
    const low = rest % 128;
    rest = Math.floor(rest / 128);
    out.push(rest > 0 ? low + 128 : low);
  } while (rest > 0);
  return Uint8Array.from(out);
}

/**
 * Check that a value is exactly 32 bytes.
 *
 * @param bytes - Value to check
 * @param what - Name used in the error
 * @returns The same bytes
 */
function bytes32(bytes: Uint8Array, what: string): Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
    throw new Error(`${what} must be 32 bytes.`);
  }
  return bytes;
}

/**
 * Encode an object reference.
 *
 * @param ref - Object id, version and digest
 * @returns The encoded bytes
 */
function objectRef(ref: ObjectRef): Uint8Array {
  const digest = bytes32(base58Decode(ref.digest), 'An object digest');
  return concatBytes(
    bytes32(ref.objectId, 'An object id'),
    u64(ref.version),
    uleb(digest.length),
    digest,
  );
}

/**
 * Encode a transfer as Sui TransactionData bytes.
 *
 * @param transfer - The transfer to encode
 * @returns BCS bytes, ready to sign and submit
 */
export function encodeTransfer(transfer: Transfer): Uint8Array {
  const sender = bytes32(transfer.sender, 'The sender address');
  const recipient = bytes32(transfer.recipient, 'The recipient address');
  if (transfer.amount <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }
  if (transfer.gasPrice <= 0n || transfer.gasBudget <= 0n) {
    throw new Error('Gas price and budget must be greater than zero.');
  }
  if (
    transfer.payment.length === 0 ||
    transfer.payment.length > MAX_GAS_COINS
  ) {
    throw new Error('A transaction needs between 1 and 256 gas coins.');
  }
  const seen = new Set<string>();
  for (const ref of transfer.payment) {
    const key = Array.from(ref.objectId).join(',');
    if (seen.has(key)) {
      throw new Error('The same coin is listed twice.');
    }
    seen.add(key);
  }

  return concatBytes(
    // TransactionData::V1, TransactionKind::ProgrammableTransaction
    Uint8Array.of(0x00, 0x00),

    // Inputs: [Pure(amount as u64), Pure(recipient address)]
    uleb(2),
    Uint8Array.of(0x00, 8),
    u64(transfer.amount),
    Uint8Array.of(0x00, 32),
    recipient,

    // Commands
    uleb(2),
    // SplitCoins(GasCoin, [Input(0)])
    Uint8Array.of(0x02, 0x00, 1, 0x01, 0, 0),
    // TransferObjects([NestedResult(0, 0)], Input(1))
    Uint8Array.of(0x01, 1, 0x03, 0, 0, 0, 0, 0x01, 1, 0),

    sender,

    // GasData { payment, owner, price, budget }
    uleb(transfer.payment.length),
    ...transfer.payment.map(objectRef),
    sender,
    u64(transfer.gasPrice),
    u64(transfer.gasBudget),

    // TransactionExpiration::Epoch
    Uint8Array.of(0x01),
    u64(transfer.expirationEpoch),
  );
}

/**
 * The hash that is signed: BLAKE2b-256 over the intent prefix
 * (transaction data, version 0, Sui) followed by the transaction bytes.
 *
 * @param transactionBytes - Bytes from `encodeTransfer`
 * @returns The 32-byte hash
 */
export function signingDigest(transactionBytes: Uint8Array): Uint8Array {
  return blake2b(concatBytes(Uint8Array.of(0, 0, 0), transactionBytes), {
    dkLen: 32,
  });
}

/**
 * The transaction's id, as the network and explorers show it.
 *
 * @param transactionBytes - Bytes from `encodeTransfer`
 * @returns The base58 transaction digest
 */
export function transactionDigest(transactionBytes: Uint8Array): string {
  const tag = new TextEncoder().encode('TransactionData::');
  return base58Encode(
    blake2b(concatBytes(tag, transactionBytes), { dkLen: 32 }),
  );
}

export type SignedTransfer = {
  /** Transaction bytes that were signed. */
  bytes: Uint8Array;
  /** Signature in Sui's format: scheme flag, signature, public key. */
  signature: Uint8Array;
  /** Transaction digest, as explorers show it. */
  digest: string;
};

/**
 * Encode a transfer and sign it with the wallet's Ed25519 key.
 *
 * The bytes are encoded here, from the transfer, so the only thing this
 * function can sign is the fixed transfer shape above. It refuses to sign
 * if the key does not belong to the sender.
 *
 * Ed25519 signatures are deterministic (RFC 8032): no random nonce is
 * involved, so a weak random number generator cannot leak the key. The
 * signature is verified before it is returned.
 *
 * @param transfer - The transfer the user approved
 * @param privateKey - 32-byte Ed25519 private key
 * @returns The signed bytes, the signature and the transaction digest
 */
export function signTransfer(
  transfer: Transfer,
  privateKey: Uint8Array,
): SignedTransfer {
  if (!(privateKey instanceof Uint8Array) || privateKey.length !== 32) {
    throw new Error('An Ed25519 private key is 32 bytes.');
  }
  const publicKey = ed25519.getPublicKey(privateKey);
  if (publicKeyToAddress(publicKey) !== formatAddress(transfer.sender)) {
    throw new Error('The signing key does not match the sender address.');
  }

  const bytes = encodeTransfer(transfer);
  const digest = signingDigest(bytes);
  const signature = ed25519.sign(digest, privateKey);
  if (
    signature.length !== 64 ||
    !ed25519.verify(signature, digest, publicKey)
  ) {
    throw new Error('The signature did not verify.');
  }
  return {
    bytes,
    signature: concatBytes(Uint8Array.of(ED25519_FLAG), signature, publicKey),
    digest: transactionDigest(bytes),
  };
}
