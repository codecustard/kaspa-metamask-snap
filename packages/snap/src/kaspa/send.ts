import { addressToScriptPublicKey, decodeAddress } from './address';
import { kasToSompi } from './amount';
import { getFeerate, getUtxos, submitTransaction } from './client';
import type { KaspaNetwork } from './network';
import type { SendPlan } from './plan';
import { planSend } from './plan';
import { serializeForSubmit, signTransaction } from './transaction';
import { getKaspaAccount, withKaspaPrivateKey } from './wallet';

export type PreparedSend = {
  network: KaspaNetwork;
  from: string;
  to: string;
  plan: SendPlan;
};

/**
 * Validate a send and work out exactly what it will cost, without signing
 * anything. The result is what the user is asked to approve.
 *
 * @param network - Network to send on
 * @param to - Recipient address
 * @param amount - Amount in KAS as a decimal string
 * @returns The prepared send, including the exact fee
 */
export async function prepareSend(
  network: KaspaNetwork,
  to: unknown,
  amount: unknown,
): Promise<PreparedSend> {
  if (typeof to !== 'string') {
    throw new Error('A recipient address is required.');
  }
  const recipient = decodeAddress(to, network.prefix);
  const amountSompi = kasToSompi(amount as string);
  if (amountSompi <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }

  const account = await getKaspaAccount(network);
  const [utxos, feerate] = await Promise.all([
    getUtxos(network, account.address),
    getFeerate(network),
  ]);

  const plan = planSend({
    utxos,
    ownScript: account.script,
    recipientScript: addressToScriptPublicKey(recipient),
    amount: amountSompi,
    feerate,
  });
  return { network, from: account.address, to, plan };
}

/**
 * Sign and submit a prepared send. Call this only after the user has
 * approved exactly this plan.
 *
 * @param prepared - Result of `prepareSend`
 * @returns The transaction id
 */
export async function executeSend(prepared: PreparedSend): Promise<string> {
  const body = await withKaspaPrivateKey((privateKey) =>
    serializeForSubmit(signTransaction(prepared.plan.transaction, privateKey)),
  );
  return await submitTransaction(prepared.network, body);
}
