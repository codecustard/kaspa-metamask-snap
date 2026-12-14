import { HoosatUtils } from 'hoosat-sdk-web';

import { client } from '../util/client';
import { getWallet } from '../util/wallet';

export type BalanceResult = {
  balance: string;
  confirmed: string;
  unconfirmed: string;
  [key: string]: any;
};

/**
 * Get balance for an address
 *
 * @param address - Wallet address to get balance for
 * @returns Promise that resolves to balance result
 */
export async function getBalance(address?: string): Promise<BalanceResult> {
  try {
    const wallet = await getWallet();
    const targetAddress = address ?? wallet.address;

    const balanceResult = await client.getBalance(targetAddress);
    const confirmedBalance = HoosatUtils.sompiToAmount(
      balanceResult.balance || '0',
    );

    return {
      balance: confirmedBalance.toString(),
      confirmed: confirmedBalance.toString(),
      unconfirmed: '0.00000000',
    };
  } catch {
    return {
      balance: '0.00000000',
      confirmed: '0.00000000',
      unconfirmed: '0.00000000',
    };
  }
}
