import type { ScriptPublicKey } from './address';
import { SOMPI_PER_KAS, sompiToKas } from './amount';
import { bytesEqual } from './bytes';
import { MAXIMUM_STANDARD_TRANSACTION_MASS, transactionMass } from './mass';
import type { Transaction, Utxo } from './transaction';
import { SUBNETWORK_ID_NATIVE } from './transaction';

/** Hard ceiling on the fee the snap will ever pay, whatever a server says. */
export const MAX_FEE_SOMPI = SOMPI_PER_KAS; // 1 KAS
/**
 * Largest leftover the snap will fold into the fee when it is too small to
 * keep as change.
 */
export const MAX_ABSORBED_CHANGE_SOMPI = 100_000n; // 0.001 KAS
/** Keeps a transaction within the standard mass limit. */
export const MAX_INPUTS = 84;

export type SendPlan = {
  /** Unsigned transaction. */
  transaction: Transaction;
  amount: bigint;
  fee: bigint;
  change: bigint;
  inputTotal: bigint;
  mass: bigint;
};

export type PlanRequest = {
  utxos: Utxo[];
  /** Script of the wallet's own address: inputs must match it, change goes to it. */
  ownScript: ScriptPublicKey;
  recipientScript: ScriptPublicKey;
  amount: bigint;
  /** Fee rate in sompi per gram of mass. */
  feerate: bigint;
};

/**
 * Build an unsigned transaction skeleton.
 *
 * @param inputs - UTXOs to spend
 * @param outputs - Outputs to create
 * @returns The transaction
 */
function buildTransaction(
  inputs: Utxo[],
  outputs: { amount: bigint; scriptPublicKey: ScriptPublicKey }[],
): Transaction {
  return {
    version: 0,
    inputs: inputs.map((utxo) => ({
      previousOutpoint: utxo.outpoint,
      signatureScript: new Uint8Array(0),
      sequence: 0n,
      sigOpCount: 1,
      utxo: { amount: utxo.amount, scriptPublicKey: utxo.scriptPublicKey },
    })),
    outputs,
    lockTime: 0n,
    subnetworkId: SUBNETWORK_ID_NATIVE,
    gas: 0n,
    payload: new Uint8Array(0),
  };
}

/**
 * Try the selected inputs with a change output back to the wallet.
 *
 * @param request - The plan request
 * @param selected - Inputs selected so far
 * @param total - Sum of the selected inputs
 * @returns A plan, or null if these inputs cannot work with change
 */
function planWithChange(
  request: PlanRequest,
  selected: Utxo[],
  total: bigint,
): SendPlan | null {
  const { amount, feerate, ownScript, recipientScript } = request;
  let fee = 0n;
  // The fee depends on the mass, and the mass depends on the change amount,
  // so settle on a fee by raising it until it covers the mass it produces.
  for (let round = 0; round < 12; round++) {
    const change = total - amount - fee;
    if (change <= 0n) {
      return null;
    }
    const transaction = buildTransaction(selected, [
      { amount, scriptPublicKey: recipientScript },
      { amount: change, scriptPublicKey: ownScript },
    ]);
    const mass = transactionMass(transaction);
    if (mass > MAXIMUM_STANDARD_TRANSACTION_MASS) {
      return null;
    }
    const needed = mass * feerate;
    if (needed <= fee) {
      return { transaction, amount, fee, change, inputTotal: total, mass };
    }
    fee = needed;
  }
  return null;
}

/**
 * Try the selected inputs with no change output: whatever is left over
 * becomes the fee. Only allowed when the leftover is tiny.
 *
 * @param request - The plan request
 * @param selected - Inputs selected so far
 * @param total - Sum of the selected inputs
 * @returns A plan, or null if these inputs cannot work without change
 */
function planWithoutChange(
  request: PlanRequest,
  selected: Utxo[],
  total: bigint,
): SendPlan | null {
  const { amount, feerate, recipientScript } = request;
  const transaction = buildTransaction(selected, [
    { amount, scriptPublicKey: recipientScript },
  ]);
  const mass = transactionMass(transaction);
  const minimumFee = mass * feerate;
  const fee = total - amount;
  if (
    mass > MAXIMUM_STANDARD_TRANSACTION_MASS ||
    fee < minimumFee ||
    fee - minimumFee > MAX_ABSORBED_CHANGE_SOMPI
  ) {
    return null;
  }
  return { transaction, amount, fee, change: 0n, inputTotal: total, mass };
}

/**
 * Choose inputs and settle the fee for a send.
 *
 * The result is exact: inputs = amount + change + fee. It is what the user is
 * shown and what gets signed. The plan fails, with a reason the user can act
 * on, when funds are short, the amount is too small for the network's
 * storage rules, or the fee would pass the hard ceiling.
 *
 * @param request - UTXOs, scripts, amount and fee rate
 * @returns The send plan
 */
export function planSend(request: PlanRequest): SendPlan {
  const { amount, feerate, ownScript } = request;
  if (amount <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }
  if (feerate <= 0n) {
    throw new Error('Fee rate must be greater than zero.');
  }

  const spendable = request.utxos
    .filter(
      (utxo) =>
        utxo.amount > 0n &&
        !utxo.isCoinbase &&
        utxo.scriptPublicKey.version === ownScript.version &&
        bytesEqual(utxo.scriptPublicKey.script, ownScript.script),
    )
    .sort((a, b) => (a.amount > b.amount ? -1 : Number(a.amount < b.amount)));

  const available = spendable.reduce((sum, utxo) => sum + utxo.amount, 0n);
  const selected: Utxo[] = [];
  let total = 0n;
  let plan: SendPlan | null = null;

  for (const utxo of spendable) {
    if (selected.length >= MAX_INPUTS) {
      break;
    }
    selected.push(utxo);
    total += utxo.amount;
    if (total <= amount) {
      continue;
    }
    plan =
      planWithChange(request, selected, total) ??
      planWithoutChange(request, selected, total);
    if (plan) {
      break;
    }
  }

  if (!plan) {
    if (available <= amount) {
      throw new Error(
        `Not enough funds: ${sompiToKas(available)} available to send.`,
      );
    }
    if (selected.length >= MAX_INPUTS && total <= amount) {
      throw new Error(
        'This amount needs more coins than fit in one transaction. Send a smaller amount first.',
      );
    }
    throw new Error(
      'This amount cannot be sent as is: it or the change left over would be too small for the network to accept. Try a different amount.',
    );
  }

  if (plan.fee > MAX_FEE_SOMPI) {
    throw new Error(
      `The network fee (${sompiToKas(plan.fee)}) is above the safety limit.`,
    );
  }
  // Nothing may be created or lost: inputs = amount + change + fee.
  if (plan.inputTotal !== plan.amount + plan.change + plan.fee) {
    throw new Error('Internal error: the transaction does not balance.');
  }
  return plan;
}
