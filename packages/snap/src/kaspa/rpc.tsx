import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { Box, Heading, Text, Bold, Divider } from '@metamask/snaps-sdk/jsx';

import { sompiToKas } from './amount';
import { getBalance } from './client';
import { resolveKaspaNetwork } from './network';
import { executeSend, prepareSend } from './send';
import { getKaspaAccount } from './wallet';

// Kaspa commands that connected websites can call.

export type KaspaRpcParams = {
  network?: string;
  to?: string;
  amount?: string;
  [key: string]: any;
};

/**
 * Return the wallet's Kaspa address.
 *
 * @param params - Optional `network`
 * @returns The address and the network it belongs to
 */
export async function kaspaGetAddress(
  params: KaspaRpcParams | undefined | null,
): Promise<{ address: string; network: string }> {
  const network = resolveKaspaNetwork(params?.network);
  const account = await getKaspaAccount(network);
  return { address: account.address, network: network.id };
}

/**
 * Return the wallet's Kaspa balance.
 *
 * @param params - Optional `network`
 * @returns The balance in KAS and in sompi, both as strings
 */
export async function kaspaGetBalance(
  params: KaspaRpcParams | undefined | null,
): Promise<{
  address: string;
  network: string;
  balance: string;
  balanceSompi: string;
}> {
  const network = resolveKaspaNetwork(params?.network);
  const account = await getKaspaAccount(network);
  const sompi = await getBalance(network, account.address);
  return {
    address: account.address,
    network: network.id,
    balance: sompiToKas(sompi),
    balanceSompi: sompi.toString(),
  };
}

/**
 * Handle a Kaspa send requested by a website.
 *
 * The request is validated and priced first, then the user is shown who is
 * asking, the network, the recipient, the amount and the exact fee. Nothing
 * is signed unless they approve, and what is signed is exactly what was
 * shown.
 *
 * @param origin - Origin of the site making the request
 * @param params - `to`, `amount` and optional `network`
 * @returns The transaction id
 * @throws If the request is invalid, cannot be paid for, or is declined
 */
export async function requestKaspaSend(
  origin: string,
  params: KaspaRpcParams | undefined | null,
): Promise<{ success: true; txId: string; network: string }> {
  const network = resolveKaspaNetwork(params?.network);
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
            Kaspa wallet.
          </Text>
          <Divider />
          <Text>
            <Bold>Network:</Bold> {network.name}
          </Text>
          <Text>
            <Bold>To:</Bold> {prepared.to}
          </Text>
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
          <Text>Only approve if you started this send yourself.</Text>
        </Box>
      ),
    },
  });

  if (approved !== true) {
    // A snap error (code 4001), so the site sees a normal "user rejected".
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw new UserRejectedRequestError();
  }

  const txId = await executeSend(prepared);
  return { success: true, txId, network: network.id };
}
