import { blake2b } from '@noble/hashes/blake2b';

import { bytesToHex, concatBytes, hexToBytes } from '../kaspa/bytes';

// A Sui address is 32 bytes, written as "0x" and 64 hex digits. It is the
// BLAKE2b-256 hash of a one-byte signature scheme flag followed by the
// public key.
//
// Sui addresses carry no checksum, so a mistyped character gives another
// valid address. The snap therefore accepts only the full 66-character form
// and always shows the whole address before a send.

/** Signature scheme flag for Ed25519. */
export const ED25519_FLAG = 0x00;

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{64}$/u;

/**
 * Derive the Sui address of an Ed25519 public key.
 *
 * @param publicKey - 32-byte Ed25519 public key
 * @returns The address, lowercase with a 0x prefix
 */
export function publicKeyToAddress(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) {
    throw new Error('An Ed25519 public key is 32 bytes.');
  }
  const hash = blake2b(concatBytes(Uint8Array.of(ED25519_FLAG), publicKey), {
    dkLen: 32,
  });
  return `0x${bytesToHex(hash)}`;
}

/**
 * Validate an address a user or website supplied.
 *
 * Short forms such as "0x2" are refused, and so are the addresses below
 * 0x100: those are reserved for the system (0x0, the framework packages,
 * the clock and so on), and coins sent there cannot be recovered.
 *
 * @param text - Address text
 * @returns The 32 address bytes
 * @throws If the text is not a full Sui address or is a reserved one
 */
export function parseAddress(text: unknown): Uint8Array {
  if (typeof text !== 'string' || !ADDRESS_PATTERN.test(text)) {
    throw new Error(
      'Not a Sui address. It must be 0x followed by 64 hex characters.',
    );
  }
  const bytes = hexToBytes(text.slice(2));
  if (bytes.subarray(0, 31).every((byte) => byte === 0)) {
    throw new Error(
      'That address is reserved by the Sui system. Coins sent there are lost.',
    );
  }
  return bytes;
}

/**
 * Write address bytes in the canonical lowercase form.
 *
 * @param bytes - 32 address bytes
 * @returns The address text
 */
export function formatAddress(bytes: Uint8Array): string {
  if (bytes.length !== 32) {
    throw new Error('A Sui address is 32 bytes.');
  }
  return `0x${bytesToHex(bytes)}`;
}
