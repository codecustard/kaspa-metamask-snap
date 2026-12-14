import { schnorr } from '@noble/curves/secp256k1';

import { schnorrScriptPublicKey } from '../src/kaspa/address';
import { hexToBytes } from '../src/kaspa/bytes';
import {
  MAXIMUM_STANDARD_TRANSACTION_MASS,
  transactionMass,
} from '../src/kaspa/mass';
import {
  MAX_ABSORBED_CHANGE_SOMPI,
  MAX_FEE_SOMPI,
  planSend,
} from '../src/kaspa/plan';
import type { Utxo } from '../src/kaspa/transaction';

const KAS = 100_000_000n;
const ownScript = schnorrScriptPublicKey(
  schnorr.getPublicKey(hexToBytes('11'.repeat(32))),
);
const recipientScript = schnorrScriptPublicKey(
  schnorr.getPublicKey(hexToBytes('22'.repeat(32))),
);

let counter = 0;
const utxo = (amount: bigint, overrides: Partial<Utxo> = {}): Utxo => {
  counter += 1;
  return {
    outpoint: {
      transactionId: counter.toString(16).padStart(64, '0'),
      index: 0,
    },
    amount,
    scriptPublicKey: ownScript,
    isCoinbase: false,
    ...overrides,
  };
};

const plan = (utxos: Utxo[], amount: bigint, feerate = 1n) =>
  planSend({ utxos, ownScript, recipientScript, amount, feerate });

describe('Kaspa send planning', () => {
  it('pays the recipient, returns change to the wallet and balances exactly', () => {
    const result = plan([utxo(100n * KAS)], 10n * KAS);

    expect(result.transaction.outputs).toHaveLength(2);
    expect(result.transaction.outputs[0]).toStrictEqual({
      amount: 10n * KAS,
      scriptPublicKey: recipientScript,
    });
    expect(result.transaction.outputs[1]?.scriptPublicKey).toStrictEqual(
      ownScript,
    );
    expect(result.transaction.outputs[1]?.amount).toBe(result.change);
    expect(result.inputTotal).toBe(result.amount + result.change + result.fee);
    expect(result.inputTotal).toBe(100n * KAS);
  });

  it('charges a fee that covers the mass at the given rate', () => {
    for (const feerate of [1n, 7n, 100n]) {
      const result = plan([utxo(100n * KAS)], 10n * KAS, feerate);
      const mass = transactionMass(result.transaction);
      expect(result.mass).toBe(mass);
      expect(result.fee).toBeGreaterThanOrEqual(mass * feerate);
      // No more than one settling round above the minimum.
      expect(result.fee).toBeLessThanOrEqual(mass * feerate * 2n);
    }
  });

  it('adds inputs, largest first, until the amount and fee are covered', () => {
    const result = plan(
      [utxo(3n * KAS), utxo(50n * KAS), utxo(4n * KAS), utxo(20n * KAS)],
      60n * KAS,
    );
    const spent = result.transaction.inputs.map((input) => input.utxo.amount);
    expect(spent).toStrictEqual([50n * KAS, 20n * KAS]);
    expect(result.inputTotal).toBe(70n * KAS);
  });

  it('leaves signature scripts empty and declares one signature per input', () => {
    const result = plan([utxo(100n * KAS)], 10n * KAS);
    for (const input of result.transaction.inputs) {
      expect(input.signatureScript).toHaveLength(0);
      expect(input.sigOpCount).toBe(1);
    }
  });

  it('ignores coins it cannot or should not spend', () => {
    const foreign = utxo(500n * KAS, { scriptPublicKey: recipientScript });
    const coinbase = utxo(500n * KAS, { isCoinbase: true });
    const empty = utxo(0n);
    const mine = utxo(20n * KAS);
    const result = plan([foreign, coinbase, empty, mine], 5n * KAS);
    expect(result.transaction.inputs).toHaveLength(1);
    expect(result.transaction.inputs[0]?.previousOutpoint).toStrictEqual(
      mine.outpoint,
    );

    expect(() => plan([foreign, coinbase, empty], 5n * KAS)).toThrow(
      'Not enough funds',
    );
  });

  it('reports insufficient funds', () => {
    expect(() => plan([utxo(5n * KAS)], 5n * KAS)).toThrow('Not enough funds');
    expect(() => plan([utxo(5n * KAS)], 6n * KAS)).toThrow('Not enough funds');
    expect(() => plan([], 1n * KAS)).toThrow('Not enough funds');
  });

  it('folds a tiny leftover into the fee instead of making dust change', () => {
    const leftover = 50_000n; // 0.0005 KAS
    const result = plan([utxo(5n * KAS + leftover)], 5n * KAS);
    expect(result.transaction.outputs).toHaveLength(1);
    expect(result.change).toBe(0n);
    expect(result.fee).toBe(leftover);
    expect(result.fee).toBeLessThanOrEqual(
      result.mass + MAX_ABSORBED_CHANGE_SOMPI,
    );
  });

  it('refuses to burn a leftover that is not tiny', () => {
    // 0.05 KAS of change is too small to keep (storage mass) and too large
    // to give away as a fee.
    expect(() => plan([utxo(5n * KAS + 5_000_000n)], 5n * KAS)).toThrow(
      'cannot be sent as is',
    );
  });

  it('refuses an amount too small for the network storage rules', () => {
    expect(() => plan([utxo(100n * KAS)], 1_000n)).toThrow(
      'cannot be sent as is',
    );
  });

  it('never produces a transaction above the standard mass limit', () => {
    const many = Array.from({ length: 200 }, () => utxo(1n * KAS));
    const result = plan(many, 50n * KAS);
    expect(result.mass).toBeLessThanOrEqual(MAXIMUM_STANDARD_TRANSACTION_MASS);

    expect(() => plan(many, 150n * KAS)).toThrow(
      'more coins than fit in one transaction',
    );
  });

  it('refuses a fee above the hard ceiling, whatever the fee rate', () => {
    expect(() => plan([utxo(1000n * KAS)], 10n * KAS, 1_000_000n)).toThrow(
      'above the safety limit',
    );
    const result = plan([utxo(1000n * KAS)], 10n * KAS, 100n);
    expect(result.fee).toBeLessThanOrEqual(MAX_FEE_SOMPI);
  });

  it.each([0n, -1n])('rejects amount %p', (amount) => {
    expect(() => plan([utxo(10n * KAS)], amount)).toThrow('greater than zero');
  });

  it('rejects a zero fee rate', () => {
    expect(() => plan([utxo(10n * KAS)], 1n * KAS, 0n)).toThrow(
      'Fee rate must be greater than zero',
    );
  });
});
