/** Number of MIST (the smallest unit) in one SUI. */
export const MIST_PER_SUI = 1_000_000_000n;

/** Largest amount that fits the network's unsigned 64-bit field. */
export const MAX_U64 = 0xffff_ffff_ffff_ffffn;

/**
 * Parse a SUI amount written as a decimal string into MIST.
 *
 * Amounts are handled as integers end to end. Floating point is never used,
 * so rounding cannot change what gets sent.
 *
 * @param amount - Decimal string with at most 9 decimal places, e.g. "1.5"
 * @returns The amount in MIST
 * @throws If the string is not a plain non-negative decimal
 */
export function suiToMist(amount: string): bigint {
  if (typeof amount !== 'string' || !/^\d{1,11}(\.\d{1,9})?$/u.test(amount)) {
    throw new Error(
      'Amount must be a plain number with at most 9 decimal places.',
    );
  }
  const [whole = '0', fraction = ''] = amount.split('.');
  const mist =
    BigInt(whole) * MIST_PER_SUI + BigInt(fraction.padEnd(9, '0') || '0');
  if (mist > MAX_U64) {
    throw new Error('Amount is too large.');
  }
  return mist;
}

/**
 * Format MIST as a SUI decimal string, without trailing zeros.
 *
 * @param mist - Amount in MIST
 * @returns Decimal string, e.g. "1.5"
 */
export function mistToSui(mist: bigint): string {
  if (mist < 0n) {
    throw new Error('Amount cannot be negative.');
  }
  const whole = mist / MIST_PER_SUI;
  const fraction = (mist % MIST_PER_SUI).toString().padStart(9, '0');
  const trimmed = fraction.replace(/0+$/u, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole.toString();
}
