import { mistToSui } from './amount';
import type { ObjectRef, Transfer } from './transaction';
import { bytesToHex } from '../kaspa/bytes';

// Works out which coins pay for a send and the most it can cost.
//
// On Sui the fee is not known exactly before the transaction runs. What is
// fixed in advance is the gas budget: the network never charges more than
// that, and returns whatever is not used. So the budget is the number the
// user approves ("at most"), and it is capped here.

export type Coin = ObjectRef & {
  /** Coin balance in MIST. */
  balance: bigint;
};

export type SendPlan = {
  transfer: Transfer;
  /** Amount to send, in MIST. */
  amount: bigint;
  /** Most the network can charge for this transaction, in MIST. */
  maxFee: bigint;
  /** Total of the coins used, in MIST. The rest stays in the wallet. */
  funded: bigint;
};

/** Gas units allowed for computation. A plain transfer uses 1,000. */
export const COMPUTATION_UNITS = 5_000n;

/**
 * MIST set aside for storage. A transfer writes two coin objects at
 * 988,000 MIST each, and about half comes back as a rebate.
 */
export const STORAGE_ALLOWANCE_MIST = 3_000_000n;

/** The snap refuses to pay more than this per gas unit (in MIST). */
export const MAX_GAS_PRICE_MIST = 9_000n;

/** The snap refuses a gas budget above this: 0.05 SUI. */
export const MAX_GAS_BUDGET_MIST = 50_000_000n;

/** Most coins the snap will combine in one send. */
export const MAX_PAYMENT_COINS = 32;

/**
 * Work out the gas budget for a transfer at a gas price.
 *
 * @param gasPrice - Reference gas price, in MIST per unit
 * @returns The budget in MIST
 * @throws If the price or the resulting budget is above the safety limits
 */
export function gasBudgetFor(gasPrice: bigint): bigint {
  if (gasPrice < 1n) {
    throw new Error('Unexpected gas price from the network service.');
  }
  if (gasPrice > MAX_GAS_PRICE_MIST) {
    throw new Error('The network fee is above the safety limit.');
  }
  const budget = gasPrice * COMPUTATION_UNITS + STORAGE_ALLOWANCE_MIST;
  if (budget > MAX_GAS_BUDGET_MIST) {
    throw new Error('The network fee is above the safety limit.');
  }
  return budget;
}

/**
 * Plan a send.
 *
 * @param options - What to send and what the wallet holds
 * @param options.sender - The wallet's 32-byte address
 * @param options.recipient - The recipient's 32-byte address
 * @param options.amount - Amount in MIST
 * @param options.coins - The wallet's SUI coins
 * @param options.gasPrice - Reference gas price, in MIST per unit
 * @param options.epoch - The network's current epoch
 * @returns The transfer to sign and its cost limits
 */
export function planSend(options: {
  sender: Uint8Array;
  recipient: Uint8Array;
  amount: bigint;
  coins: Coin[];
  gasPrice: bigint;
  epoch: bigint;
}): SendPlan {
  const { sender, recipient, amount, coins, gasPrice, epoch } = options;
  if (amount <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }
  if (epoch < 0n) {
    throw new Error('Unexpected epoch from the network service.');
  }
  const maxFee = gasBudgetFor(gasPrice);
  const needed = amount + maxFee;

  // Largest coins first, so a send uses as few coins as possible. The id
  // breaks ties so the same wallet state always gives the same plan.
  const usable = coins
    .map((coin) => ({ coin, id: bytesToHex(coin.objectId) }))
    .sort((a, b) => {
      if (a.coin.balance !== b.coin.balance) {
        return a.coin.balance > b.coin.balance ? -1 : 1;
      }
      return a.id < b.id ? -1 : 1;
    });

  const chosen: Coin[] = [];
  let funded = 0n;
  for (const { coin } of usable) {
    if (funded >= needed || chosen.length >= MAX_PAYMENT_COINS) {
      break;
    }
    chosen.push(coin);
    funded += coin.balance;
  }

  if (funded < needed) {
    const total = usable.reduce((sum, { coin }) => sum + coin.balance, 0n);
    if (total >= needed) {
      throw new Error(
        `This send would need more than ${MAX_PAYMENT_COINS} coins. Combine your small coins first, or send less.`,
      );
    }
    throw new Error(
      `Not enough SUI. This send needs ${mistToSui(needed)} SUI including up to ${mistToSui(maxFee)} SUI for the network fee, and the wallet's coins hold ${mistToSui(total)} SUI.`,
    );
  }

  return {
    transfer: {
      sender,
      recipient,
      amount,
      payment: chosen.map(({ objectId, version, digest }) => ({
        objectId,
        version,
        digest,
      })),
      gasPrice,
      gasBudget: maxFee,
      // Valid for the rest of this epoch and the next one, about a day. A
      // signed transaction that never reaches the network cannot be used
      // long afterwards.
      expirationEpoch: epoch + 1n,
    },
    amount,
    maxFee,
    funded,
  };
}
