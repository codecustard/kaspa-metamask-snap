import { hexToBytes } from './bytes';
import type { KaspaNetwork } from './network';
import type { Utxo } from './transaction';

// Thin client for the public Kaspa REST API (kaspa-rest-server).
//
// The server is not trusted. Everything it returns is validated before use,
// and nothing it says can redirect a payment: the recipient and amount come
// from the user, change goes to a locally derived address, and the signature
// commits to the input amounts, so wrong data only produces a transaction
// the network rejects.

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_UTXOS = 5_000;
const MAX_U64 = 0xffff_ffff_ffff_ffffn;

const TX_ID_PATTERN = /^[0-9a-f]{64}$/u;
const DIGITS_PATTERN = /^\d{1,20}$/u;
const SCRIPT_PATTERN = /^([0-9a-fA-F]{2}){1,10000}$/u;

/**
 * Fetch with a timeout and without credentials.
 *
 * @param url - URL to request
 * @param init - Fetch options
 * @returns The response
 */
async function request(
  url: string,
  init?: RequestInit,
): Promise<Awaited<ReturnType<typeof fetch>>> {
  const controller =
    typeof AbortController === 'function' ? new AbortController() : undefined;
  const timer = controller
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : undefined;
  try {
    return await fetch(url, {
      ...init,
      credentials: 'omit',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch {
    throw new Error('Could not reach the Kaspa network service.');
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Parse a non-negative integer that must fit in 64 bits.
 *
 * @param value - Digits as a string or a safe integer number
 * @returns The value as a bigint
 */
function parseU64(value: unknown): bigint {
  let digits: string;
  if (typeof value === 'string') {
    digits = value;
  } else if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  ) {
    digits = value.toString();
  } else {
    throw new Error('Unexpected number format from the network service.');
  }
  if (!DIGITS_PATTERN.test(digits)) {
    throw new Error('Unexpected number format from the network service.');
  }
  const parsed = BigInt(digits);
  if (parsed > MAX_U64) {
    throw new Error('Unexpected number format from the network service.');
  }
  return parsed;
}

/**
 * List the unspent outputs of an address.
 *
 * @param network - Network to query
 * @param address - Address, already validated for that network
 * @returns The address's UTXOs
 */
export async function getUtxos(
  network: KaspaNetwork,
  address: string,
): Promise<Utxo[]> {
  const response = await request(
    `${network.apiUrl}/addresses/${encodeURIComponent(address)}/utxos`,
  );
  if (!response.ok) {
    throw new Error('The Kaspa network service could not list your coins.');
  }
  const body: unknown = await response.json();
  if (!Array.isArray(body) || body.length > MAX_UTXOS) {
    throw new Error('Unexpected coin list from the network service.');
  }

  return body.map((entry: any) => {
    const transactionId = entry?.outpoint?.transactionId;
    const index = entry?.outpoint?.index ?? 0;
    const script = entry?.utxoEntry?.scriptPublicKey?.scriptPublicKey;
    if (
      entry?.address !== address ||
      typeof transactionId !== 'string' ||
      !TX_ID_PATTERN.test(transactionId) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > 0xffffffff ||
      typeof script !== 'string' ||
      !SCRIPT_PATTERN.test(script)
    ) {
      throw new Error('Unexpected coin entry from the network service.');
    }
    return {
      outpoint: { transactionId, index },
      amount: parseU64(entry.utxoEntry.amount),
      scriptPublicKey: { version: 0, script: hexToBytes(script) },
      isCoinbase: entry.utxoEntry.isCoinbase === true,
    };
  });
}

/**
 * Get the confirmed balance of an address.
 *
 * @param network - Network to query
 * @param address - Address, already validated for that network
 * @returns Balance in sompi
 */
export async function getBalance(
  network: KaspaNetwork,
  address: string,
): Promise<bigint> {
  const response = await request(
    `${network.apiUrl}/addresses/${encodeURIComponent(address)}/balance`,
  );
  if (!response.ok) {
    throw new Error('The Kaspa network service could not read the balance.');
  }
  // Read the digits from the text: a JSON number above 2^53 would lose
  // precision if parsed into a JavaScript number.
  const text = await response.text();
  const match = /"balance"\s*:\s*"?(\d{1,20})"?/u.exec(text);
  if (!match?.[1]) {
    throw new Error('Unexpected balance from the network service.');
  }
  return parseU64(match[1]);
}

/**
 * Get a fee rate for normal-priority transactions.
 *
 * @param network - Network to query
 * @returns Fee rate in sompi per gram, at least 1
 */
export async function getFeerate(network: KaspaNetwork): Promise<bigint> {
  const response = await request(`${network.apiUrl}/info/fee-estimate`);
  if (!response.ok) {
    throw new Error('The Kaspa network service could not estimate the fee.');
  }
  const body: any = await response.json();
  const rate =
    body?.normalBuckets?.[0]?.feerate ?? body?.priorityBucket?.feerate;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new Error('Unexpected fee estimate from the network service.');
  }
  if (rate > 1_000_000) {
    throw new Error('The network fee rate is above the safety limit.');
  }
  const rounded = BigInt(Math.ceil(rate));
  return rounded < 1n ? 1n : rounded;
}

/**
 * Submit a signed transaction.
 *
 * @param network - Network to submit to
 * @param body - JSON text from `serializeForSubmit`
 * @returns The transaction id
 */
export async function submitTransaction(
  network: KaspaNetwork,
  body: string,
): Promise<string> {
  const response = await request(`${network.apiUrl}/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  let result: any;
  try {
    result = await response.json();
  } catch {
    result = undefined;
  }
  const transactionId = result?.transactionId;
  if (
    response.ok &&
    typeof transactionId === 'string' &&
    TX_ID_PATTERN.test(transactionId)
  ) {
    return transactionId;
  }
  const reason =
    typeof result?.error === 'string' && result.error.length > 0
      ? result.error.slice(0, 300)
      : 'no reason given';
  throw new Error(`The network rejected the transaction: ${reason}`);
}
