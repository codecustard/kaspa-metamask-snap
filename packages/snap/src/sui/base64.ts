const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Encode bytes as standard base64 with padding.
 *
 * @param bytes - Bytes to encode
 * @returns Base64 text
 */
export function base64Encode(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const first = bytes[i] as number;
    const second = bytes[i + 1];
    const third = bytes[i + 2];
    const group = first * 65536 + (second ?? 0) * 256 + (third ?? 0);
    text += ALPHABET[Math.floor(group / 262144) % 64] as string;
    text += ALPHABET[Math.floor(group / 4096) % 64] as string;
    text +=
      second === undefined
        ? '='
        : (ALPHABET[Math.floor(group / 64) % 64] as string);
    text += third === undefined ? '=' : (ALPHABET[group % 64] as string);
  }
  return text;
}
