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

import { mistToSui } from './amount';
import { getBalance } from './client';
import type { SuiNetwork } from './network';
import { SUI_NETWORKS, resolveSuiNetwork } from './network';
import { executeSend, prepareSend } from './send';
import type { PreparedSend } from './send';
import { getSuiAccount } from './wallet';

// Sui screens inside the snap. Every Sui button name starts with "sui" and
// is handled only here, so a Sui action can never run through the Hoosat or
// Kaspa code paths or the other way round.

type Context = Record<string, unknown> | null | undefined;

/**
 * Replace the interface content, remembering which Sui network is active.
 *
 * @param id - Interface id
 * @param network - Active Sui network
 * @param ui - Content to show
 * @param extra - Extra context to keep for the next button press
 */
async function show(
  id: string,
  network: SuiNetwork,
  ui: JSX.Element,
  extra: Record<string, string> = {},
): Promise<void> {
  await snap.request({
    method: 'snap_updateInterface',
    params: { id, ui, context: { suiNetwork: network.id, ...extra } },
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
 * @param network - Active Sui network
 * @param title - Heading
 * @param error - What went wrong
 */
async function showError(
  id: string,
  network: SuiNetwork,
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
        <Button name="suiSend">Try again</Button>
        <Button name="suiHome">Back to Sui wallet</Button>
      </Box>
    </Container>,
  );
}

/**
 * Sui wallet home: network, address, balance and actions.
 *
 * @param id - Interface id
 * @param network - Active Sui network
 */
async function showHome(id: string, network: SuiNetwork): Promise<void> {
  let address = '';
  let balance = 'unavailable';
  let unsendable = 0n;
  try {
    const account = await getSuiAccount();
    address = account.address;
    try {
      const { total, inCoins } = await getBalance(network, address);
      balance = mistToSui(total);
      unsendable = total - inCoins;
    } catch {
      // Balance stays "unavailable"; the address is still shown.
    }
  } catch (error) {
    await show(
      id,
      network,
      <Container>
        <Box>
          <Heading>Sui wallet unavailable</Heading>
          <Text>{messageOf(error)}</Text>
          <Divider />
          <Button name="backToHome">Back to Hoosat wallet</Button>
        </Box>
      </Container>,
    );
    return;
  }

  const other = network.isTestnet
    ? SUI_NETWORKS['sui-mainnet']
    : SUI_NETWORKS['sui-testnet'];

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
        {unsendable > 0n ? (
          <Text color="warning">
            {mistToSui(unsendable)} {network.ticker} of this is held as an
            address balance, which this wallet cannot send yet.
          </Text>
        ) : null}
        <Copyable value={address} />
        <Text>
          <Link href={`${network.explorerUrl}/account/${address}`}>
            View history on the explorer
          </Link>
        </Text>
        <Divider />
        <Button name="suiSend">Send</Button>
        <Button name="suiReceive">Receive</Button>
        <Button name="suiHome">Refresh</Button>
        <Divider />
        <Button name={network.isTestnet ? 'suiUseMainnet' : 'suiUseTestnet'}>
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
 * @param network - Active Sui network
 */
async function showSend(id: string, network: SuiNetwork): Promise<void> {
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
        <Input name="suiRecipient" placeholder="0x..." />
        <Text>Amount ({network.ticker}):</Text>
        <Input name="suiAmount" placeholder="0.0" />
        <Divider />
        <Button name="suiSendReview">Review</Button>
        <Button name="suiHome">Cancel</Button>
      </Box>
    </Container>,
  );
}

/**
 * Receive screen.
 *
 * @param id - Interface id
 * @param network - Active Sui network
 */
async function showReceive(id: string, network: SuiNetwork): Promise<void> {
  const account = await getSuiAccount();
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
          This address is the same on every Sui network, so check that the
          sender is on {network.name}. Check the address after pasting it.
        </Text>
        <Divider />
        <Button name="suiHome">Back</Button>
      </Box>
    </Container>,
  );
}

/**
 * Review screen: the amount and the fee limit that will be signed.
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
        <Text color="muted">
          Sui addresses have no built-in typo check. Compare the whole address.
        </Text>
        <Divider />
        <Text>
          <Bold>Amount:</Bold> {mistToSui(plan.amount)} {network.ticker}
        </Text>
        <Text>
          <Bold>Network fee:</Bold> at most {mistToSui(plan.maxFee)}{' '}
          {network.ticker}
        </Text>
        <Text>
          <Bold>Total:</Bold> at most {mistToSui(plan.amount + plan.maxFee)}{' '}
          {network.ticker}
        </Text>
        <Divider />
        <Button name="suiSendConfirm">Confirm and send</Button>
        <Button name="suiSend">Back to edit</Button>
      </Box>
    </Container>,
    {
      suiRecipient: prepared.to,
      suiAmount: mistToSui(plan.amount),
      suiMaxFeeMist: plan.maxFee.toString(),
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
 * @param network - Active Sui network
 */
async function review(id: string, network: SuiNetwork): Promise<void> {
  const recipient = await readInput(id, 'suiRecipient');
  const amount = await readInput(id, 'suiAmount');
  try {
    await showReview(id, await prepareSend(network, recipient, amount));
  } catch (error) {
    await showError(id, network, 'Cannot send', error);
  }
}

/**
 * Handle the "Confirm and send" button. The send goes out only if its fee
 * limit is still what the review screen showed; otherwise the review is
 * shown again with the new limit.
 *
 * @param id - Interface id
 * @param network - Active Sui network
 * @param context - Context saved by the review screen
 */
async function confirm(
  id: string,
  network: SuiNetwork,
  context: Context,
): Promise<void> {
  const recipient = context?.suiRecipient;
  const amount = context?.suiAmount;
  const reviewedFee = context?.suiMaxFeeMist;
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
    if (prepared.plan.maxFee.toString() !== reviewedFee) {
      await showReview(
        id,
        prepared,
        'The network fee changed. Please review again.',
      );
      return;
    }

    const digest = await executeSend(prepared);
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
            <Bold>Amount:</Bold> {mistToSui(prepared.plan.amount)}{' '}
            {network.ticker}
          </Text>
          <Divider />
          <Text>
            <Bold>Transaction ID:</Bold>
          </Text>
          <Copyable value={digest} />
          <Text>
            <Link href={`${network.explorerUrl}/tx/${digest}`}>
              View on the explorer
            </Link>
          </Text>
          <Divider />
          <Button name="suiHome">Back to Sui wallet</Button>
        </Box>
      </Container>,
    );
  } catch (error) {
    await showError(id, network, 'Transaction failed', error);
  }
}

/**
 * Whether a UI event belongs to the Sui screens.
 *
 * @param name - Event name
 * @returns True for Sui events
 */
export function isSuiEvent(name: string | undefined): boolean {
  return typeof name === 'string' && name.startsWith('sui');
}

/**
 * Handle a button press on a Sui screen.
 *
 * @param id - Interface id
 * @param name - Button name
 * @param context - Interface context
 */
export async function handleSuiButton(
  id: string,
  name: string,
  context: Context,
): Promise<void> {
  let network: SuiNetwork;
  try {
    network = resolveSuiNetwork(context?.suiNetwork);
  } catch {
    network = resolveSuiNetwork();
  }

  switch (name) {
    case 'suiHome':
      await showHome(id, network);
      break;
    case 'suiUseMainnet':
      await showHome(id, SUI_NETWORKS['sui-mainnet']);
      break;
    case 'suiUseTestnet':
      await showHome(id, SUI_NETWORKS['sui-testnet']);
      break;
    case 'suiSend':
      await showSend(id, network);
      break;
    case 'suiReceive':
      try {
        await showReceive(id, network);
      } catch (error) {
        await showError(id, network, 'Sui wallet unavailable', error);
      }
      break;
    case 'suiSendReview':
      await review(id, network);
      break;
    case 'suiSendConfirm':
      await confirm(id, network, context);
      break;
    default:
      // Unknown Sui button: do nothing.
      break;
  }
}
