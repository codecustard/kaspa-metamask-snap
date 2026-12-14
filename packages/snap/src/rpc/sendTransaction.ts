import { HoosatTxBuilder, HoosatUtils } from 'hoosat-sdk-web';

import { client } from '../util/client';
import { getWallet } from '../util/wallet';

export type SendTransactionParams = {
  to?: string;
  amount?: string;
  [key: string]: any;
};

/** Fixed network fee used for sends, in sompi. */
export const SEND_FEE_SOMPI = '5000';

/**
 * Check the recipient and amount of a send request. Nothing is defaulted:
 * a send without a valid recipient and a positive amount is refused.
 *
 * @param params - Raw send parameters
 * @returns The checked recipient and amount, or an error message
 */
export function validateSendParams(
  params: SendTransactionParams | undefined | null,
): { to: string; amount: string } | { error: string } {
  const to = params?.to;
  const amount = params?.amount;

  if (typeof to !== 'string' || !HoosatUtils.isValidAddress(to)) {
    return { error: 'A valid Hoosat recipient address is required.' };
  }

  if (
    typeof amount !== 'string' ||
    !/^\d+(\.\d{1,8})?$/u.test(amount) ||
    Number(amount) <= 0
  ) {
    return {
      error: 'A positive amount (up to 8 decimal places) is required.',
    };
  }

  return { to, amount };
}

export type SendTransactionResult = {
  success: boolean;
  txId?: string;
  error?: string;
  [key: string]: any;
};

/**
 * Send transaction
 *
 * @param params - Transaction parameters including recipient and amount
 * @returns Promise that resolves to send transaction result
 */
export async function sendTransaction(
  params: SendTransactionParams,
): Promise<SendTransactionResult> {
  const checked = validateSendParams(params);
  if ('error' in checked) {
    return { success: false, error: checked.error };
  }

  try {
    const wallet = await getWallet();
    const { amount, to: recipientAddress } = checked;

    // Get UTXOs using SDK
    const utxos = await client.getUtxos([wallet.address]);

    if (!utxos?.utxos || utxos.utxos.length === 0) {
      return {
        success: false,
        error: `No UTXOs available from SDK. Response: ${JSON.stringify(utxos)}`,
      };
    }

    // Build transaction using Hoosat SDK
    const builder = new HoosatTxBuilder();

    // Add inputs from UTXOs
    utxos.utxos.forEach((utxo) => {
      // eslint-disable-next-line no-restricted-globals
      const privateKeyBuffer = Buffer.from(wallet.privateKey, 'hex');
      builder.addInput(utxo, privateKeyBuffer);
    });

    // Add outputs and change
    builder
      .addOutput(recipientAddress, HoosatUtils.amountToSompi(amount))
      .setFee(SEND_FEE_SOMPI)
      .addChangeOutput(wallet.address);

    // Sign the transaction
    const signedTx = builder.sign();

    // Submit to network using SDK
    const result = await client.submitTransaction(signedTx);

    if (result?.transactionId) {
      return {
        success: true,
        txId: result.transactionId,
      };
    }
    return {
      success: false,
      error: `SDK submit failed: ${JSON.stringify(result)}`,
    };
  } catch (error) {
    // Send transaction error occurred

    // Try to show UTXO data if available
    let debugInfo = '';
    try {
      const debugWallet = await getWallet();
      const debugUtxos = await client.getUtxos([debugWallet.address]);
      debugInfo = ` UTXO Debug: ${JSON.stringify(debugUtxos?.utxos?.[0] ?? 'No UTXOs')}`;
    } catch {
      debugInfo = ' (Debug fetch failed)';
    }

    return {
      success: false,
      error: `Transaction failed: ${error instanceof Error ? error.message : String(error)}.${debugInfo}`,
    };
  }
}
