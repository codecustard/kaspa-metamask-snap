import { hexToBytes } from '../src/kaspa/bytes';
import { MIST_PER_SUI } from '../src/sui/amount';
import type { Coin } from '../src/sui/plan';
import {
  COMPUTATION_UNITS,
  MAX_GAS_BUDGET_MIST,
  MAX_GAS_PRICE_MIST,
  MAX_PAYMENT_COINS,
  STORAGE_ALLOWANCE_MIST,
  gasBudgetFor,
  planSend,
} from '../src/sui/plan';
import { encodeTransfer } from '../src/sui/transaction';

const SENDER = hexToBytes('aa'.repeat(32));
const RECIPIENT = hexToBytes('bb'.repeat(32));
const DIGEST = '3AUv5EN1jquLGgbeHFajYzREJnrWCC97rRGCz43Ueb9k';
const SUI = MIST_PER_SUI;

/**
 * Make a coin.
 *
 * @param seed - Number that makes the id unique
 * @param balance - Balance in MIST
 * @returns The coin
 */
function coin(seed: number, balance: bigint): Coin {
  return {
    objectId: hexToBytes(seed.toString(16).padStart(64, '0')),
    version: BigInt(seed),
    digest: DIGEST,
    balance,
  };
}

const plan = (
  overrides: Partial<Parameters<typeof planSend>[0]> = {},
): ReturnType<typeof planSend> =>
  planSend({
    sender: SENDER,
    recipient: RECIPIENT,
    amount: SUI,
    coins: [coin(1, 10n * SUI)],
    gasPrice: 750n,
    epoch: 500n,
    ...overrides,
  });

const ids = (result: ReturnType<typeof planSend>): bigint[] =>
  result.transfer.payment.map((ref) => ref.version);

describe('Sui fee limit', () => {
  it('is a few thousandths of a SUI at a normal gas price', () => {
    expect(gasBudgetFor(750n)).toBe(
      750n * COMPUTATION_UNITS + STORAGE_ALLOWANCE_MIST,
    );
    expect(gasBudgetFor(750n)).toBe(6_750_000n);
  });

  it('covers a plain transfer: 1,000 gas units and two coin objects', () => {
    for (const price of [1n, 500n, 750n, 1_000n, MAX_GAS_PRICE_MIST]) {
      expect(gasBudgetFor(price)).toBeGreaterThanOrEqual(
        price * 1_000n + 2n * 988_000n,
      );
    }
  });

  it('never goes above the cap, whatever the network reports', () => {
    expect(gasBudgetFor(MAX_GAS_PRICE_MIST)).toBeLessThanOrEqual(
      MAX_GAS_BUDGET_MIST,
    );
    expect(MAX_GAS_BUDGET_MIST).toBe(SUI / 20n);
    expect(() => gasBudgetFor(MAX_GAS_PRICE_MIST + 1n)).toThrow(
      'above the safety limit',
    );
    expect(() => gasBudgetFor(10n ** 18n)).toThrow('above the safety limit');
  });

  it('rejects a zero or negative gas price', () => {
    expect(() => gasBudgetFor(0n)).toThrow('Unexpected gas price');
    expect(() => gasBudgetFor(-5n)).toThrow('Unexpected gas price');
  });
});

describe('Sui send planning', () => {
  it('sends exactly the amount, to the recipient, from the sender', () => {
    const result = plan();
    expect(result.amount).toBe(SUI);
    expect(result.transfer.amount).toBe(SUI);
    expect(result.transfer.recipient).toBe(RECIPIENT);
    expect(result.transfer.sender).toBe(SENDER);
    expect(() => encodeTransfer(result.transfer)).not.toThrow();
  });

  it('signs the fee limit it reports', () => {
    const result = plan({ gasPrice: 1_000n });
    expect(result.maxFee).toBe(gasBudgetFor(1_000n));
    expect(result.transfer.gasBudget).toBe(result.maxFee);
    expect(result.transfer.gasPrice).toBe(1_000n);
  });

  it('expires one epoch after the current one', () => {
    expect(plan({ epoch: 500n }).transfer.expirationEpoch).toBe(501n);
    expect(() => plan({ epoch: -1n })).toThrow('Unexpected epoch');
  });

  it('uses as few coins as possible, largest first', () => {
    const coins = [coin(1, SUI / 2n), coin(2, 5n * SUI), coin(3, 2n * SUI)];
    expect(ids(plan({ coins }))).toStrictEqual([2n]);
    expect(ids(plan({ coins, amount: 6n * SUI }))).toStrictEqual([2n, 3n]);
    expect(plan({ coins, amount: 6n * SUI }).funded).toBe(7n * SUI);
  });

  it('gives the same plan whatever order the service lists coins in', () => {
    const coins = [coin(4, SUI), coin(2, SUI), coin(9, SUI), coin(1, SUI)];
    const forward = ids(plan({ coins, amount: 2n * SUI }));
    const backward = ids(
      plan({ coins: [...coins].reverse(), amount: 2n * SUI }),
    );
    expect(forward).toStrictEqual([1n, 2n, 4n]);
    expect(backward).toStrictEqual(forward);
  });

  it('needs the amount plus the whole fee limit', () => {
    const maxFee = gasBudgetFor(750n);
    expect(() => plan({ coins: [coin(1, SUI + maxFee)] })).not.toThrow();
    expect(() => plan({ coins: [coin(1, SUI + maxFee - 1n)] })).toThrow(
      'Not enough SUI',
    );
    expect(() => plan({ coins: [] })).toThrow('Not enough SUI');
  });

  it('never uses more than the coin limit', () => {
    const many = Array.from({ length: 100 }, (_, i) => coin(i + 1, SUI));
    const result = plan({ coins: many, amount: 31n * SUI });
    expect(result.transfer.payment).toHaveLength(MAX_PAYMENT_COINS);
    expect(() => plan({ coins: many, amount: 40n * SUI })).toThrow(
      `more than ${MAX_PAYMENT_COINS} coins`,
    );
  });

  it('rejects a zero or negative amount', () => {
    expect(() => plan({ amount: 0n })).toThrow('greater than zero');
    expect(() => plan({ amount: -1n })).toThrow('greater than zero');
  });

  it('refuses when the gas price is above the limit', () => {
    expect(() => plan({ gasPrice: MAX_GAS_PRICE_MIST + 1n })).toThrow(
      'above the safety limit',
    );
  });
});
