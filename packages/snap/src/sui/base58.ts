// Base58 with the Bitcoin alphabet, which Sui uses for object and
// transaction digests.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * Encode bytes as base58.
 *
 * @param bytes - Bytes to encode
 * @returns Base58 text
 */
export function base58Encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) {
    value = value * 256n + BigInt(byte);
  }
  let text = '';
  while (value > 0n) {
    text = (ALPHABET[Number(value % 58n)] as string) + text;
    value /= 58n;
  }
  // Each leading zero byte is written as one "1".
  for (const byte of bytes) {
    if (byte !== 0) {
      break;
    }
    text = `1${text}`;
  }
  return text;
}

/**
 * Decode base58 text. Throws on any character outside the alphabet.
 *
 * @param text - Base58 text
 * @returns The decoded bytes
 */
export function base58Decode(text: string): Uint8Array {
  if (typeof text !== 'string' || text.length === 0 || text.length > 128) {
    throw new Error('Invalid base58 text.');
  }
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit === -1) {
      throw new Error('Invalid base58 text.');
    }
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value % 256n));
    value /= 256n;
  }
  for (const char of text) {
    if (char !== '1') {
      break;
    }
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}
