/* eslint-disable no-bitwise */
import { concatBytes } from './bytes';

// Kaspa addresses: `<prefix>:<payload>` where the payload is a 5-bit encoding
// of [version byte | key or script hash] followed by a 40-bit checksum.
// Reference: rusty-kaspa crypto/addresses (bech32.rs, lib.rs).

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

export type KaspaPrefix = 'kaspa' | 'kaspatest';

/** Address kinds defined by the network. */
export const AddressVersion = {
  /** 32-byte x-only public key, Schnorr signatures. */
  PubKey: 0,
  /** 33-byte compressed public key, ECDSA signatures. */
  PubKeyECDSA: 1,
  /** 32-byte script hash. */
  ScriptHash: 8,
} as const;

export type AddressVersionValue =
  (typeof AddressVersion)[keyof typeof AddressVersion];

export type DecodedAddress = {
  prefix: KaspaPrefix;
  version: AddressVersionValue;
  payload: Uint8Array;
};

export type ScriptPublicKey = {
  version: number;
  script: Uint8Array;
};

const PAYLOAD_LENGTH: Record<number, number> = {
  [AddressVersion.PubKey]: 32,
  [AddressVersion.PubKeyECDSA]: 33,
  [AddressVersion.ScriptHash]: 32,
};

// Script opcodes (rusty-kaspa crypto/txscript/src/opcodes).
const OP_DATA_32 = 0x20;
const OP_DATA_33 = 0x21;
const OP_EQUAL = 0x87;
const OP_BLAKE2B = 0xaa;
const OP_CHECKSIG_ECDSA = 0xab;
const OP_CHECKSIG = 0xac;

/**
 * Checksum polynomial over 5-bit values.
 *
 * @param values - 5-bit values
 * @returns The 40-bit checksum state
 */
function polymod(values: number[]): bigint {
  let state = 1n;
  for (const value of values) {
    const top = state >> 35n;
    state = ((state & 0x07ffffffffn) << 5n) ^ BigInt(value);
    if (top & 0x01n) {
      state ^= 0x98f2bc8e61n;
    }
    if (top & 0x02n) {
      state ^= 0x79b76d99e2n;
    }
    if (top & 0x04n) {
      state ^= 0xf33e5fb3c4n;
    }
    if (top & 0x08n) {
      state ^= 0xae2eabe2a8n;
    }
    if (top & 0x10n) {
      state ^= 0x1e4f43e470n;
    }
  }
  return state ^ 1n;
}

/**
 * Checksum of a 5-bit payload under a prefix.
 *
 * @param prefix - Address prefix
 * @param payload - 5-bit payload values
 * @returns The 40-bit checksum
 */
function checksum(prefix: string, payload: number[]): bigint {
  const prefixValues = [...prefix].map((char) => char.charCodeAt(0) & 0x1f);
  return polymod([...prefixValues, 0, ...payload, 0, 0, 0, 0, 0, 0, 0, 0]);
}

/**
 * Regroup 8-bit bytes into 5-bit values, padding the tail with zero bits.
 *
 * @param bytes - Bytes to regroup
 * @returns 5-bit values
 */
function convert8to5(bytes: Uint8Array): number[] {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((buffer >> bits) & 0x1f);
      buffer &= (1 << bits) - 1;
    }
  }
  if (bits > 0) {
    out.push((buffer << (5 - bits)) & 0x1f);
  }
  return out;
}

/**
 * Regroup 5-bit values into bytes, dropping leftover padding bits.
 *
 * @param values - 5-bit values
 * @returns Bytes
 */
function convert5to8(values: number[]): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const value of values) {
    buffer = (buffer << 5) | value;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
}

/**
 * Encode an address.
 *
 * @param prefix - Network prefix
 * @param version - Address kind
 * @param payload - Public key or script hash
 * @returns The address string
 */
export function encodeAddress(
  prefix: KaspaPrefix,
  version: AddressVersionValue,
  payload: Uint8Array,
): string {
  if (payload.length !== PAYLOAD_LENGTH[version]) {
    throw new Error('Address payload has the wrong length for its version.');
  }
  const body = convert8to5(concatBytes(Uint8Array.of(version), payload));
  const check = checksum(prefix, body);
  const checkBytes = new Uint8Array(5);
  for (let i = 0; i < 5; i++) {
    checkBytes[i] = Number((check >> BigInt(8 * (4 - i))) & 0xffn);
  }
  const chars = [...body, ...convert8to5(checkBytes)]
    .map((value) => CHARSET[value])
    .join('');
  return `${prefix}:${chars}`;
}

/**
 * Decode and fully validate an address: prefix, character set, checksum,
 * version and payload length. Only the canonical lowercase form is accepted.
 *
 * @param address - Address string
 * @param expectedPrefix - Prefix of the network the address must belong to
 * @returns The decoded address
 * @throws If anything about the address is invalid
 */
export function decodeAddress(
  address: string,
  expectedPrefix: KaspaPrefix,
): DecodedAddress {
  if (typeof address !== 'string' || address.length > 100) {
    throw new Error('Invalid address.');
  }
  const separator = address.indexOf(':');
  if (separator === -1 || separator !== address.lastIndexOf(':')) {
    throw new Error('Invalid address.');
  }
  const prefix = address.slice(0, separator);
  const body = address.slice(separator + 1);
  if (prefix !== expectedPrefix) {
    throw new Error(`Address is not a ${expectedPrefix} address.`);
  }
  if (body.length <= 8) {
    throw new Error('Invalid address.');
  }

  const values: number[] = [];
  for (const char of body) {
    const value = CHARSET.indexOf(char);
    if (value === -1) {
      throw new Error('Invalid address.');
    }
    values.push(value);
  }

  const payloadValues = values.slice(0, -8);
  const checkBytes = convert5to8(values.slice(-8));
  let given = 0n;
  for (const byte of checkBytes) {
    given = (given << 8n) | BigInt(byte);
  }
  if (given !== checksum(prefix, payloadValues)) {
    throw new Error('Invalid address checksum.');
  }

  const decoded = convert5to8(payloadValues);
  const version = decoded[0];
  const payload = decoded.slice(1);
  if (
    version === undefined ||
    PAYLOAD_LENGTH[version] === undefined ||
    payload.length !== PAYLOAD_LENGTH[version]
  ) {
    throw new Error('Unsupported address type.');
  }

  const result: DecodedAddress = {
    prefix: expectedPrefix,
    version: version as AddressVersionValue,
    payload,
  };
  // Reject non-canonical encodings (for example non-zero padding bits).
  if (
    encodeAddress(result.prefix, result.version, result.payload) !== address
  ) {
    throw new Error('Invalid address.');
  }
  return result;
}

/**
 * Check an address without throwing.
 *
 * @param address - Address string
 * @param expectedPrefix - Prefix of the network the address must belong to
 * @returns True if the address is valid for that network
 */
export function isValidAddress(
  address: unknown,
  expectedPrefix: KaspaPrefix,
): address is string {
  try {
    decodeAddress(address as string, expectedPrefix);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the locking script that pays to a decoded address.
 *
 * @param address - Decoded address
 * @returns The script public key
 */
export function addressToScriptPublicKey(
  address: DecodedAddress,
): ScriptPublicKey {
  switch (address.version) {
    case AddressVersion.PubKey:
      return {
        version: 0,
        script: concatBytes(
          Uint8Array.of(OP_DATA_32),
          address.payload,
          Uint8Array.of(OP_CHECKSIG),
        ),
      };
    case AddressVersion.PubKeyECDSA:
      return {
        version: 0,
        script: concatBytes(
          Uint8Array.of(OP_DATA_33),
          address.payload,
          Uint8Array.of(OP_CHECKSIG_ECDSA),
        ),
      };
    case AddressVersion.ScriptHash:
      return {
        version: 0,
        script: concatBytes(
          Uint8Array.of(OP_BLAKE2B, OP_DATA_32),
          address.payload,
          Uint8Array.of(OP_EQUAL),
        ),
      };
    default:
      throw new Error('Unsupported address type.');
  }
}

/**
 * Locking script for a Schnorr public key (the snap's own address type).
 *
 * @param xOnlyPublicKey - 32-byte x-only public key
 * @returns The script public key
 */
export function schnorrScriptPublicKey(
  xOnlyPublicKey: Uint8Array,
): ScriptPublicKey {
  return addressToScriptPublicKey({
    prefix: 'kaspa',
    version: AddressVersion.PubKey,
    payload: xOnlyPublicKey,
  });
}
