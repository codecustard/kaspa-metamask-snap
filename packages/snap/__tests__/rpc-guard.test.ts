/* eslint-disable @typescript-eslint/no-require-imports */
/* eslint-disable n/no-sync */
import { ed25519 } from '@noble/curves/ed25519';
import { schnorr } from '@noble/curves/secp256k1';
import { readFileSync } from 'fs';
import { join } from 'path';

import {
  AddressVersion,
  encodeAddress,
  schnorrScriptPublicKey,
} from '../src/kaspa/address';
import { hexToBytes } from '../src/kaspa/bytes';
import { onRpcRequest } from '../src/listeners/onRpcRequest';
import { parseAddress, publicKeyToAddress } from '../src/sui/address';
import type { SignedTransfer } from '../src/sui/transaction';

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

jest.mock('../src/kaspa/client', () => ({
  getUtxos: jest.fn(),
  getBalance: jest.fn(),
  getFeerate: jest.fn(),
  submitTransaction: jest.fn(),
}));

jest.mock('../src/kaspa/wallet', () => ({
  getKaspaAccount: jest.fn(),
  withKaspaPrivateKey: jest.fn(),
}));

jest.mock('../src/sui/client', () => ({
  getBalance: jest.fn(),
  getCoins: jest.fn(),
  getGasInfo: jest.fn(),
  submitTransaction: jest.fn(),
}));

jest.mock('../src/sui/wallet', () => ({
  getSuiAccount: jest.fn(),
  withSuiPrivateKey: jest.fn(),
}));

const kaspaClient = require('../src/kaspa/client');
const kaspaWallet = require('../src/kaspa/wallet');
const suiClient = require('../src/sui/client');
const suiWallet = require('../src/sui/wallet');
const mockClient = require('../src/util/client').client;
const mockGetWallet = require('../src/util/wallet').getWallet;

const snapRequest = (global as any).snap.request as jest.Mock;

const SITE = 'https://some-site.example';
const RECIPIENT = 'hoosat:qr9876543210fedcba9876543210fedcba98765432';

const KASPA_KEY = hexToBytes('11'.repeat(32));
const KASPA_PUBLIC_KEY = schnorr.getPublicKey(KASPA_KEY);
const KASPA_SCRIPT = schnorrScriptPublicKey(KASPA_PUBLIC_KEY);
const KASPA_RECIPIENT_KEY = schnorr.getPublicKey(hexToBytes('22'.repeat(32)));
const KASPA_RECIPIENT = encodeAddress(
  'kaspa',
  AddressVersion.PubKey,
  KASPA_RECIPIENT_KEY,
);
const KASPA_TESTNET_RECIPIENT = encodeAddress(
  'kaspatest',
  AddressVersion.PubKey,
  KASPA_RECIPIENT_KEY,
);

const SUI_KEY = hexToBytes('33'.repeat(32));
const SUI_PUBLIC_KEY = ed25519.getPublicKey(SUI_KEY);
const SUI_ADDRESS = publicKeyToAddress(SUI_PUBLIC_KEY);
const SUI_RECIPIENT = publicKeyToAddress(
  ed25519.getPublicKey(hexToBytes('44'.repeat(32))),
);

// Requests that are valid for each network, so that every method gets far
// enough to try to send if nothing stops it.
const VALID_REQUESTS = [
  { to: RECIPIENT, amount: '1', address: RECIPIENT },
  { to: KASPA_RECIPIENT, amount: '1' },
  { to: KASPA_TESTNET_RECIPIENT, amount: '1', network: 'kaspa-testnet-10' },
  { to: SUI_RECIPIENT, amount: '1' },
  { to: SUI_RECIPIENT, amount: '1', network: 'sui-testnet' },
];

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

    kaspaWallet.getKaspaAccount.mockImplementation(async (network: any) => ({
      address: encodeAddress(
        network.prefix,
        AddressVersion.PubKey,
        KASPA_PUBLIC_KEY,
      ),
      publicKey: KASPA_PUBLIC_KEY,
      script: KASPA_SCRIPT,
    }));
    kaspaWallet.withKaspaPrivateKey.mockImplementation(async (use: any) =>
      use(Uint8Array.from(KASPA_KEY)),
    );
    kaspaClient.getUtxos.mockImplementation(async () => [
      {
        outpoint: { transactionId: 'cd'.repeat(32), index: 0 },
        amount: 10_000_000_000n,
        scriptPublicKey: KASPA_SCRIPT,
        isCoinbase: false,
      },
    ]);
    kaspaClient.getFeerate.mockResolvedValue(1n);
    kaspaClient.getBalance.mockResolvedValue(10_000_000_000n);
    kaspaClient.submitTransaction.mockResolvedValue('ef'.repeat(32));

    suiWallet.getSuiAccount.mockImplementation(async () => ({
      address: SUI_ADDRESS,
      addressBytes: parseAddress(SUI_ADDRESS),
      publicKey: SUI_PUBLIC_KEY,
    }));
    suiWallet.withSuiPrivateKey.mockImplementation(async (use: any) =>
      use(Uint8Array.from(SUI_KEY)),
    );
    suiClient.getCoins.mockImplementation(async () => [
      {
        objectId: hexToBytes('cd'.repeat(32)),
        version: 42n,
        digest: '3AUv5EN1jquLGgbeHFajYzREJnrWCC97rRGCz43Ueb9k',
        balance: 100_000_000_000n,
      },
    ]);
    suiClient.getGasInfo.mockResolvedValue({ epoch: 500n, gasPrice: 750n });
    suiClient.getBalance.mockResolvedValue({
      total: 100_000_000_000n,
      inCoins: 100_000_000_000n,
    });
    suiClient.submitTransaction.mockImplementation(
      async (_network: unknown, signed: SignedTransfer) => signed.digest,
    );
  });

  it('finds the RPC methods in the handler', () => {
    expect(rpcMethods).toContain('sendTransaction');
    expect(rpcMethods).toContain('kaspa_sendTransaction');
    expect(rpcMethods).toContain('sui_sendTransaction');
    expect(rpcMethods.length).toBeGreaterThanOrEqual(11);
  });

  it.each(rpcMethods)(
    '%s never submits a transaction when the user approves nothing',
    async (method) => {
      // Any dialog the snap shows is declined.
      snapRequest.mockResolvedValue(false);

      for (const params of VALID_REQUESTS) {
        try {
          await call(method, params);
        } catch {
          // Rejecting is fine; sending is not.
        }
      }

      expect(mockClient.submitTransaction).not.toHaveBeenCalled();
      expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
      expect(suiClient.submitTransaction).not.toHaveBeenCalled();
      expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
    },
  );

  it('the guard requests really would send if approved', async () => {
    // Proves the test above is not passing only because its requests are
    // invalid: with approval, each send method submits.
    snapRequest.mockResolvedValue(true);

    await call('sendTransaction', VALID_REQUESTS[0]);
    expect(mockClient.submitTransaction).toHaveBeenCalledTimes(1);

    await call('kaspa_sendTransaction', VALID_REQUESTS[1]);
    await call('kaspa_sendTransaction', VALID_REQUESTS[2]);
    expect(kaspaClient.submitTransaction).toHaveBeenCalledTimes(2);

    await call('sui_sendTransaction', VALID_REQUESTS[3]);
    await call('sui_sendTransaction', VALID_REQUESTS[4]);
    expect(suiClient.submitTransaction).toHaveBeenCalledTimes(2);
  });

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
