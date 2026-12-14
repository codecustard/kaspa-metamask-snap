import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { Box, Heading, Text, Bold, Divider } from '@metamask/snaps-sdk/jsx';
import { HoosatUtils } from 'hoosat-sdk-web';

import {
  sendTransaction,
  validateSendParams,
  SEND_FEE_SOMPI,
} from './sendTransaction';
import type {
  SendTransactionParams,
  SendTransactionResult,
} from './sendTransaction';

/**
 * Handle a send requested by a website (dapp) through the snap RPC.
 *
 * Unlike the snap's own send screens, a dapp request arrives with no user
 * action behind it, so nothing is signed until the user has seen who is
 * asking, where the funds go and how much, and has approved it.
 *
 * @param origin - Origin of the site making the request
 * @param params - Recipient and amount requested by the site
 * @returns Promise that resolves to the send result
 * @throws If the parameters are invalid or the user declines
 */
export async function requestSendTransaction(
  origin: string,
  params: SendTransactionParams | undefined | null,
): Promise<SendTransactionResult> {
  const checked = validateSendParams(params);
  if ('error' in checked) {
    throw new Error(checked.error);
  }

  const fee = HoosatUtils.sompiToAmount(SEND_FEE_SOMPI).toString();

  const approved = await snap.request({
    method: 'snap_dialog',
    params: {
      type: 'confirmation',
      content: (
        <Box>
          <Heading>Send HTN?</Heading>
          <Text>
            <Bold>{origin}</Bold> is asking to send HTN from your Hoosat wallet.
          </Text>
          <Divider />
          <Text>
            <Bold>To:</Bold> {checked.to}
          </Text>
          <Text>
            <Bold>Amount:</Bold> {checked.amount} HTN
          </Text>
          <Text>
            <Bold>Network fee:</Bold> {fee} HTN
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

  return await sendTransaction(checked);
}
