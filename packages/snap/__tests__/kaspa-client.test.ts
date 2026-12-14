/* eslint-disable n/no-unsupported-features/node-builtins */
import {
  getBalance,
  getFeerate,
  getUtxos,
  submitTransaction,
} from '../src/kaspa/client';
import { KASPA_NETWORKS } from '../src/kaspa/network';

const network = KASPA_NETWORKS['kaspa-mainnet'];
const ADDRESS =
  'kaspa:qp0l70zd5x85ttwd6jv7g3s3a8llzj96d8dncn4zmhv4tlzx5k2jyqh70xmfj';
const TX_ID = 'ab'.repeat(32);
const SCRIPT = `20${'5f'.repeat(32)}ac`;

const fetchMock = global.fetch as jest.Mock;

const respond = (body: unknown, ok = true) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  fetchMock.mockResolvedValue({
    ok,
    json: async () => JSON.parse(text),
    text: async () => text,
  });
};

const entry = (overrides: Record<string, unknown> = {}) => ({
  address: ADDRESS,
  outpoint: { transactionId: TX_ID, index: 1 },
  utxoEntry: {
    amount: '11501593788',
    scriptPublicKey: { scriptPublicKey: SCRIPT },
    blockDaaScore: '18867232',
    isCoinbase: false,
  },
  ...overrides,
});

describe('Kaspa REST client', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  describe('getUtxos', () => {
    it('parses a valid coin list', async () => {
      respond([entry(), entry({ outpoint: { transactionId: TX_ID } })]);
      const utxos = await getUtxos(network, ADDRESS);

      expect(utxos).toHaveLength(2);
      expect(utxos[0]?.amount).toBe(11501593788n);
      expect(utxos[0]?.outpoint).toStrictEqual({
        transactionId: TX_ID,
        index: 1,
      });
      expect(utxos[0]?.isCoinbase).toBe(false);
      expect(utxos[1]?.outpoint.index).toBe(0);
      expect(fetchMock).toHaveBeenCalledWith(
        `https://api.kaspa.org/addresses/${encodeURIComponent(ADDRESS)}/utxos`,
        expect.objectContaining({ credentials: 'omit' }),
      );
    });

    it.each([
      ['a coin for another address', entry({ address: 'kaspa:other' })],
      [
        'a bad transaction id',
        entry({ outpoint: { transactionId: 'xyz', index: 0 } }),
      ],
      [
        'an uppercase transaction id',
        entry({ outpoint: { transactionId: 'AB'.repeat(32), index: 0 } }),
      ],
      [
        'a negative index',
        entry({ outpoint: { transactionId: TX_ID, index: -1 } }),
      ],
      [
        'a fractional index',
        entry({ outpoint: { transactionId: TX_ID, index: 1.5 } }),
      ],
      [
        'a non-hex script',
        entry({
          utxoEntry: {
            amount: '1',
            scriptPublicKey: { scriptPublicKey: 'zz' },
          },
        }),
      ],
      [
        'an empty script',
        entry({
          utxoEntry: { amount: '1', scriptPublicKey: { scriptPublicKey: '' } },
        }),
      ],
      [
        'a negative amount',
        entry({
          utxoEntry: {
            amount: '-5',
            scriptPublicKey: { scriptPublicKey: SCRIPT },
          },
        }),
      ],
      [
        'a decimal amount',
        entry({
          utxoEntry: {
            amount: '1.5',
            scriptPublicKey: { scriptPublicKey: SCRIPT },
          },
        }),
      ],
      [
        'an amount above 64 bits',
        entry({
          utxoEntry: {
            amount: '18446744073709551616',
            scriptPublicKey: { scriptPublicKey: SCRIPT },
          },
        }),
      ],
      [
        'an imprecise number amount',
        entry({
          utxoEntry: {
            amount: 2 ** 60,
            scriptPublicKey: { scriptPublicKey: SCRIPT },
          },
        }),
      ],
      ['a missing entry', null],
    ])('rejects %s', async (_label, bad) => {
      respond([entry(), bad]);
      await expect(getUtxos(network, ADDRESS)).rejects.toThrow(
        'network service',
      );
    });

    it('rejects a response that is not a list, is too long, or failed', async () => {
      respond({ utxos: [] });
      await expect(getUtxos(network, ADDRESS)).rejects.toThrow('coin list');

      respond(Array.from({ length: 5001 }, () => entry()));
      await expect(getUtxos(network, ADDRESS)).rejects.toThrow('coin list');

      respond([], false);
      await expect(getUtxos(network, ADDRESS)).rejects.toThrow(
        'could not list',
      );
    });

    it('reports a network failure plainly', async () => {
      fetchMock.mockRejectedValue(new TypeError('failed to fetch'));
      await expect(getUtxos(network, ADDRESS)).rejects.toThrow(
        'Could not reach the Kaspa network service',
      );
    });
  });

  describe('getBalance', () => {
    it('reads balances above 2^53 exactly', async () => {
      respond(`{"address":"${ADDRESS}","balance":9007199254740993}`);
      expect(await getBalance(network, ADDRESS)).toBe(9007199254740993n);
    });

    it('rejects a missing or malformed balance', async () => {
      respond({ address: ADDRESS });
      await expect(getBalance(network, ADDRESS)).rejects.toThrow('balance');
      respond({ balance: -5 });
      await expect(getBalance(network, ADDRESS)).rejects.toThrow('balance');
      respond({ balance: 1 }, false);
      await expect(getBalance(network, ADDRESS)).rejects.toThrow('balance');
    });
  });

  describe('getFeerate', () => {
    it('uses the normal bucket and rounds up', async () => {
      respond({
        priorityBucket: { feerate: 50 },
        normalBuckets: [{ feerate: 1.2 }, { feerate: 1 }],
        lowBuckets: [],
      });
      expect(await getFeerate(network)).toBe(2n);
    });

    it('falls back to the priority bucket', async () => {
      respond({ priorityBucket: { feerate: 3 }, normalBuckets: [] });
      expect(await getFeerate(network)).toBe(3n);
    });

    it.each([
      ['zero', { normalBuckets: [{ feerate: 0 }] }],
      ['negative', { normalBuckets: [{ feerate: -1 }] }],
      ['not a number', { normalBuckets: [{ feerate: '5' }] }],
      ['missing', {}],
      ['absurdly high', { normalBuckets: [{ feerate: 5_000_000 }] }],
    ])('rejects a %s fee rate', async (_label, body) => {
      respond(body);
      await expect(getFeerate(network)).rejects.toThrow('fee');
    });
  });

  describe('submitTransaction', () => {
    it('returns the transaction id', async () => {
      respond({ transactionId: TX_ID });
      expect(await submitTransaction(network, '{"transaction":{}}')).toBe(
        TX_ID,
      );
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.kaspa.org/transactions',
        expect.objectContaining({
          method: 'POST',
          body: '{"transaction":{}}',
          credentials: 'omit',
        }),
      );
    });

    it('surfaces the rejection reason', async () => {
      respond({ error: 'fee too low' }, false);
      await expect(submitTransaction(network, '{}')).rejects.toThrow(
        'The network rejected the transaction: fee too low',
      );
    });

    it('does not report success without a valid transaction id', async () => {
      respond({ transactionId: 'not-an-id' });
      await expect(submitTransaction(network, '{}')).rejects.toThrow(
        'rejected',
      );
      respond('not json');
      await expect(submitTransaction(network, '{}')).rejects.toThrow(
        'rejected',
      );
    });
  });

  it('talks to the testnet service for the testnet network', async () => {
    respond({ normalBuckets: [{ feerate: 1 }] });
    await getFeerate(KASPA_NETWORKS['kaspa-testnet-10']);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api-tn10.kaspa.org/info/fee-estimate',
    );
  });
});
