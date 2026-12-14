import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { Box, Heading, Text, Bold, Divider } from '@metamask/snaps-sdk/jsx';

import { mistToSui } from './amount';
import { getBalance } from './client';
import { resolveSuiNetwork } from './network';
import { executeSend, prepareSend } from './send';
import { getSuiAccount } from './wallet';

// Sui commands that connected websites can call.

export type SuiRpcParams = {
  network?: string;
  to?: string;
  amount?: string;
  [key: string]: any;
};

/**
 * Return the wallet's Sui address.
 *
 * @param params - Optional `network`
 * @returns The address and the network that was asked about
 */
export async function suiGetAddress(
  params: SuiRpcParams | undefined | null,
): Promise<{ address: string; network: string }> {
  const network = resolveSuiNetwork(params?.network);
  const account = await getSuiAccount();
  return { address: account.address, network: network.id };
}

/**
 * Return the wallet's SUI balance.
 *
 * @param params - Optional `network`
 * @returns The balance in SUI and in MIST, both as strings
 */
export async function suiGetBalance(
  params: SuiRpcParams | undefined | null,
): Promise<{
  address: string;
  network: string;
  balance: string;
  balanceMist: string;
}> {
  const network = resolveSuiNetwork(params?.network);
  const account = await getSuiAccount();
  const { total } = await getBalance(network, account.address);
  return {
    address: account.address,
    network: network.id,
    balance: mistToSui(total),
    balanceMist: total.toString(),
  };
}

/**
 * Handle a SUI send requested by a website.
 *
 * The request is validated and priced first, then the user is shown who is
 * asking, the network, the recipient, the amount and the most the network
 * can charge. Nothing is signed unless they approve, and what is signed is
 * exactly what was shown.
 *
 * @param origin - Origin of the site making the request
 * @param params - `to`, `amount` and optional `network`
 * @returns The transaction digest
 * @throws If the request is invalid, cannot be paid for, or is declined
 */
export async function requestSuiSend(
  origin: string,
  params: SuiRpcParams | undefined | null,
): Promise<{ success: true; digest: string; network: string }> {
  const network = resolveSuiNetwork(params?.network);
  const prepared = await prepareSend(network, params?.to, params?.amount);
  const { plan } = prepared;

  const approved = await snap.request({
    method: 'snap_dialog',
    params: {
      type: 'confirmation',
      content: (
        <Box>
          <Heading>Send {network.ticker}?</Heading>
          <Text>
            <Bold>{origin}</Bold> is asking to send {network.ticker} from your
            Sui wallet.
          </Text>
          <Divider />
          <Text>
            <Bold>Network:</Bold> {network.name}
          </Text>
          <Text>
            <Bold>To:</Bold> {prepared.to}
          </Text>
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
          <Text>
            Sui addresses have no built-in typo check. Compare the whole
            address, and only approve if you started this send yourself.
          </Text>
        </Box>
      ),
    },
  });

  if (approved !== true) {
    // A snap error (code 4001), so the site sees a normal "user rejected".
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw new UserRejectedRequestError();
  }

  const digest = await executeSend(prepared);
  return { success: true, digest, network: network.id };
}
