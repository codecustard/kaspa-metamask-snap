/* eslint-disable @typescript-eslint/no-require-imports */
import { UserInputEventType } from '@metamask/snaps-sdk';
import { ed25519 } from '@noble/curves/ed25519';

import { hexToBytes } from '../src/kaspa/bytes';
import { onUserInput } from '../src/listeners/onUserInput';
import { parseAddress, publicKeyToAddress } from '../src/sui/address';
import { MIST_PER_SUI } from '../src/sui/amount';
import type { SignedTransfer } from '../src/sui/transaction';
import { home } from '../src/ui/home';

// Tests of the Sui screens inside the snap: what they show, and that a send
// only goes out after a review whose fee limit still holds.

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

const PRIVATE_KEY = hexToBytes('33'.repeat(32));
const PUBLIC_KEY = ed25519.getPublicKey(PRIVATE_KEY);
const OWN_ADDRESS = publicKeyToAddress(PUBLIC_KEY);
const RECIPIENT = publicKeyToAddress(
  ed25519.getPublicKey(hexToBytes('44'.repeat(32))),
);
const SUI = MIST_PER_SUI;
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

const fillSend = (to: string, amount: string): void => {
  interfaceState = { suiRecipient: to, suiAmount: amount };
};

describe('Sui screens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    interfaceState = {};
    snapRequest.mockReset();
    snapRequest.mockImplementation(async ({ method }) =>
      method === 'snap_getInterfaceState' ? interfaceState : null,
    );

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
        objectId: hexToBytes('cd'.repeat(32)),
        version: 42n,
        digest: '3AUv5EN1jquLGgbeHFajYzREJnrWCC97rRGCz43Ueb9k',
        balance: 100n * SUI,
      },
    ]);
    suiClient.getGasInfo.mockResolvedValue({ epoch: 500n, gasPrice: 750n });
    suiClient.getBalance.mockResolvedValue({
      total: 100n * SUI,
      inCoins: 100n * SUI,
    });
    suiClient.submitTransaction.mockImplementation(
      async (_network: unknown, signed: SignedTransfer) => signed.digest,
    );
  });

  it('is reachable from the Hoosat home screen', () => {
    const text = JSON.stringify(
      home({
        address: 'hoosat:qr1234567890abcdef1234567890abcdef12345678',
        balance: '1',
      } as Parameters<typeof home>[0]),
    );
    expect(text).toContain('suiHome');
    expect(text).toContain('Switch to Sui wallet');
  });

  it('shows the Sui wallet without touching the Hoosat or Kaspa wallets', async () => {
    await press('suiHome');
    const { text, context } = lastUpdate();
    expect(text).toContain('Sui Mainnet');
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain('100');
    expect(text).toContain(
      `https://suiscan.xyz/mainnet/account/${OWN_ADDRESS}`,
    );
    expect(text).not.toContain('no value');
    expect(context).toStrictEqual({ suiNetwork: 'sui-mainnet' });
    expect(hoosatWallet.getWallet).not.toHaveBeenCalled();
    expect(hoosatClient.getBalance).not.toHaveBeenCalled();
    expect(kaspaWallet.getKaspaAccount).not.toHaveBeenCalled();
    expect(kaspaClient.getBalance).not.toHaveBeenCalled();
    expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
  });

  it('switches to the testnet and labels it', async () => {
    await press('suiUseTestnet', { suiNetwork: 'sui-mainnet' });
    const { text, context } = lastUpdate();
    expect(text).toContain('Sui Testnet');
    expect(text).toContain('these coins have no value');
    expect(text).toContain('https://suiscan.xyz/testnet/account/');
    expect(context).toStrictEqual({ suiNetwork: 'sui-testnet' });
    expect(suiClient.getBalance.mock.calls[0][0].id).toBe('sui-testnet');

    await press('suiUseMainnet', context);
    expect(lastUpdate().context).toStrictEqual({ suiNetwork: 'sui-mainnet' });
  });

  it('falls back to mainnet when the saved network is not a Sui network', async () => {
    await press('suiHome', { suiNetwork: 'kaspa-testnet-10' });
    expect(lastUpdate().context).toStrictEqual({ suiNetwork: 'sui-mainnet' });
  });

  it('says how much of the balance it cannot send', async () => {
    suiClient.getBalance.mockResolvedValue({
      total: 100n * SUI,
      inCoins: 60n * SUI,
    });
    await press('suiHome');
    const { text } = lastUpdate();
    expect(text).toContain('100');
    expect(text).toContain('40');
    expect(text).toContain('cannot send yet');
  });

  it('still shows the address when the balance cannot be read', async () => {
    suiClient.getBalance.mockRejectedValue(new Error('offline'));
    await press('suiHome');
    const { text } = lastUpdate();
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain('unavailable');
  });

  it('says so when the wallet cannot be derived', async () => {
    suiWallet.getSuiAccount.mockRejectedValue(new Error('no entropy'));
    await press('suiHome');
    const { text } = lastUpdate();
    expect(text).toContain('Sui wallet unavailable');
    expect(text).toContain('no entropy');
  });

  it('ignores typing in Sui fields', async () => {
    await onUserInput({
      id: ID,
      event: {
        type: UserInputEventType.InputChangeEvent,
        name: 'suiRecipient',
        value: RECIPIENT,
      },
      context: null,
    } as any);
    expect(snapRequest).not.toHaveBeenCalled();
    expect(hoosatWallet.getWallet).not.toHaveBeenCalled();
  });

  it('reviews a send with the fee limit and does not send yet', async () => {
    fillSend(` ${RECIPIENT} `, '1.5');
    await press('suiSendReview', { suiNetwork: 'sui-mainnet' });
    const { text, context } = lastUpdate();
    expect(text).toContain('Review transaction');
    expect(text).toContain('Sui Mainnet');
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain(RECIPIENT);
    expect(text).toContain('1.5');
    expect(text).toContain('at most');
    expect(text).toContain('0.00675');
    expect(text).toContain('1.50675');
    expect(context).toStrictEqual({
      suiNetwork: 'sui-mainnet',
      suiRecipient: RECIPIENT,
      suiAmount: '1.5',
      suiMaxFeeMist: '6750000',
    });
    expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
    expect(suiClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('sends after confirmation when the reviewed fee limit still holds', async () => {
    fillSend(RECIPIENT, '1.5');
    await press('suiSendReview', { suiNetwork: 'sui-testnet' });
    await press('suiSendConfirm', lastUpdate().context);

    expect(suiClient.submitTransaction).toHaveBeenCalledTimes(1);
    const [network, signed] = suiClient.submitTransaction.mock.calls[0];
    expect(network.id).toBe('sui-testnet');
    const { text } = lastUpdate();
    expect(text).toContain('Transaction sent');
    expect(text).toContain('Sui Testnet');
    expect(text).toContain(signed.digest);
    expect(text).toContain(`https://suiscan.xyz/testnet/tx/${signed.digest}`);
    expect(hoosatClient.submitTransaction).not.toHaveBeenCalled();
    expect(kaspaClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('asks for another review, and does not send, if the fee limit changed', async () => {
    fillSend(RECIPIENT, '1.5');
    await press('suiSendReview', { suiNetwork: 'sui-mainnet' });
    const reviewed = lastUpdate().context;

    suiClient.getGasInfo.mockResolvedValue({ epoch: 501n, gasPrice: 900n });
    await press('suiSendConfirm', reviewed);

    const { text, context } = lastUpdate();
    expect(text).toContain('The network fee changed');
    expect(text).toContain('0.0075');
    expect(context.suiMaxFeeMist).toBe('7500000');
    expect(suiClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('does not send on a confirm that did not come from a review', async () => {
    for (const context of [
      null,
      { suiNetwork: 'sui-mainnet' },
      { suiRecipient: RECIPIENT, suiAmount: '1' },
      { suiRecipient: RECIPIENT, suiAmount: 1, suiMaxFeeMist: '6750000' },
      { suiRecipient: RECIPIENT, suiAmount: '1', suiMaxFeeMist: 6750000 },
    ]) {
      await press('suiSendConfirm', context as Record<string, unknown> | null);
      expect(lastUpdate().text).toContain('Review the transaction first.');
    }
    // A made-up fee limit does not match the real one, so it only leads back
    // to a review.
    await press('suiSendConfirm', {
      suiRecipient: RECIPIENT,
      suiAmount: '1',
      suiMaxFeeMist: '1',
    });
    expect(lastUpdate().text).toContain('The network fee changed');
    expect(suiWallet.withSuiPrivateKey).not.toHaveBeenCalled();
    expect(suiClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('explains why a send cannot be prepared', async () => {
    fillSend('0x2', '1');
    await press('suiSendReview');
    expect(lastUpdate().text).toContain('Not a Sui address');

    fillSend(RECIPIENT, '1000');
    await press('suiSendReview');
    expect(lastUpdate().text).toContain('Not enough SUI');

    fillSend(RECIPIENT, '');
    await press('suiSendReview');
    expect(lastUpdate().text).toContain('plain number');
    expect(suiClient.submitTransaction).not.toHaveBeenCalled();
  });

  it('shows the network’s reason when a send is rejected', async () => {
    suiClient.submitTransaction.mockRejectedValue(
      new Error('The network rejected the transaction: object is locked'),
    );
    fillSend(RECIPIENT, '1');
    await press('suiSendReview');
    await press('suiSendConfirm', lastUpdate().context);
    const { text } = lastUpdate();
    expect(text).toContain('Transaction failed');
    expect(text).toContain('object is locked');
  });

  it('shows the receive address and names the network', async () => {
    await press('suiReceive', { suiNetwork: 'sui-testnet' });
    const { text } = lastUpdate();
    expect(text).toContain(OWN_ADDRESS);
    expect(text).toContain('Sui Testnet');
    expect(text).toContain('same on every Sui network');
  });

  it('ignores an unknown Sui button', async () => {
    await press('suiDrainEverything');
    expect(updates()).toHaveLength(0);
    expect(suiWallet.getSuiAccount).not.toHaveBeenCalled();
    expect(suiClient.submitTransaction).not.toHaveBeenCalled();
  });
});
