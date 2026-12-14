import { MAX_U64 } from './amount';
import { base58Decode } from './base58';
import { base64Encode } from './base64';
import type { SuiNetwork } from './network';
import type { Coin } from './plan';
import type { SignedTransfer } from './transaction';
import { hexToBytes } from '../kaspa/bytes';

// Thin client for Sui's public GraphQL service.
//
// The service is not trusted. Everything it returns is validated before
// use, and nothing it says can redirect a payment: the recipient and amount
// come from the user, the transaction is built locally, and the fee is
// capped by a gas budget the snap chooses. Wrong data only produces a
// transaction the network rejects.
//
// __tests__/sui-client.test.ts checks every query below against the
// service's published schema.

export const BALANCE_QUERY = `query suiBalance($owner: SuiAddress!) {
  address(address: $owner) {
    balance(coinType: "0x2::sui::SUI") {
      totalBalance
      coinBalance
    }
  }
}`;

export const COINS_QUERY = `query suiCoins($owner: SuiAddress!, $cursor: String) {
  address(address: $owner) {
    objects(
      first: 50
      after: $cursor
      filter: { type: "0x2::coin::Coin<0x2::sui::SUI>" }
    ) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        address
        version
        digest
        contents {
          json
        }
      }
    }
  }
}`;

export const GAS_QUERY = `query suiGas {
  epoch {
    epochId
    referenceGasPrice
  }
}`;

export const EXECUTE_MUTATION = `mutation suiExecute($transactionDataBcs: Base64!, $signatures: [Base64!]!) {
  executeTransaction(
    transactionDataBcs: $transactionDataBcs
    signatures: $signatures
  ) {
    effects {
      status
      executionError {
        message
      }
      transaction {
        digest
      }
    }
  }
}`;

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_COIN_PAGES = 20;

const DIGITS_PATTERN = /^\d{1,20}$/u;
const OBJECT_ID_PATTERN = /^0x[0-9a-f]{64}$/u;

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
 * Run one GraphQL operation, with a timeout and without credentials.
 *
 * @param network - Network to query
 * @param query - Operation text
 * @param variables - Operation variables
 * @returns The `data` object and the first error message, if any
 */
async function graphql(
  network: SuiNetwork,
  query: string,
  variables: Record<string, unknown>,
): Promise<{ data: any; error: string | undefined }> {
  const controller =
    typeof AbortController === 'function' ? new AbortController() : undefined;
  const timer = controller
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : undefined;
  let body: any;
  try {
    const response = await fetch(network.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      credentials: 'omit',
      ...(controller ? { signal: controller.signal } : {}),
    });
    body = await response.json();
  } catch {
    throw new Error('Could not reach the Sui network service.');
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }

  const first = Array.isArray(body?.errors) ? body.errors[0] : undefined;
  let error: string | undefined;
  if (first !== undefined) {
    error =
      typeof first?.message === 'string' && first.message.length > 0
        ? first.message.slice(0, 300)
        : 'no reason given';
  }
  if (error === undefined && (typeof body?.data !== 'object' || !body.data)) {
    throw new Error('Unexpected reply from the Sui network service.');
  }
  return { data: body?.data ?? null, error };
}

/**
 * Get the SUI balance of an address.
 *
 * @param network - Network to query
 * @param address - Address, already validated
 * @returns The total balance and the part held in coins, in MIST. The snap
 * can only send the part held in coins.
 */
export async function getBalance(
  network: SuiNetwork,
  address: string,
): Promise<{ total: bigint; inCoins: bigint }> {
  const { data, error } = await graphql(network, BALANCE_QUERY, {
    owner: address,
  });
  if (error !== undefined) {
    throw new Error('The Sui network service could not read the balance.');
  }
  // An address the network has never seen has no balance entry.
  const balance = data?.address?.balance;
  if (balance === undefined || balance === null) {
    return { total: 0n, inCoins: 0n };
  }
  const total = parseU64(balance.totalBalance ?? '0');
  const inCoins = parseU64(balance.coinBalance ?? '0');
  if (inCoins > total) {
    throw new Error('Unexpected balance from the network service.');
  }
  return { total, inCoins };
}

/**
 * List the SUI coins an address owns.
 *
 * @param network - Network to query
 * @param address - Address, already validated
 * @returns The coins, each with its id, version, digest and balance
 */
export async function getCoins(
  network: SuiNetwork,
  address: string,
): Promise<Coin[]> {
  const coins: Coin[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;

  for (let page = 0; page < MAX_COIN_PAGES; page++) {
    const { data, error } = await graphql(network, COINS_QUERY, {
      owner: address,
      cursor,
    });
    if (error !== undefined) {
      throw new Error('The Sui network service could not list your coins.');
    }
    const objects = data?.address?.objects;
    if (objects === undefined || objects === null) {
      break;
    }
    if (!Array.isArray(objects.nodes) || objects.nodes.length > 50) {
      throw new Error('Unexpected coin list from the network service.');
    }

    for (const node of objects.nodes) {
      const id = node?.address;
      const digest = node?.digest;
      if (
        typeof id !== 'string' ||
        !OBJECT_ID_PATTERN.test(id) ||
        seen.has(id) ||
        typeof digest !== 'string'
      ) {
        throw new Error('Unexpected coin entry from the network service.');
      }
      let digestLength: number;
      try {
        digestLength = base58Decode(digest).length;
      } catch {
        digestLength = 0;
      }
      if (digestLength !== 32) {
        throw new Error('Unexpected coin entry from the network service.');
      }
      seen.add(id);
      coins.push({
        objectId: hexToBytes(id.slice(2)),
        version: parseU64(node.version),
        digest,
        balance: parseU64(node?.contents?.json?.balance),
      });
    }

    const next = objects.pageInfo?.endCursor;
    if (objects.pageInfo?.hasNextPage !== true || typeof next !== 'string') {
      break;
    }
    cursor = next;
  }
  return coins;
}

/**
 * Get what a transaction needs from the network: the current epoch and the
 * reference gas price.
 *
 * @param network - Network to query
 * @returns Epoch number and gas price in MIST per unit
 */
export async function getGasInfo(
  network: SuiNetwork,
): Promise<{ epoch: bigint; gasPrice: bigint }> {
  const { data, error } = await graphql(network, GAS_QUERY, {});
  if (error !== undefined || !data?.epoch) {
    throw new Error('The Sui network service could not report the fee.');
  }
  const gasPrice = parseU64(data.epoch.referenceGasPrice);
  if (gasPrice < 1n) {
    throw new Error('Unexpected gas price from the network service.');
  }
  return { epoch: parseU64(data.epoch.epochId), gasPrice };
}

/**
 * Submit a signed transaction and wait for the network's verdict.
 *
 * @param network - Network to submit to
 * @param signed - Result of `signTransfer`
 * @returns The transaction digest
 * @throws If the network rejects the transaction or it fails when run
 */
export async function submitTransaction(
  network: SuiNetwork,
  signed: SignedTransfer,
): Promise<string> {
  const { data, error } = await graphql(network, EXECUTE_MUTATION, {
    transactionDataBcs: base64Encode(signed.bytes),
    signatures: [base64Encode(signed.signature)],
  });
  if (error !== undefined) {
    throw new Error(`The network rejected the transaction: ${error}`);
  }
  const effects = data?.executeTransaction?.effects;
  const unexpected = `Unexpected reply from the Sui network service. Check the explorer for transaction ${signed.digest} before sending again.`;
  // The digest is computed locally from the signed bytes. If the service
  // answers about some other transaction, its answer is not believed.
  if (effects?.transaction?.digest !== signed.digest) {
    throw new Error(unexpected);
  }
  if (effects.status === 'FAILURE') {
    const reason =
      typeof effects.executionError?.message === 'string' &&
      effects.executionError.message.length > 0
        ? effects.executionError.message.slice(0, 300)
        : 'no reason given';
    throw new Error(
      `The transaction ran but failed, and the network kept its fee: ${reason}`,
    );
  }
  if (effects.status !== 'SUCCESS') {
    throw new Error(unexpected);
  }
  return signed.digest;
}
