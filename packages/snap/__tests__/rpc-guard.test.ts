/* eslint-disable @typescript-eslint/no-require-imports */
/* eslint-disable n/no-sync */
import { readFileSync } from 'fs';
import { join } from 'path';

import { onRpcRequest } from '../src/listeners/onRpcRequest';

// Everything in onRpcRequest can be called by any website the user has
// connected to the snap. These tests fail if a website can move funds
// without the user approving a confirmation dialog first.

jest.mock('../src/util/client', () => ({
  client: {
    getBalance: jest.fn(),
    getUtxos: jest.fn(),
    submitTransaction: jest.fn(),
  },
}));

jest.mock('../src/util/wallet', () => ({
  getWallet: jest.fn(),
}));

const mockClient = require('../src/util/client').client;
const mockGetWallet = require('../src/util/wallet').getWallet;

const snapRequest = (global as any).snap.request as jest.Mock;

const SITE = 'https://some-site.example';
const RECIPIENT = 'hoosat:qr9876543210fedcba9876543210fedcba98765432';

const call = async (method: string, params?: unknown, origin = SITE) =>
  onRpcRequest({
    origin,
    request: { jsonrpc: '2.0', id: 1, method, params },
  } as any);

const dialogCalls = () =>
  snapRequest.mock.calls
    .map(([arg]) => arg)
    .filter((arg) => arg?.method === 'snap_dialog');

// Read the method names from the handler itself, so a method added later is
// covered without anyone remembering to list it here.
const handlerSource = readFileSync(
  join(__dirname, '../src/listeners/onRpcRequest.tsx'),
  'utf8',
);
const rpcMethods = [...handlerSource.matchAll(/case '([^']+)'/gu)].map(
  (match) => match[1] as string,
);

describe('dapp-facing RPC guard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    snapRequest.mockReset();

    mockGetWallet.mockResolvedValue({
      address: 'hoosat:qr1234567890abcdef1234567890abcdef12345678',
      privateKey: 'aa'.repeat(32),
    });
    mockClient.getBalance.mockResolvedValue({ balance: '500000000' });
    mockClient.getUtxos.mockResolvedValue({
      utxos: [
        {
          outpoint: { transactionId: 'tx1', index: 0 },
          utxoEntry: {
            amount: '500000000',
            scriptPublicKey: { addresses: ['test-address'] },
          },
        },
      ],
    });
    mockClient.submitTransaction.mockResolvedValue({
      transactionId: 'submitted-tx-id',
    });
  });

  it('finds the RPC methods in the handler', () => {
    expect(rpcMethods).toContain('sendTransaction');
    expect(rpcMethods.length).toBeGreaterThanOrEqual(5);
  });

  it.each(rpcMethods)(
    '%s never submits a transaction when the user approves nothing',
    async (method) => {
      // Any dialog the snap shows is declined.
      snapRequest.mockResolvedValue(false);

      try {
        await call(method, { to: RECIPIENT, amount: '1', address: RECIPIENT });
      } catch {
        // Rejecting is fine; sending is not.
      }

      expect(mockClient.submitTransaction).not.toHaveBeenCalled();
    },
  );

  describe('sendTransaction', () => {
    it('shows who is asking, the recipient and the amount, then sends on approval', async () => {
      snapRequest.mockResolvedValue(true);

      const result = (await call('sendTransaction', {
        to: RECIPIENT,
        amount: '1.5',
      })) as { success: boolean; txId?: string };

      const dialogs = dialogCalls();
      expect(dialogs).toHaveLength(1);
      expect(dialogs[0].params.type).toBe('confirmation');

      const shown = JSON.stringify(dialogs[0].params.content);
      expect(shown).toContain(SITE);
      expect(shown).toContain(RECIPIENT);
      expect(shown).toContain('1.5');

      expect(mockClient.submitTransaction).toHaveBeenCalledTimes(1);
      expect(result.success).toBe(true);
      expect(result.txId).toBe('submitted-tx-id');
    });

    it('asks before it touches the wallet or the network', async () => {
      snapRequest.mockResolvedValue(false);

      await expect(
        call('sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('User rejected the request.');

      expect(dialogCalls()).toHaveLength(1);
      expect(mockGetWallet).not.toHaveBeenCalled();
      expect(mockClient.getUtxos).not.toHaveBeenCalled();
      expect(mockClient.submitTransaction).not.toHaveBeenCalled();
    });

    it.each([
      ['no parameters', undefined],
      ['no recipient', { amount: '1' }],
      ['no amount', { to: RECIPIENT }],
      ['a recipient that is not a Hoosat address', { to: 'abc', amount: '1' }],
      ['a zero amount', { to: RECIPIENT, amount: '0' }],
      ['a negative amount', { to: RECIPIENT, amount: '-1' }],
      ['an amount that is not a number', { to: RECIPIENT, amount: '1e3' }],
      ['an amount given as a number', { to: RECIPIENT, amount: 1 }],
    ])('refuses %s without asking or sending', async (_label, params) => {
      snapRequest.mockResolvedValue(true);

      await expect(call('sendTransaction', params)).rejects.toThrow(
        'is required',
      );

      expect(dialogCalls()).toHaveLength(0);
      expect(mockClient.submitTransaction).not.toHaveBeenCalled();
    });
  });

  it.each(['clearWallet', 'testTxBuilder', 'debugBalance'])(
    'does not expose the %s debug method to websites',
    async (method) => {
      snapRequest.mockResolvedValue(true);

      await expect(call(method)).rejects.toThrow('Method not found');

      expect(snapRequest).not.toHaveBeenCalled();
      expect(mockClient.submitTransaction).not.toHaveBeenCalled();
    },
  );
});
