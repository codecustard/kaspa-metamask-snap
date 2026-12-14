import {
  Box,
  Container,
  Heading,
  Text,
  Input,
  Button,
  Bold,
  Divider,
  Copyable,
  Link,
} from '@metamask/snaps-sdk/jsx';

import { sompiToKas } from './amount';
import { getBalance } from './client';
import type { KaspaNetwork } from './network';
import { KASPA_NETWORKS, resolveKaspaNetwork } from './network';
import { executeSend, prepareSend } from './send';
import type { PreparedSend } from './send';
import { getKaspaAccount } from './wallet';

// Kaspa screens inside the snap. Every Kaspa button name starts with "kaspa"
// and is handled only here, so a Kaspa action can never run through the
// Hoosat code path or the other way round.

type Context = Record<string, unknown> | null | undefined;

/**
 * Replace the interface content, remembering which Kaspa network is active.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 * @param ui - Content to show
 * @param extra - Extra context to keep for the next button press
 */
async function show(
  id: string,
  network: KaspaNetwork,
  ui: JSX.Element,
  extra: Record<string, string> = {},
): Promise<void> {
  await snap.request({
    method: 'snap_updateInterface',
    params: { id, ui, context: { kaspaNetwork: network.id, ...extra } },
  });
}

/**
 * Turn any thrown value into a message for the user.
 *
 * @param error - The thrown value
 * @returns A short message
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/**
 * Show a failure with a way back.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 * @param title - Heading
 * @param error - What went wrong
 */
async function showError(
  id: string,
  network: KaspaNetwork,
  title: string,
  error: unknown,
): Promise<void> {
  await show(
    id,
    network,
    <Container>
      <Box>
        <Heading>{title}</Heading>
        <Text>{messageOf(error)}</Text>
        <Divider />
        <Button name="kaspaSend">Try again</Button>
        <Button name="kaspaHome">Back to Kaspa wallet</Button>
      </Box>
    </Container>,
  );
}

/**
 * Kaspa wallet home: network, address, balance and actions.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 */
async function showHome(id: string, network: KaspaNetwork): Promise<void> {
  let address = '';
  let balance = 'unavailable';
  try {
    const account = await getKaspaAccount(network);
    address = account.address;
    try {
      balance = sompiToKas(await getBalance(network, address));
    } catch {
      // Balance stays "unavailable"; the address is still shown.
    }
  } catch (error) {
    await show(
      id,
      network,
      <Container>
        <Box>
          <Heading>Kaspa wallet unavailable</Heading>
          <Text>{messageOf(error)}</Text>
          <Divider />
          <Button name="backToHome">Back to Hoosat wallet</Button>
        </Box>
      </Container>,
    );
    return;
  }

  const other = network.isTestnet
    ? KASPA_NETWORKS['kaspa-mainnet']
    : KASPA_NETWORKS['kaspa-testnet-10'];

  await show(
    id,
    network,
    <Container>
      <Box>
        <Heading>{network.name}</Heading>
        {network.isTestnet ? (
          <Text color="warning">Test network: these coins have no value.</Text>
        ) : null}
        <Text>
          <Bold>Balance:</Bold> {balance} {network.ticker}
        </Text>
        <Copyable value={address} />
        <Text>
          <Link href={`${network.explorerUrl}/addresses/${address}`}>
            View history on the explorer
          </Link>
        </Text>
        <Divider />
        <Button name="kaspaSend">Send</Button>
        <Button name="kaspaReceive">Receive</Button>
        <Button name="kaspaHome">Refresh</Button>
        <Divider />
        <Button
          name={network.isTestnet ? 'kaspaUseMainnet' : 'kaspaUseTestnet'}
        >
          Switch to {other.name}
        </Button>
        <Button name="backToHome">Back to Hoosat wallet</Button>
      </Box>
    </Container>,
  );
}

/**
 * Send form.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 */
async function showSend(id: string, network: KaspaNetwork): Promise<void> {
  await show(
    id,
    network,
    <Container>
      <Box>
        <Heading>Send {network.ticker}</Heading>
        <Text>
          <Bold>Network:</Bold> {network.name}
        </Text>
        <Divider />
        <Text>Recipient address:</Text>
        <Input name="kaspaRecipient" placeholder={`${network.prefix}:q...`} />
        <Text>Amount ({network.ticker}):</Text>
        <Input name="kaspaAmount" placeholder="0.0" />
        <Divider />
        <Button name="kaspaSendReview">Review</Button>
        <Button name="kaspaHome">Cancel</Button>
      </Box>
    </Container>,
  );
}

/**
 * Receive screen.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 */
async function showReceive(id: string, network: KaspaNetwork): Promise<void> {
  const account = await getKaspaAccount(network);
  await show(
    id,
    network,
    <Container>
      <Box>
        <Heading>Receive {network.ticker}</Heading>
        <Text>
          <Bold>Network:</Bold> {network.name}
        </Text>
        <Divider />
        <Text>Your address:</Text>
        <Copyable value={account.address} />
        <Divider />
        <Text>
          Only send {network.name} coins to this address. Check the address
          after pasting it.
        </Text>
        <Divider />
        <Button name="kaspaHome">Back</Button>
      </Box>
    </Container>,
  );
}

/**
 * Review screen: the exact amount, fee and total that will be signed.
 *
 * @param id - Interface id
 * @param prepared - The prepared send
 * @param note - Optional notice shown above the details
 */
async function showReview(
  id: string,
  prepared: PreparedSend,
  note?: string,
): Promise<void> {
  const { network, plan } = prepared;
  await show(
    id,
    network,
    <Container>
      <Box>
        <Heading>Review transaction</Heading>
        {note ? <Text color="warning">{note}</Text> : null}
        <Text>
          <Bold>Network:</Bold> {network.name}
        </Text>
        <Divider />
        <Text>
          <Bold>From:</Bold>
        </Text>
        <Text>{prepared.from}</Text>
        <Text>
          <Bold>To:</Bold>
        </Text>
        <Text>{prepared.to}</Text>
        <Divider />
        <Text>
          <Bold>Amount:</Bold> {sompiToKas(plan.amount)} {network.ticker}
        </Text>
        <Text>
          <Bold>Network fee:</Bold> {sompiToKas(plan.fee)} {network.ticker}
        </Text>
        <Text>
          <Bold>Total:</Bold> {sompiToKas(plan.amount + plan.fee)}{' '}
          {network.ticker}
        </Text>
        <Divider />
        <Button name="kaspaSendConfirm">Confirm and send</Button>
        <Button name="kaspaSend">Back to edit</Button>
      </Box>
    </Container>,
    {
      kaspaRecipient: prepared.to,
      kaspaAmount: sompiToKas(plan.amount),
      kaspaFeeSompi: plan.fee.toString(),
    },
  );
}

/**
 * Read a text field the user filled in.
 *
 * @param id - Interface id
 * @param name - Input name
 * @returns The trimmed text, or an empty string
 */
async function readInput(id: string, name: string): Promise<string> {
  const state = await snap.request({
    method: 'snap_getInterfaceState',
    params: { id },
  });
  const value = (state as Record<string, unknown>)[name];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Handle the "Review" button: validate and price the send.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 */
async function review(id: string, network: KaspaNetwork): Promise<void> {
  const recipient = await readInput(id, 'kaspaRecipient');
  const amount = await readInput(id, 'kaspaAmount');
  try {
    await showReview(id, await prepareSend(network, recipient, amount));
  } catch (error) {
    await showError(id, network, 'Cannot send', error);
  }
}

/**
 * Handle the "Confirm and send" button. The send goes out only if it still
 * costs exactly what the review screen showed; otherwise the review is shown
 * again with the new fee.
 *
 * @param id - Interface id
 * @param network - Active Kaspa network
 * @param context - Context saved by the review screen
 */
async function confirm(
  id: string,
  network: KaspaNetwork,
  context: Context,
): Promise<void> {
  const recipient = context?.kaspaRecipient;
  const amount = context?.kaspaAmount;
  const reviewedFee = context?.kaspaFeeSompi;
  if (
    typeof recipient !== 'string' ||
    typeof amount !== 'string' ||
    typeof reviewedFee !== 'string'
  ) {
    await showError(
      id,
      network,
      'Cannot send',
      new Error('Review the transaction first.'),
    );
    return;
  }

  try {
    const prepared = await prepareSend(network, recipient, amount);
    if (prepared.plan.fee.toString() !== reviewedFee) {
      await showReview(
        id,
        prepared,
        'The network fee changed. Please review again.',
      );
      return;
    }

    const txId = await executeSend(prepared);
    await show(
      id,
      network,
      <Container>
        <Box>
          <Heading>Transaction sent</Heading>
          <Text>
            <Bold>Network:</Bold> {network.name}
          </Text>
          <Text>
            <Bold>Amount:</Bold> {sompiToKas(prepared.plan.amount)}{' '}
            {network.ticker}
          </Text>
          <Divider />
          <Text>
            <Bold>Transaction ID:</Bold>
          </Text>
          <Copyable value={txId} />
          <Text>
            <Link href={`${network.explorerUrl}/txs/${txId}`}>
              View on the explorer
            </Link>
          </Text>
          <Divider />
          <Button name="kaspaHome">Back to Kaspa wallet</Button>
        </Box>
      </Container>,
    );
  } catch (error) {
    await showError(id, network, 'Transaction failed', error);
  }
}

/**
 * Whether a UI event belongs to the Kaspa screens.
 *
 * @param name - Event name
 * @returns True for Kaspa events
 */
export function isKaspaEvent(name: string | undefined): boolean {
  return typeof name === 'string' && name.startsWith('kaspa');
}

/**
 * Handle a button press on a Kaspa screen.
 *
 * @param id - Interface id
 * @param name - Button name
 * @param context - Interface context
 */
export async function handleKaspaButton(
  id: string,
  name: string,
  context: Context,
): Promise<void> {
  let network: KaspaNetwork;
  try {
    network = resolveKaspaNetwork(context?.kaspaNetwork);
  } catch {
    network = resolveKaspaNetwork();
  }

  switch (name) {
    case 'kaspaHome':
      await showHome(id, network);
      break;
    case 'kaspaUseMainnet':
      await showHome(id, KASPA_NETWORKS['kaspa-mainnet']);
      break;
    case 'kaspaUseTestnet':
      await showHome(id, KASPA_NETWORKS['kaspa-testnet-10']);
      break;
    case 'kaspaSend':
      await showSend(id, network);
      break;
    case 'kaspaReceive':
      try {
        await showReceive(id, network);
      } catch (error) {
        await showError(id, network, 'Kaspa wallet unavailable', error);
      }
      break;
    case 'kaspaSendReview':
      await review(id, network);
      break;
    case 'kaspaSendConfirm':
      await confirm(id, network, context);
      break;
    default:
      // Unknown Kaspa button: do nothing.
      break;
  }
}
