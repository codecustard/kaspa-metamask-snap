/* eslint-disable n/no-sync */
import { existsSync, readFileSync } from 'fs';
import { buildSchema, parse, validate } from 'graphql';
import { dirname, join } from 'path';

import { bytesToHex } from '../src/kaspa/bytes';
import {
  BALANCE_QUERY,
  COINS_QUERY,
  EXECUTE_MUTATION,
  GAS_QUERY,
  getBalance,
  getCoins,
  getGasInfo,
  submitTransaction,
} from '../src/sui/client';
import { SUI_NETWORKS } from '../src/sui/network';
import type { SignedTransfer } from '../src/sui/transaction';

// The network service is not trusted. These tests feed the client replies a
// faulty or hostile service could send and check they are refused.

const fetchMock = (global as any).fetch as jest.Mock;

const MAINNET = SUI_NETWORKS['sui-mainnet'];
const TESTNET = SUI_NETWORKS['sui-testnet'];
const ADDRESS = `0x${'ab'.repeat(32)}`;
const DIGEST = '3AUv5EN1jquLGgbeHFajYzREJnrWCC97rRGCz43Ueb9k';

/**
 * Queue one reply from the service.
 *
 * @param body - JSON body of the reply
 */
function reply(body: unknown): void {
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => body });
}

/**
 * Build a coin entry as the service lists it.
 *
 * @param seed - Number that makes the id unique
 * @param balance - Balance text
 * @param overrides - Fields to replace
 * @returns The entry
 */
function node(
  seed: number,
  balance: unknown = '1000',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    address: `0x${seed.toString(16).padStart(64, '0')}`,
    version: seed,
    digest: DIGEST,
    contents: { json: { id: 'x', balance } },
    ...overrides,
  };
}

const coinPage = (
  nodes: unknown,
  pageInfo: unknown = { hasNextPage: false, endCursor: null },
): unknown => ({ data: { address: { objects: { pageInfo, nodes } } } });

const lastRequest = (): { url: string; init: any; body: any } => {
  const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
  return { url: call[0], init: call[1], body: JSON.parse(call[1].body) };
};

/**
 * Find the service schema inside the installed SDK package.
 *
 * @returns Path of schema.graphql
 */
function findSchema(): string {
  let folder = __dirname;
  for (;;) {
    const candidate = join(
      folder,
      'node_modules/@mysten/sui/src/graphql/generated/schema.graphql',
    );
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(folder);
    if (parent === folder) {
      throw new Error('schema.graphql not found: is @mysten/sui installed?');
    }
    folder = parent;
  }
}

describe('Sui queries', () => {
  // The schema file ships with the official SDK and describes the public
  // GraphQL service. A query that names a field the service does not have
  // fails here instead of in a user's wallet.
  const schema = buildSchema(readFileSync(findSchema(), 'utf8'));

  it.each([
    ['balance', BALANCE_QUERY],
    ['coins', COINS_QUERY],
    ['gas', GAS_QUERY],
    ['execute', EXECUTE_MUTATION],
  ])('the %s operation is valid against the service schema', (_name, text) => {
    expect(validate(schema, parse(text))).toStrictEqual([]);
  });

  it('the schema check catches a field that does not exist', () => {
    const broken = GAS_QUERY.replace('referenceGasPrice', 'gasPriceNow');
    expect(validate(schema, parse(broken))).not.toStrictEqual([]);
  });
});

describe('Sui network client', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  describe('requests', () => {
    it('go to the chosen network, without credentials', async () => {
      reply({ data: { epoch: { epochId: 1, referenceGasPrice: '750' } } });
      await getGasInfo(MAINNET);
      expect(lastRequest().url).toBe('https://graphql.mainnet.sui.io/graphql');
      expect(lastRequest().init.credentials).toBe('omit');
      expect(lastRequest().init.method).toBe('POST');

      reply({ data: { epoch: { epochId: 1, referenceGasPrice: '750' } } });
      await getGasInfo(TESTNET);
      expect(lastRequest().url).toBe('https://graphql.testnet.sui.io/graphql');
    });

    it('report an unreachable service plainly', async () => {
      fetchMock.mockRejectedValueOnce(new Error('socket hang up'));
      await expect(getGasInfo(MAINNET)).rejects.toThrow(
        'Could not reach the Sui network service.',
      );
      fetchMock.mockResolvedValueOnce({
        ok: false,
        json: async () => {
          throw new Error('not json');
        },
      });
      await expect(getBalance(MAINNET, ADDRESS)).rejects.toThrow(
        'Could not reach the Sui network service.',
      );
    });

    it('refuse a reply with no data', async () => {
      reply({});
      await expect(getGasInfo(MAINNET)).rejects.toThrow('Unexpected reply');
      reply({ data: 'yes' });
      await expect(getGasInfo(MAINNET)).rejects.toThrow('Unexpected reply');
    });
  });

  describe('getBalance', () => {
    it('reads the total and the part held in coins', async () => {
      reply({
        data: {
          address: {
            balance: { totalBalance: '5000000000', coinBalance: '3000000000' },
          },
        },
      });
      expect(await getBalance(MAINNET, ADDRESS)).toStrictEqual({
        total: 5_000_000_000n,
        inCoins: 3_000_000_000n,
      });
      expect(lastRequest().body.variables).toStrictEqual({ owner: ADDRESS });
    });

    it('keeps full precision above 2^53', async () => {
      reply({
        data: {
          address: {
            balance: {
              totalBalance: '18446744073709551615',
              coinBalance: '18446744073709551615',
            },
          },
        },
      });
      expect((await getBalance(MAINNET, ADDRESS)).total).toBe(
        18446744073709551615n,
      );
    });

    it('is zero for an address the network has never seen', async () => {
      reply({ data: { address: null } });
      expect(await getBalance(MAINNET, ADDRESS)).toStrictEqual({
        total: 0n,
        inCoins: 0n,
      });
      reply({ data: { address: { balance: null } } });
      expect((await getBalance(MAINNET, ADDRESS)).total).toBe(0n);
    });

    it.each([
      ['a negative balance', { totalBalance: '-5', coinBalance: '0' }],
      ['a fractional balance', { totalBalance: '1.5', coinBalance: '0' }],
      ['an exponent', { totalBalance: '1e9', coinBalance: '0' }],
      ['more than 64 bits', { totalBalance: '18446744073709551616' }],
      ['a float', { totalBalance: 1.5, coinBalance: '0' }],
      ['more in coins than in total', { totalBalance: '1', coinBalance: '2' }],
    ])('refuses %s', async (_name, balance) => {
      reply({ data: { address: { balance } } });
      await expect(getBalance(MAINNET, ADDRESS)).rejects.toThrow('Unexpected');
    });

    it('fails when the service reports an error', async () => {
      reply({ errors: [{ message: 'boom' }], data: null });
      await expect(getBalance(MAINNET, ADDRESS)).rejects.toThrow(
        'could not read the balance',
      );
    });
  });

  describe('getCoins', () => {
    it('reads each coin’s id, version, digest and balance', async () => {
      reply(coinPage([node(1, '2500'), node(2, '18446744073709551615')]));
      const coins = await getCoins(MAINNET, ADDRESS);
      expect(coins).toHaveLength(2);
      expect(bytesToHex(coins[0]?.objectId as Uint8Array)).toBe(
        '1'.padStart(64, '0'),
      );
      expect(coins[0]?.version).toBe(1n);
      expect(coins[0]?.digest).toBe(DIGEST);
      expect(coins[0]?.balance).toBe(2500n);
      expect(coins[1]?.balance).toBe(18446744073709551615n);
      expect(lastRequest().body.variables).toStrictEqual({
        owner: ADDRESS,
        cursor: null,
      });
    });

    it('asks only for SUI coins', () => {
      expect(COINS_QUERY).toContain('"0x2::coin::Coin<0x2::sui::SUI>"');
    });

    it('follows pages', async () => {
      reply(coinPage([node(1)], { hasNextPage: true, endCursor: 'next-1' }));
      reply(coinPage([node(2)]));
      expect(await getCoins(MAINNET, ADDRESS)).toHaveLength(2);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(lastRequest().body.variables.cursor).toBe('next-1');
    });

    it('stops after a fixed number of pages, however long the service goes on', async () => {
      let seed = 0;
      fetchMock.mockImplementation(async () => ({
        ok: true,
        json: async () => {
          seed += 1;
          return coinPage([node(seed)], {
            hasNextPage: true,
            endCursor: `c${seed}`,
          });
        },
      }));
      expect(await getCoins(MAINNET, ADDRESS)).toHaveLength(20);
      expect(fetchMock).toHaveBeenCalledTimes(20);
    });

    it('is empty for an address the network has never seen', async () => {
      reply({ data: { address: null } });
      expect(await getCoins(MAINNET, ADDRESS)).toStrictEqual([]);
    });

    it.each([
      ['a short object id', node(1, '5', { address: '0x1' })],
      [
        'an uppercase object id',
        node(1, '5', { address: `0x${'AB'.repeat(32)}` }),
      ],
      ['an object id that is not text', node(1, '5', { address: 5 })],
      ['a digest that is not base58', node(1, '5', { digest: '0OIl' })],
      ['a digest of the wrong length', node(1, '5', { digest: 'abc' })],
      ['a missing digest', node(1, '5', { digest: null })],
      ['a negative version', node(1, '5', { version: -1 })],
      ['a fractional version', node(1, '5', { version: 1.5 })],
      ['a missing version', node(1, '5', { version: null })],
      ['a missing balance', node(1, undefined, { contents: { json: {} } })],
      ['a negative balance', node(1, '-1')],
      ['a balance with an exponent', node(1, '1e9')],
      ['a balance over 64 bits', node(1, '18446744073709551616')],
      ['an entry that is not an object', null],
    ])('refuses %s', async (_name, entry) => {
      reply(coinPage([entry]));
      await expect(getCoins(MAINNET, ADDRESS)).rejects.toThrow('Unexpected');
    });

    it('refuses the same coin listed twice, on one page or across pages', async () => {
      reply(coinPage([node(1), node(1)]));
      await expect(getCoins(MAINNET, ADDRESS)).rejects.toThrow(
        'Unexpected coin entry',
      );

      reply(coinPage([node(1)], { hasNextPage: true, endCursor: 'n' }));
      reply(coinPage([node(1)]));
      await expect(getCoins(MAINNET, ADDRESS)).rejects.toThrow(
        'Unexpected coin entry',
      );
    });

    it('refuses a list that is not a list, or an oversized page', async () => {
      reply(coinPage({}));
      await expect(getCoins(MAINNET, ADDRESS)).rejects.toThrow(
        'Unexpected coin list',
      );
      reply(coinPage(Array.from({ length: 51 }, (_, i) => node(i + 1))));
      await expect(getCoins(MAINNET, ADDRESS)).rejects.toThrow(
        'Unexpected coin list',
      );
    });

    it('fails when the service reports an error', async () => {
      reply({ errors: [{ message: 'boom' }] });
      await expect(getCoins(MAINNET, ADDRESS)).rejects.toThrow(
        'could not list your coins',
      );
    });
  });

  describe('getGasInfo', () => {
    it('reads the epoch and the gas price', async () => {
      reply({ data: { epoch: { epochId: 987, referenceGasPrice: '750' } } });
      expect(await getGasInfo(MAINNET)).toStrictEqual({
        epoch: 987n,
        gasPrice: 750n,
      });
    });

    it.each([
      ['no epoch', { epoch: null }],
      ['no gas price', { epoch: { epochId: 1, referenceGasPrice: null } }],
      ['a zero gas price', { epoch: { epochId: 1, referenceGasPrice: '0' } }],
      [
        'a negative gas price',
        { epoch: { epochId: 1, referenceGasPrice: '-7' } },
      ],
      [
        'a fractional gas price',
        { epoch: { epochId: 1, referenceGasPrice: '7.5' } },
      ],
      [
        'a negative epoch',
        { epoch: { epochId: -1, referenceGasPrice: '750' } },
      ],
      ['no epoch number', { epoch: { referenceGasPrice: '750' } }],
    ])('refuses %s', async (_name, data) => {
      reply({ data });
      await expect(getGasInfo(MAINNET)).rejects.toThrow(
        /Unexpected|could not report/u,
      );
    });
  });

  describe('submitTransaction', () => {
    const signed: SignedTransfer = {
      bytes: Uint8Array.of(1, 2, 3, 4),
      signature: Uint8Array.of(0, 9, 8),
      digest: DIGEST,
    };
    const effects = (overrides: Record<string, unknown> = {}): unknown => ({
      data: {
        executeTransaction: {
          effects: {
            status: 'SUCCESS',
            executionError: null,
            transaction: { digest: DIGEST },
            ...overrides,
          },
        },
      },
    });

    it('sends the bytes and the signature as base64 and returns the digest', async () => {
      reply(effects());
      expect(await submitTransaction(TESTNET, signed)).toBe(DIGEST);
      expect(lastRequest().url).toBe(TESTNET.apiUrl);
      expect(lastRequest().body.variables).toStrictEqual({
        transactionDataBcs: 'AQIDBA==',
        signatures: ['AAkI'],
      });
    });

    it('passes on the network’s reason when it rejects the transaction', async () => {
      reply({
        errors: [{ message: 'Object version unavailable' }],
        data: null,
      });
      await expect(submitTransaction(MAINNET, signed)).rejects.toThrow(
        'The network rejected the transaction: Object version unavailable',
      );
    });

    it('caps the length of a rejection reason', async () => {
      reply({ errors: [{ message: 'x'.repeat(5000) }] });
      const error: Error = await submitTransaction(MAINNET, signed).catch(
        (thrown) => thrown,
      );
      expect(error.message.length).toBeLessThan(400);
    });

    it('says so when the transaction ran but failed', async () => {
      reply(
        effects({
          status: 'FAILURE',
          executionError: { message: 'InsufficientGas' },
        }),
      );
      await expect(submitTransaction(MAINNET, signed)).rejects.toThrow(
        'ran but failed, and the network kept its fee: InsufficientGas',
      );
    });

    it.each([
      [
        'another transaction’s digest',
        effects({ transaction: { digest: 'x' } }),
      ],
      ['no digest', effects({ transaction: null })],
      ['no effects', { data: { executeTransaction: { effects: null } } }],
      ['an empty reply', { data: {} }],
    ])('does not believe a reply about %s', async (_name, body) => {
      reply(body);
      await expect(submitTransaction(MAINNET, signed)).rejects.toThrow(
        `Check the explorer for transaction ${DIGEST}`,
      );
    });

    it.each(['PENDING', 'success', undefined, true])(
      'does not report success for the status %p',
      async (status) => {
        reply(effects({ status }));
        await expect(submitTransaction(MAINNET, signed)).rejects.toThrow(
          `Check the explorer for transaction ${DIGEST}`,
        );
      },
    );
  });
});
