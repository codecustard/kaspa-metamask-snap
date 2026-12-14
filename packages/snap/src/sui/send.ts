import { formatAddress, parseAddress } from './address';
import { suiToMist } from './amount';
import { getCoins, getGasInfo, submitTransaction } from './client';
import type { SuiNetwork } from './network';
import type { SendPlan } from './plan';
import { planSend } from './plan';
import { signTransfer } from './transaction';
import { getSuiAccount, withSuiPrivateKey } from './wallet';

export type PreparedSend = {
  network: SuiNetwork;
  from: string;
  /** Recipient in canonical lowercase form. This is what gets signed. */
  to: string;
  plan: SendPlan;
};

/**
 * Validate a send and work out the most it can cost, without signing
 * anything. The result is what the user is asked to approve.
 *
 * @param network - Network to send on
 * @param to - Recipient address
 * @param amount - Amount in SUI as a decimal string
 * @returns The prepared send, including the fee limit
 */
export async function prepareSend(
  network: SuiNetwork,
  to: unknown,
  amount: unknown,
): Promise<PreparedSend> {
  if (typeof to !== 'string') {
    throw new Error('A recipient address is required.');
  }
  const recipient = parseAddress(to);
  const amountMist = suiToMist(amount as string);
  if (amountMist <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }

  const account = await getSuiAccount();
  const [coins, gas] = await Promise.all([
    getCoins(network, account.address),
    getGasInfo(network),
  ]);

  const plan = planSend({
    sender: account.addressBytes,
    recipient,
    amount: amountMist,
    coins,
    gasPrice: gas.gasPrice,
    epoch: gas.epoch,
  });
  return {
    network,
    from: account.address,
    to: formatAddress(recipient),
    plan,
  };
}

/**
 * Sign and submit a prepared send. Call this only after the user has
 * approved exactly this plan.
 *
 * @param prepared - Result of `prepareSend`
 * @returns The transaction digest
 */
export async function executeSend(prepared: PreparedSend): Promise<string> {
  const signed = await withSuiPrivateKey((privateKey) =>
    signTransfer(prepared.plan.transfer, privateKey),
  );
  return await submitTransaction(prepared.network, signed);
}
