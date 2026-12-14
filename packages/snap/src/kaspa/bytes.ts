/**
 * Convert a hex string to bytes. Throws on anything that is not plain,
 * even-length hex, so malformed data from the network is never half-parsed.
 *
 * @param text - Hex string without a prefix
 * @returns The decoded bytes
 */
export function hexToBytes(text: string): Uint8Array {
  if (typeof text !== 'string' || !/^([0-9a-fA-F]{2})*$/u.test(text)) {
    throw new Error('Invalid hex string.');
  }
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Convert bytes to a lowercase hex string.
 *
 * @param bytes - Bytes to encode
 * @returns Lowercase hex string
 */
export function bytesToHex(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) {
    text += byte.toString(16).padStart(2, '0');
  }
  return text;
}

/**
 * Compare two byte arrays.
 *
 * @param a - First array
 * @param b - Second array
 * @returns True if both hold the same bytes
 */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    // eslint-disable-next-line no-bitwise
    diff |= (a[i] as number) ^ (b[i] as number);
  }
  return diff === 0;
}

/**
 * Join byte arrays into one.
 *
 * @param parts - Arrays to join, in order
 * @returns The concatenated bytes
 */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
