/** Number of sompi (the smallest unit) in one KAS. */
export const SOMPI_PER_KAS = 100_000_000n;

/** Largest amount that fits the network's unsigned 64-bit field. */
const MAX_U64 = 0xffff_ffff_ffff_ffffn;

/**
 * Parse a KAS amount written as a decimal string into sompi.
 *
 * Amounts are handled as integers end to end. Floating point is never used,
 * so "0.1 + 0.2" style rounding cannot change what gets sent.
 *
 * @param amount - Decimal string with at most 8 decimal places, e.g. "1.5"
 * @returns The amount in sompi
 * @throws If the string is not a plain non-negative decimal
 */
export function kasToSompi(amount: string): bigint {
  if (typeof amount !== 'string' || !/^\d{1,12}(\.\d{1,8})?$/u.test(amount)) {
    throw new Error(
      'Amount must be a plain number with at most 8 decimal places.',
    );
  }
  const [whole = '0', fraction = ''] = amount.split('.');
  const sompi =
    BigInt(whole) * SOMPI_PER_KAS + BigInt(fraction.padEnd(8, '0') || '0');
  if (sompi > MAX_U64) {
    throw new Error('Amount is too large.');
  }
  return sompi;
}

/**
 * Format sompi as a KAS decimal string, without trailing zeros.
 *
 * @param sompi - Amount in sompi
 * @returns Decimal string, e.g. "1.5"
 */
export function sompiToKas(sompi: bigint): string {
  if (sompi < 0n) {
    throw new Error('Amount cannot be negative.');
  }
  const whole = sompi / SOMPI_PER_KAS;
  const fraction = (sompi % SOMPI_PER_KAS).toString().padStart(8, '0');
  const trimmed = fraction.replace(/0+$/u, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole.toString();
}
