/* eslint-disable @typescript-eslint/no-require-imports */
import { ed25519 } from '@noble/curves/ed25519';

import { bytesToHex, hexToBytes } from '../src/kaspa/bytes';
import { onRpcRequest } from '../src/listeners/onRpcRequest';
import { parseAddress, publicKeyToAddress } from '../src/sui/address';
import { MIST_PER_SUI } from '../src/sui/amount';
import { gasBudgetFor } from '../src/sui/plan';
import type { SignedTransfer } from '../src/sui/transaction';
import { encodeTransfer, signingDigest } from '../src/sui/transaction';

// End-to-end tests of the Sui commands a website can call. The network
// service and the MetaMask seed are mocked; validation, planning, the
// confirmation dialog, encoding and signing are the real code.

// The Hoosat and Kaspa sides are loaded by the same handler; they are not
// exercised here.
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
const hoosatClient = require('../src/util/client').client;
const hoosatWallet = require('../src/util/wallet');

const snapRequest = (global as any).snap.request as jest.Mock;

const SITE = 'https://some-site.example';
const PRIVATE_KEY = hexToBytes('33'.repeat(32));
const PUBLIC_KEY = ed25519.getPublicKey(PRIVATE_KEY);
const OWN_ADDRESS = publicKeyToAddress(PUBLIC_KEY);
const RECIPIENT = publicKeyToAddress(
  ed25519.getPublicKey(hexToBytes('44'.repeat(32))),
);
const COIN_DIGEST = '3AUv5EN1jquLGgbeHFajYzREJnrWCC97rRGCz43Ueb9k';
const COIN_ID = hexToBytes('cd'.repeat(32));
const SUI = MIST_PER_SUI;
const GAS_PRICE = 750n;
const MAX_FEE = gasBudgetFor(GAS_PRICE);

const call = async (method: string, params?: unknown, origin = SITE) =>
  onRpcRequest({
    origin,
    request: { jsonrpc: '2.0', id: 1, method, params },
  } as any);

const dialogs = () =>
  snapRequest.mock.calls
    .map(([arg]) => arg)
    .filter((arg) => arg?.method === 'snap_dialog');

const submitted = (): SignedTransfer => {
  const { calls } = suiClient.submitTransaction.mock;
  expect(calls).toHaveLength(1);
  return calls[0][1];
};

describe('Sui website commands', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    snapRequest.mockReset();

    suiWallet.getSuiAccount.mockImplementation(async () => ({
      address: OWN_ADDRESS,
      addressBytes: parseAddress(OWN_ADDRESS),
      publicKey: PUBLIC_KEY,
    }));
    suiWallet.withSuiPrivateKey.mockImplementation(async (use: any) =>
      use(Uint8Array.from(PRIVATE_KEY)),
    );
    suiClient.getCoins.mockImplementation(async () => [
      {
        objectId: COIN_ID,
        version: 42n,
        digest: COIN_DIGEST,
        balance: 100n * SUI,
      },
    ]);
    suiClient.getGasInfo.mockResolvedValue({
      epoch: 500n,
      gasPrice: GAS_PRICE,
    });
    suiClient.getBalance.mockResolvedValue({
      total: 100n * SUI,
      inCoins: 100n * SUI,
    });
    suiClient.submitTransaction.mockImplementation(
      async (_network: unknown, signed: SignedTransfer) => signed.digest,
    );
  });

  describe('sui_getAddress and sui_getBalance', () => {
    it('default to mainnet', async () => {
      expect(await call('sui_getAddress')).toStrictEqual({
        address: OWN_ADDRESS,
        network: 'sui-mainnet',
      });
      expect(await call('sui_getBalance')).toStrictEqual({
        address: OWN_ADDRESS,
        network: 'sui-mainnet',
        balance: '100',
        balanceMist: '100000000000',
      });
      expect(suiClient.getBalance.mock.calls[0][0].id).toBe('sui-mainnet');
    });

    it('use the testnet when asked', async () => {
      await call('sui_getBalance', { network: 'sui-testnet' });
      expect(suiClient.getBalance.mock.calls[0][0].id).toBe('sui-testnet');
      expect(suiClient.getBalance.mock.calls[0][0].apiUrl).toContain('testnet');
    });

    it('reject an unknown network instead of falling back', async () => {
      for (const network of ['sui', 'mainnet', 'kaspa-mainnet', 5, {}, '']) {
        await expect(call('sui_getAddress', { network })).rejects.toThrow(
          'Unknown Sui network.',
        );
        await expect(call('sui_getBalance', { network })).rejects.toThrow(
          'Unknown Sui network.',
        );
      }
      expect(suiClient.getBalance).not.toHaveBeenCalled();
    });

    it('show no dialog and use no private key', async () => {
      await call('sui_getAddress');
      await call('sui_getBalance');
      expect(dialogs()).toHaveLength(0);
      expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
    });
  });

  describe('sui_sendTransaction', () => {
    it('shows the site, network, recipient, amount and fee limit, then sends exactly that', async () => {
      snapRequest.mockResolvedValue(true);

      const result = (await call('sui_sendTransaction', {
        to: RECIPIENT,
        amount: '1.5',
      })) as { success: boolean; digest: string; network: string };

      expect(dialogs()).toHaveLength(1);
      expect(dialogs()[0].params.type).toBe('confirmation');
      const shown = JSON.stringify(dialogs()[0].params.content);
      expect(shown).toContain(SITE);
      expect(shown).toContain('Sui Mainnet');
      expect(shown).toContain(RECIPIENT);
      expect(shown).toContain('1.5');
      expect(shown).toContain('at most');
      expect(shown).toContain('0.00675');
      expect(shown).toContain('1.50675');

      // What was signed is the one fixed transfer shape, with the shown
      // recipient, amount and fee limit.
      const signed = submitted();
      const expected = encodeTransfer({
        sender: parseAddress(OWN_ADDRESS),
        recipient: parseAddress(RECIPIENT),
        amount: (3n * SUI) / 2n,
        payment: [{ objectId: COIN_ID, version: 42n, digest: COIN_DIGEST }],
        gasPrice: GAS_PRICE,
        gasBudget: MAX_FEE,
        expirationEpoch: 501n,
      });
      expect(bytesToHex(signed.bytes)).toBe(bytesToHex(expected));

      // The signature is this wallet's, over exactly those bytes.
      expect(signed.signature).toHaveLength(97);
      expect(signed.signature[0]).toBe(0);
      expect(bytesToHex(signed.signature.slice(65))).toBe(
        bytesToHex(PUBLIC_KEY),
      );
      expect(
        ed25519.verify(
          signed.signature.slice(1, 65),
          signingDigest(expected),
          PUBLIC_KEY,
        ),
      ).toBe(true);

      expect(suiClient.submitTransaction.mock.calls[0][0].id).toBe(
        'sui-mainnet',
      );
      expect(result).toStrictEqual({
        success: true,
        digest: signed.digest,
        network: 'sui-mainnet',
      });
    });

    it('never touches the Hoosat or Kaspa wallets or networks', async () => {
      snapRequest.mockResolvedValue(true);
      await call('sui_sendTransaction', { to: RECIPIENT, amount: '1' });
      expect(hoosatWallet.getWallet).not.toHaveBeenCalled();
      expect(hoosatClient.submitTransaction).not.toHaveBeenCalled();
      expect(kaspaWallet.withKaspaPrivateKey).not.toHaveBeenCalled();
      expect(kaspaWallet.getKaspaAccount).not.toHaveBeenCalled();
      expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    });

    it('does not sign or submit when the user declines', async () => {
      snapRequest.mockResolvedValue(false);
      await expect(
        call('sui_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('User rejected the request.');
      expect(dialogs()).toHaveLength(1);
      expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
      expect(suiClient.submitTransaction).not.toHaveBeenCalled();
    });

    it.each([null, undefined, 'yes', 1, {}])(
      'treats the dialog answer %p as a decline',
      async (answer) => {
        snapRequest.mockResolvedValue(answer);
        await expect(
          call('sui_sendTransaction', { to: RECIPIENT, amount: '1' }),
        ).rejects.toThrow('User rejected the request.');
        expect(suiClient.submitTransaction).not.toHaveBeenCalled();
      },
    );

    it('names the testnet on the dialog and submits there', async () => {
      snapRequest.mockResolvedValue(true);
      const result = (await call('sui_sendTransaction', {
        to: RECIPIENT,
        amount: '2',
        network: 'sui-testnet',
      })) as { network: string };
      const shown = JSON.stringify(dialogs()[0].params.content);
      expect(shown).toContain('Sui Testnet');
      expect(shown).not.toContain('Sui Mainnet');
      expect(suiClient.getCoins.mock.calls[0][0].id).toBe('sui-testnet');
      expect(suiClient.getGasInfo.mock.calls[0][0].id).toBe('sui-testnet');
      expect(suiClient.submitTransaction.mock.calls[0][0].id).toBe(
        'sui-testnet',
      );
      expect(result.network).toBe('sui-testnet');
    });

    it('shows and signs the lowercase form of an uppercase address', async () => {
      snapRequest.mockResolvedValue(true);
      await call('sui_sendTransaction', {
        to: `0x${RECIPIENT.slice(2).toUpperCase()}`,
        amount: '1',
      });
      expect(JSON.stringify(dialogs()[0].params.content)).toContain(RECIPIENT);
      expect(bytesToHex(submitted().bytes)).toContain(RECIPIENT.slice(2));
    });

    it.each([
      ['no parameters', undefined, 'recipient address is required'],
      ['no recipient', { amount: '1' }, 'recipient address is required'],
      ['no amount', { to: RECIPIENT }, 'plain number'],
      ['a short address', { to: '0x2', amount: '1' }, 'Not a Sui address'],
      [
        'a Kaspa address',
        {
          to: 'kaspa:qz7ulu4c25dh7fzec9zjyrmlhnkzrg4wmf89q7gzr3gfrsj3uz6xjellj43pf',
          amount: '1',
        },
        'Not a Sui address',
      ],
      [
        'a system address',
        { to: `0x${'0'.repeat(63)}5`, amount: '1' },
        'reserved by the Sui system',
      ],
      ['a zero amount', { to: RECIPIENT, amount: '0' }, 'greater than zero'],
      ['a negative amount', { to: RECIPIENT, amount: '-1' }, 'plain number'],
      ['an exponent amount', { to: RECIPIENT, amount: '1e3' }, 'plain number'],
      [
        'an amount given as a number',
        { to: RECIPIENT, amount: 1 },
        'plain number',
      ],
      [
        'too many decimals',
        { to: RECIPIENT, amount: '0.0000000001' },
        'plain number',
      ],
      [
        'an unknown network',
        { to: RECIPIENT, amount: '1', network: 'sui-devnet' },
        'Unknown Sui network',
      ],
    ])(
      'refuses %s without asking or sending',
      async (_label, params, message) => {
        snapRequest.mockResolvedValue(true);
        await expect(call('sui_sendTransaction', params)).rejects.toThrow(
          message,
        );
        expect(dialogs()).toHaveLength(0);
        expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
        expect(suiClient.submitTransaction).not.toHaveBeenCalled();
      },
    );

    it('refuses when the network service reports an absurd gas price', async () => {
      snapRequest.mockResolvedValue(true);
      suiClient.getGasInfo.mockResolvedValue({
        epoch: 500n,
        gasPrice: 1_000_000_000n,
      });
      await expect(
        call('sui_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('above the safety limit');
      expect(dialogs()).toHaveLength(0);
      expect(suiClient.submitTransaction).not.toHaveBeenCalled();
    });

    it('refuses, without asking, a send the wallet cannot pay for', async () => {
      snapRequest.mockResolvedValue(true);
      await expect(
        call('sui_sendTransaction', { to: RECIPIENT, amount: '100' }),
      ).rejects.toThrow('Not enough SUI');
      expect(dialogs()).toHaveLength(0);
      expect(suiClient.submitTransaction).not.toHaveBeenCalled();
    });

    it('passes the network’s rejection back to the site', async () => {
      snapRequest.mockResolvedValue(true);
      suiClient.submitTransaction.mockRejectedValue(
        new Error('The network rejected the transaction: object is locked'),
      );
      await expect(
        call('sui_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('object is locked');
    });
  });
});
