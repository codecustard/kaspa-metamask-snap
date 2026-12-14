/* eslint-disable @typescript-eslint/no-require-imports */
import { schnorr } from '@noble/curves/secp256k1';

import {
  AddressVersion,
  encodeAddress,
  schnorrScriptPublicKey,
} from '../src/kaspa/address';
import { bytesToHex, hexToBytes } from '../src/kaspa/bytes';
import type { Transaction } from '../src/kaspa/transaction';
import {
  SUBNETWORK_ID_NATIVE,
  calcSchnorrSignatureHash,
} from '../src/kaspa/transaction';
import { onRpcRequest } from '../src/listeners/onRpcRequest';

// End-to-end tests of the Kaspa commands a website can call. The network
// service and the MetaMask seed are mocked; validation, planning, the
// confirmation dialog, signing and serialization are the real code.

// The Hoosat side is loaded by the same handler; it is not exercised here.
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

const kaspaClient = require('../src/kaspa/client');
const kaspaWallet = require('../src/kaspa/wallet');
const hoosatClient = require('../src/util/client').client;
const hoosatWallet = require('../src/util/wallet');

const snapRequest = (global as any).snap.request as jest.Mock;

const SITE = 'https://some-site.example';
const PRIVATE_KEY = hexToBytes('11'.repeat(32));
const PUBLIC_KEY = schnorr.getPublicKey(PRIVATE_KEY);
const OWN_SCRIPT = schnorrScriptPublicKey(PUBLIC_KEY);
const RECIPIENT_KEY = schnorr.getPublicKey(hexToBytes('22'.repeat(32)));
const RECIPIENT = encodeAddress('kaspa', AddressVersion.PubKey, RECIPIENT_KEY);
const RECIPIENT_TESTNET = encodeAddress(
  'kaspatest',
  AddressVersion.PubKey,
  RECIPIENT_KEY,
);
const UTXO_TX_ID = 'cd'.repeat(32);
const SUBMITTED_ID = 'ef'.repeat(32);
const KAS = 100_000_000n;

const call = async (method: string, params?: unknown, origin = SITE) =>
  onRpcRequest({
    origin,
    request: { jsonrpc: '2.0', id: 1, method, params },
  } as any);

const dialogs = () =>
  snapRequest.mock.calls
    .map(([arg]) => arg)
    .filter((arg) => arg?.method === 'snap_dialog');

describe('Kaspa website commands', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    snapRequest.mockReset();

    kaspaWallet.getKaspaAccount.mockImplementation(async (network: any) => ({
      address: encodeAddress(network.prefix, AddressVersion.PubKey, PUBLIC_KEY),
      publicKey: PUBLIC_KEY,
      script: OWN_SCRIPT,
    }));
    kaspaWallet.withKaspaPrivateKey.mockImplementation(async (use: any) =>
      use(Uint8Array.from(PRIVATE_KEY)),
    );
    kaspaClient.getUtxos.mockImplementation(async () => [
      {
        outpoint: { transactionId: UTXO_TX_ID, index: 0 },
        amount: 100n * KAS,
        scriptPublicKey: OWN_SCRIPT,
        isCoinbase: false,
      },
    ]);
    kaspaClient.getFeerate.mockResolvedValue(1n);
    kaspaClient.getBalance.mockResolvedValue(100n * KAS);
    kaspaClient.submitTransaction.mockResolvedValue(SUBMITTED_ID);
  });

  describe('kaspa_getAddress and kaspa_getBalance', () => {
    it('default to mainnet', async () => {
      const address = (await call('kaspa_getAddress')) as any;
      expect(address.network).toBe('kaspa-mainnet');
      expect(address.address.startsWith('kaspa:')).toBe(true);

      const balance = (await call('kaspa_getBalance')) as any;
      expect(balance).toStrictEqual({
        address: address.address,
        network: 'kaspa-mainnet',
        balance: '100',
        balanceSompi: '10000000000',
      });
    });

    it('use the testnet when asked', async () => {
      const result = (await call('kaspa_getAddress', {
        network: 'kaspa-testnet-10',
      })) as any;
      expect(result.address.startsWith('kaspatest:')).toBe(true);
    });

    it('reject an unknown network instead of falling back', async () => {
      await expect(
        call('kaspa_getAddress', { network: 'kaspa-mainet' }),
      ).rejects.toThrow('Unknown Kaspa network');
      await expect(
        call('kaspa_getBalance', { network: 'toString' }),
      ).rejects.toThrow('Unknown Kaspa network');
    });
  });

  describe('kaspa_sendTransaction', () => {
    it('shows the site, network, recipient, amount and exact fee, then sends exactly that', async () => {
      snapRequest.mockResolvedValue(true);

      const result = (await call('kaspa_sendTransaction', {
        to: RECIPIENT,
        amount: '12.5',
      })) as any;

      expect(result).toStrictEqual({
        success: true,
        txId: SUBMITTED_ID,
        network: 'kaspa-mainnet',
      });

      // One confirmation dialog, before anything was submitted.
      expect(dialogs()).toHaveLength(1);
      expect(dialogs()[0].params.type).toBe('confirmation');
      expect(kaspaClient.submitTransaction).toHaveBeenCalledTimes(1);

      // What was submitted.
      const [network, body] = kaspaClient.submitTransaction.mock.calls[0];
      expect(network.id).toBe('kaspa-mainnet');
      const submitted = JSON.parse(body);
      expect(submitted.allowOrphan).toBe(false);
      const { inputs, outputs } = submitted.transaction;
      expect(inputs).toHaveLength(1);
      expect(outputs).toHaveLength(2);
      expect(outputs[0]).toStrictEqual({
        amount: 1_250_000_000,
        scriptPublicKey: {
          version: 0,
          scriptPublicKey: bytesToHex(
            schnorrScriptPublicKey(RECIPIENT_KEY).script,
          ),
        },
      });
      expect(outputs[1].scriptPublicKey.scriptPublicKey).toBe(
        bytesToHex(OWN_SCRIPT.script),
      );

      // The fee paid is inputs minus outputs, and it is the fee shown.
      const fee =
        100n * KAS - BigInt(outputs[0].amount) - BigInt(outputs[1].amount);
      expect(fee).toBeGreaterThan(0n);
      const shown = JSON.stringify(dialogs()[0].params.content);
      expect(shown).toContain(SITE);
      expect(shown).toContain('Kaspa Mainnet');
      expect(shown).toContain(RECIPIENT);
      expect(shown).toContain('12.5');
      expect(shown).toContain(
        `0.${fee.toString().padStart(8, '0')}`.replace(/0+$/u, ''),
      );

      // The signature on the wire is valid for exactly this transaction.
      const rebuilt: Transaction = {
        version: 0,
        inputs: inputs.map((input: any) => ({
          previousOutpoint: input.previousOutpoint,
          signatureScript: new Uint8Array(0),
          sequence: BigInt(input.sequence),
          sigOpCount: input.sigOpCount,
          utxo: { amount: 100n * KAS, scriptPublicKey: OWN_SCRIPT },
        })),
        outputs: outputs.map((output: any) => ({
          amount: BigInt(output.amount),
          scriptPublicKey: {
            version: output.scriptPublicKey.version,
            script: hexToBytes(output.scriptPublicKey.scriptPublicKey),
          },
        })),
        lockTime: 0n,
        subnetworkId: SUBNETWORK_ID_NATIVE,
        gas: 0n,
        payload: new Uint8Array(0),
      };
      const signatureScript = hexToBytes(inputs[0].signatureScript);
      expect(signatureScript).toHaveLength(66);
      expect(
        schnorr.verify(
          signatureScript.slice(1, 65),
          calcSchnorrSignatureHash(rebuilt, 0),
          PUBLIC_KEY,
        ),
      ).toBe(true);
    });

    it('never touches the Hoosat wallet or network', async () => {
      snapRequest.mockResolvedValue(true);
      await call('kaspa_sendTransaction', { to: RECIPIENT, amount: '1' });
      expect(hoosatClient.submitTransaction).not.toHaveBeenCalled();
      expect(hoosatClient.getUtxos).not.toHaveBeenCalled();
      expect(hoosatWallet.getWallet).not.toHaveBeenCalled();
    });

    it('does not sign or submit when the user declines', async () => {
      snapRequest.mockResolvedValue(false);

      await expect(
        call('kaspa_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('User rejected the request.');

      expect(dialogs()).toHaveLength(1);
      expect(kaspaWallet.withKaspaPrivateKey).not.toHaveBeenCalled();
      expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    });

    it('sends on the testnet only to testnet addresses, and says so', async () => {
      snapRequest.mockResolvedValue(true);
      await call('kaspa_sendTransaction', {
        to: RECIPIENT_TESTNET,
        amount: '1',
        network: 'kaspa-testnet-10',
      });
      expect(kaspaClient.submitTransaction.mock.calls[0][0].id).toBe(
        'kaspa-testnet-10',
      );
      expect(JSON.stringify(dialogs()[0].params.content)).toContain(
        'Kaspa Testnet 10',
      );
    });

    it.each([
      ['no parameters', undefined, 'recipient'],
      ['no recipient', { amount: '1' }, 'recipient'],
      ['no amount', { to: RECIPIENT }, 'Amount'],
      [
        'a Hoosat address',
        {
          to: 'hoosat:qr9876543210fedcba9876543210fedcba98765432',
          amount: '1',
        },
        'address',
      ],
      [
        'a testnet address on mainnet',
        { to: RECIPIENT_TESTNET, amount: '1' },
        'address',
      ],
      [
        'a mainnet address on testnet',
        { to: RECIPIENT, amount: '1', network: 'kaspa-testnet-10' },
        'address',
      ],
      [
        'an address with a typo',
        { to: `${RECIPIENT.slice(0, -1)}q`, amount: '1' },
        'address',
      ],
      ['a zero amount', { to: RECIPIENT, amount: '0' }, 'greater than zero'],
      ['a negative amount', { to: RECIPIENT, amount: '-1' }, 'Amount'],
      [
        'an amount in scientific notation',
        { to: RECIPIENT, amount: '1e3' },
        'Amount',
      ],
      ['an amount given as a number', { to: RECIPIENT, amount: 1 }, 'Amount'],
      [
        'more than the balance',
        { to: RECIPIENT, amount: '500' },
        'Not enough funds',
      ],
      [
        'an unknown network',
        { to: RECIPIENT, amount: '1', network: 'nope' },
        'Unknown Kaspa network',
      ],
    ])(
      'refuses %s without asking, signing or sending',
      async (_label, params, message) => {
        snapRequest.mockResolvedValue(true);

        await expect(call('kaspa_sendTransaction', params)).rejects.toThrow(
          message,
        );

        expect(dialogs()).toHaveLength(0);
        expect(kaspaWallet.withKaspaPrivateKey).not.toHaveBeenCalled();
        expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
      },
    );

    it('refuses when the network service reports an absurd fee rate', async () => {
      snapRequest.mockResolvedValue(true);
      kaspaClient.getFeerate.mockResolvedValue(1_000_000n);

      await expect(
        call('kaspa_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('above the safety limit');
      expect(dialogs()).toHaveLength(0);
      expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    });

    it('never spends coins the service lists that are not this wallet’s', async () => {
      snapRequest.mockResolvedValue(true);
      kaspaClient.getUtxos.mockResolvedValue([
        {
          outpoint: { transactionId: UTXO_TX_ID, index: 0 },
          amount: 100n * KAS,
          scriptPublicKey: schnorrScriptPublicKey(RECIPIENT_KEY),
          isCoinbase: false,
        },
      ]);

      await expect(
        call('kaspa_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('Not enough funds');
      expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    });

    it('passes the network’s rejection back to the site', async () => {
      snapRequest.mockResolvedValue(true);
      kaspaClient.submitTransaction.mockRejectedValue(
        new Error('The network rejected the transaction: fee too low'),
      );
      await expect(
        call('kaspa_sendTransaction', { to: RECIPIENT, amount: '1' }),
      ).rejects.toThrow('fee too low');
    });
  });
});
