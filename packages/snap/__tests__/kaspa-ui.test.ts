/* eslint-disable @typescript-eslint/no-require-imports */
import { UserInputEventType } from '@metamask/snaps-sdk';
import { schnorr } from '@noble/curves/secp256k1';

import {
  AddressVersion,
  encodeAddress,
  schnorrScriptPublicKey,
} from '../src/kaspa/address';
import { hexToBytes } from '../src/kaspa/bytes';
import { onUserInput } from '../src/listeners/onUserInput';
import { home } from '../src/ui/home';

// Tests of the Kaspa screens inside the snap: what they show, and that a
// send only goes out after a review whose fee still holds.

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

const PRIVATE_KEY = hexToBytes('11'.repeat(32));
const PUBLIC_KEY = schnorr.getPublicKey(PRIVATE_KEY);
const OWN_SCRIPT = schnorrScriptPublicKey(PUBLIC_KEY);
const OWN_ADDRESS = encodeAddress('kaspa', AddressVersion.PubKey, PUBLIC_KEY);
const RECIPIENT = encodeAddress(
  'kaspa',
  AddressVersion.PubKey,
  schnorr.getPublicKey(hexToBytes('22'.repeat(32))),
);
const SUBMITTED_ID = 'ef'.repeat(32);
const KAS = 100_000_000n;
const ID = 'interface-1';

let interfaceState: Record<string, unknown> = {};

const press = async (
  name: string,
  context: Record<string, unknown> | null = null,
) =>
  onUserInput({
    id: ID,
    event: { type: UserInputEventType.ButtonClickEvent, name },
    context,
  } as any);

const updates = () =>
  snapRequest.mock.calls
    .map(([arg]) => arg)
    .filter((arg) => arg?.method === 'snap_updateInterface');

const lastUpdate = () => {
  const all = updates();
  const last = all[all.length - 1];
  if (!last) {
    throw new Error('the interface was not updated');
  }
  return { text: JSON.stringify(last.params.ui), context: last.params.context };
};

describe('Kaspa screens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    interfaceState = {};
    snapRequest.mockReset();
    snapRequest.mockImplementation(async ({ method }) =>
      method === 'snap_getInterfaceState' ? interfaceState : null,
    );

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
        outpoint: { transactionId: 'cd'.repeat(32), index: 0 },
        amount: 100n * KAS,
        scriptPublicKey: OWN_SCRIPT,
        isCoinbase: false,
      },
    ]);
    kaspaClient.getFeerate.mockResolvedValue(1n);
    kaspaClient.getBalance.mockResolvedValue(100n * KAS);
    kaspaClient.submitTransaction.mockResolvedValue(SUBMITTED_ID);
  });

  it('is reachable from the Hoosat home screen', () => {
    const text = JSON.stringify(
      home({ balance: '1', address: 'hoosat:qr1234', transactions: [] }),
    );
    expect(text).toContain('"name":"kaspaHome"');
  });

  it('shows the Kaspa wallet without touching the Hoosat wallet', async () => {
    await press('kaspaHome');

    const { text, context } = lastUpdate();
    expect(context).toStrictEqual({ kaspaNetwork: 'kaspa-mainnet' });
    expect(text).toContain('Kaspa Mainnet');
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain('"100"');
    expect(text).toContain('https://explorer.kaspa.org/addresses/');
    expect(text).not.toContain('no value');

    expect(hoosatWallet.getWallet).not.toHaveBeenCalled();
    expect(hoosatClient.getBalance).not.toHaveBeenCalled();
    expect(snapRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: 'snap_manageState' }),
    );
  });

  it('switches to the testnet and labels it', async () => {
    await press('kaspaUseTestnet', { kaspaNetwork: 'kaspa-mainnet' });

    const { text, context } = lastUpdate();
    expect(context).toStrictEqual({ kaspaNetwork: 'kaspa-testnet-10' });
    expect(text).toContain('Kaspa Testnet 10');
    expect(text).toContain('kaspatest:');
    expect(text).toContain('no value');
    expect(kaspaClient.getBalance.mock.calls[0][0].id).toBe('kaspa-testnet-10');
  });

  it('still shows the address when the balance cannot be read', async () => {
    kaspaClient.getBalance.mockRejectedValue(new Error('offline'));
    await press('kaspaHome');
    const { text } = lastUpdate();
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain('unavailable');
  });

  it('ignores typing in Kaspa fields', async () => {
    await onUserInput({
      id: ID,
      event: {
        type: UserInputEventType.InputChangeEvent,
        name: 'kaspaRecipient',
        value: 'kaspa:q',
      },
      context: null,
    } as any);
    expect(snapRequest).not.toHaveBeenCalled();
  });

  it('reviews a send with the exact fee and does not send yet', async () => {
    interfaceState = { kaspaRecipient: ` ${RECIPIENT} `, kaspaAmount: '12.5' };
    await press('kaspaSendReview', { kaspaNetwork: 'kaspa-mainnet' });

    const { text, context } = lastUpdate();
    expect(text).toContain('Review transaction');
    expect(text).toContain(RECIPIENT);
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain('12.5');
    expect(context.kaspaNetwork).toBe('kaspa-mainnet');
    expect(context.kaspaRecipient).toBe(RECIPIENT);
    expect(context.kaspaAmount).toBe('12.5');
    expect(BigInt(context.kaspaFeeSompi)).toBeGreaterThan(0n);

    expect(kaspaWallet.withKaspaPrivateKey).not.toHaveBeenCalled();
    expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('sends after confirmation when the reviewed fee still holds', async () => {
    interfaceState = { kaspaRecipient: RECIPIENT, kaspaAmount: '12.5' };
    await press('kaspaSendReview', { kaspaNetwork: 'kaspa-mainnet' });
    const reviewed = lastUpdate().context;

    await press('kaspaSendConfirm', reviewed);

    expect(kaspaClient.submitTransaction).toHaveBeenCalledTimes(1);
    const submitted = JSON.parse(
      kaspaClient.submitTransaction.mock.calls[0][1],
    );
    expect(submitted.transaction.outputs[0].amount).toBe(1_250_000_000);
    const { text } = lastUpdate();
    expect(text).toContain('Transaction sent');
    expect(text).toContain(SUBMITTED_ID);
    expect(hoosatClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('asks for another review, and does not send, if the fee changed', async () => {
    interfaceState = { kaspaRecipient: RECIPIENT, kaspaAmount: '12.5' };
    await press('kaspaSendReview', { kaspaNetwork: 'kaspa-mainnet' });
    const reviewed = lastUpdate().context;

    kaspaClient.getFeerate.mockResolvedValue(3n);
    await press('kaspaSendConfirm', reviewed);

    expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    const { text, context } = lastUpdate();
    expect(text).toContain('The network fee changed');
    expect(context.kaspaFeeSompi).not.toBe(reviewed.kaspaFeeSompi);
  });

  it('does not send on a confirm that did not come from a review', async () => {
    await press('kaspaSendConfirm', { kaspaNetwork: 'kaspa-mainnet' });
    await press('kaspaSendConfirm', null);
    await press('kaspaSendConfirm', {
      kaspaNetwork: 'kaspa-mainnet',
      kaspaRecipient: RECIPIENT,
      kaspaAmount: '1',
    });

    expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    expect(lastUpdate().text).toContain('Review the transaction first');
  });

  it.each([
    [
      'a Hoosat address',
      'hoosat:qr9876543210fedcba9876543210fedcba98765432',
      '1',
      'address',
    ],
    ['an empty address', '', '1', 'address'],
    ['a bad amount', RECIPIENT, 'ten', 'Amount'],
    ['more than the balance', RECIPIENT, '5000', 'Not enough funds'],
  ])(
    'shows an error for %s and does not send',
    async (_label, to, amount, message) => {
      interfaceState = { kaspaRecipient: to, kaspaAmount: amount };
      await press('kaspaSendReview', { kaspaNetwork: 'kaspa-mainnet' });

      const { text } = lastUpdate();
      expect(text).toContain('Cannot send');
      expect(text).toContain(message);
      expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
    },
  );

  it('shows the network’s reason when a send is rejected', async () => {
    interfaceState = { kaspaRecipient: RECIPIENT, kaspaAmount: '1' };
    await press('kaspaSendReview', { kaspaNetwork: 'kaspa-mainnet' });
    kaspaClient.submitTransaction.mockRejectedValue(
      new Error('The network rejected the transaction: fee too low'),
    );
    await press('kaspaSendConfirm', lastUpdate().context);
    const { text } = lastUpdate();
    expect(text).toContain('Transaction failed');
    expect(text).toContain('fee too low');
  });

  it('shows the receive address for the active network', async () => {
    await press('kaspaReceive', { kaspaNetwork: 'kaspa-testnet-10' });
    const { text, context } = lastUpdate();
    expect(text).toContain('kaspatest:');
    expect(text).toContain('Kaspa Testnet 10');
    expect(context).toStrictEqual({ kaspaNetwork: 'kaspa-testnet-10' });
  });

  it('ignores an unknown Kaspa button', async () => {
    await press('kaspaSomethingElse');
    expect(snapRequest).not.toHaveBeenCalled();
    expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
  });
});
