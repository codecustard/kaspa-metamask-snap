/* eslint-disable no-bitwise */
import { schnorr } from '@noble/curves/secp256k1';

import {
  AddressVersion,
  addressToScriptPublicKey,
  decodeAddress,
  encodeAddress,
  isValidAddress,
  schnorrScriptPublicKey,
} from '../src/kaspa/address';
import { kasToSompi, sompiToKas } from '../src/kaspa/amount';
import { bytesToHex, hexToBytes } from '../src/kaspa/bytes';
import { computeMass, storageMass, transactionMass } from '../src/kaspa/mass';
import type { Transaction } from '../src/kaspa/transaction';
import {
  SIGHASH_ALL,
  SIGHASH_ANYONECANPAY,
  SIGHASH_NONE,
  SIGHASH_SINGLE,
  SUBNETWORK_ID_NATIVE,
  calcSchnorrSignatureHash,
  serializeForSubmit,
  signTransaction,
} from '../src/kaspa/transaction';

// Test vectors below are copied from the Kaspa reference node (rusty-kaspa):
//   addresses: crypto/addresses/src/lib.rs
//   signature hashes: consensus/core/src/hashing/sighash.rs
//   storage mass: consensus/core/src/mass/mod.rs
// If this code disagrees with the network, these fail.

const TEST_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const TEST_GENERATORS = [
  0x98f2bc8e61n,
  0x79b76d99e2n,
  0xf33e5fb3c4n,
  0xae2eabe2a8n,
  0x1e4f43e470n,
];

/**
 * Independent copy of the address checksum, used to forge test addresses.
 *
 * @param values - 5-bit values
 * @returns The checksum
 */
function referencePolymod(values: number[]): bigint {
  let state = 1n;
  for (const value of values) {
    const top = state >> 35n;
    state = ((state & 0x07ffffffffn) << 5n) ^ BigInt(value);
    for (let bit = 0; bit < TEST_GENERATORS.length; bit++) {
      const mask = ((top >> BigInt(bit)) & 1n) === 1n ? -1n : 0n;
      state ^= (TEST_GENERATORS[bit] as bigint) & mask;
    }
  }
  return state ^ 1n;
}

describe('Kaspa addresses', () => {
  const vectors: [
    'kaspa' | 'kaspatest',
    (typeof AddressVersion)[keyof typeof AddressVersion],
    string,
    string,
  ][] = [
    [
      'kaspa',
      AddressVersion.PubKey,
      '00'.repeat(32),
      'kaspa:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkx9awp4e',
    ],
    [
      'kaspa',
      AddressVersion.PubKey,
      '5fff3c4da18f45adcdd499e44611e9fff148ba69db3c4ea2ddd955fc46a59522',
      'kaspa:qp0l70zd5x85ttwd6jv7g3s3a8llzj96d8dncn4zmhv4tlzx5k2jyqh70xmfj',
    ],
    [
      'kaspatest',
      AddressVersion.PubKey,
      '00'.repeat(32),
      'kaspatest:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqhqrxplya',
    ],
    [
      'kaspatest',
      AddressVersion.PubKeyECDSA,
      '00'.repeat(33),
      'kaspatest:qyqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqhe837j2d',
    ],
    [
      'kaspatest',
      AddressVersion.PubKeyECDSA,
      'ba01fc5f4e9d9879599c69a3dafdb835a7255e5f2e934e9322ecd3af190ab0f60e',
      'kaspatest:qxaqrlzlf6wes72en3568khahq66wf27tuhfxn5nytkd8tcep2c0vrse6gdmpks',
    ],
  ];

  it.each(vectors)(
    'encodes and decodes %s version %s payload %s',
    (prefix, version, payloadHex, expected) => {
      expect(encodeAddress(prefix, version, hexToBytes(payloadHex))).toBe(
        expected,
      );
      const decoded = decodeAddress(expected, prefix);
      expect(decoded.version).toBe(version);
      expect(bytesToHex(decoded.payload)).toBe(payloadHex);
    },
  );

  const good =
    'kaspa:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkx9awp4e';

  it.each([
    ['a wrong checksum', `${good.slice(0, -1)}l`],
    [
      'a character outside the alphabet',
      good.replace('qqqqqqqqqqqqqq', 'qqqqqqqqqqqqq1'),
    ],
    ['a missing character', good.replace('qqqq', 'qqq')],
    ['uppercase', good.toUpperCase().replace('KASPA:', 'kaspa:')],
    ['no prefix', good.split(':')[1] as string],
    ['two separators', `kaspa:${good}`],
    ['an empty payload', 'kaspa:'],
    [
      'a Hoosat address',
      'hoosat:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkx9awp4e',
    ],
  ])('rejects %s', (_label, address) => {
    expect(isValidAddress(address, 'kaspa')).toBe(false);
    expect(() => decodeAddress(address, 'kaspa')).toThrow('address');
  });

  it('rejects a non-canonical encoding even when its checksum is valid', () => {
    // Independent copy of the checksum, used to forge an address whose unused
    // padding bit is set. The reference encoder never produces this form.
    const body = good.slice('kaspa:'.length);
    const payload = [...body.slice(0, -8)].map((char) =>
      TEST_CHARSET.indexOf(char),
    );
    // 33 bytes fill 53 five-bit groups with one spare bit: set it.
    payload[payload.length - 1] = (payload[payload.length - 1] as number) | 1;
    const prefix = [...'kaspa'].map((char) => char.charCodeAt(0) & 0x1f);
    const check = referencePolymod([
      ...prefix,
      0,
      ...payload,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    const checkChars = Array.from({ length: 8 }, (_unused, index) =>
      TEST_CHARSET.charAt(Number((check >> BigInt(5 * (7 - index))) & 31n)),
    ).join('');
    const forged = `kaspa:${payload
      .map((value) => TEST_CHARSET.charAt(value))
      .join('')}${checkChars}`;

    expect(forged).not.toBe(good);
    expect(isValidAddress(forged, 'kaspa')).toBe(false);
    // Sanity check of the forgery itself: without the spare bit it is `good`.
    payload[payload.length - 1] = (payload[payload.length - 1] as number) & ~1;
    const honest = referencePolymod([
      ...prefix,
      0,
      ...payload,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    expect(
      Array.from({ length: 8 }, (_unused, index) =>
        TEST_CHARSET.charAt(Number((honest >> BigInt(5 * (7 - index))) & 31n)),
      ).join(''),
    ).toBe(good.slice(-8));
  });

  it('rejects a valid address of another Kaspa network', () => {
    const testnet =
      'kaspatest:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqhqrxplya';
    expect(isValidAddress(testnet, 'kaspatest')).toBe(true);
    expect(isValidAddress(testnet, 'kaspa')).toBe(false);
    expect(isValidAddress(good, 'kaspatest')).toBe(false);
  });

  it.each([undefined, null, 5, {}, ''])('rejects non-address %p', (value) => {
    expect(isValidAddress(value, 'kaspa')).toBe(false);
  });

  it('builds the standard locking scripts', () => {
    const key = hexToBytes('ab'.repeat(32));
    expect(
      bytesToHex(
        addressToScriptPublicKey({
          prefix: 'kaspa',
          version: AddressVersion.PubKey,
          payload: key,
        }).script,
      ),
    ).toBe(`20${'ab'.repeat(32)}ac`);
    expect(
      bytesToHex(
        addressToScriptPublicKey({
          prefix: 'kaspa',
          version: AddressVersion.PubKeyECDSA,
          payload: hexToBytes('cd'.repeat(33)),
        }).script,
      ),
    ).toBe(`21${'cd'.repeat(33)}ab`);
    expect(
      bytesToHex(
        addressToScriptPublicKey({
          prefix: 'kaspa',
          version: AddressVersion.ScriptHash,
          payload: key,
        }).script,
      ),
    ).toBe(`aa20${'ab'.repeat(32)}87`);
  });
});

describe('Kaspa amounts', () => {
  it.each([
    ['1', 100_000_000n],
    ['0.1', 10_000_000n],
    ['0.00000001', 1n],
    ['123.456', 12_345_600_000n],
    ['28700000000', 2_870_000_000_000_000_000n],
  ])('parses %s exactly', (text, sompi) => {
    expect(kasToSompi(text)).toBe(sompi);
    expect(kasToSompi(sompiToKas(sompi))).toBe(sompi);
  });

  it.each([
    '',
    '1.',
    '.5',
    '1e3',
    '-1',
    '1.123456789',
    '1,5',
    ' 1',
    '0x10',
    'abc',
  ])('rejects %p', (text) => {
    expect(() => kasToSompi(text)).toThrow('Amount');
  });

  it('rejects amounts given as numbers', () => {
    expect(() => kasToSompi(1.5 as unknown as string)).toThrow('Amount');
  });

  it('formats without trailing zeros', () => {
    expect(sompiToKas(150_000_000n)).toBe('1.5');
    expect(sompiToKas(100_000_000n)).toBe('1');
    expect(sompiToKas(1n)).toBe('0.00000001');
    expect(sompiToKas(0n)).toBe('0');
  });
});

describe('Kaspa signature hash (reference vectors)', () => {
  const prevTxId =
    '880eb9819a31821d9d2399e2f35e2433b72637e393d71ecc9b8d0250f49153c3';
  const script1 = hexToBytes(
    '208325613d2eeaf7176ac6c670b13c0043156c427438ed72d74b7800862ad884e8ac',
  );
  const script2 = hexToBytes(
    '20fcef4c106cf11135bbd70f02a726a92162d2fb8b22f0469126f800862ad884e8ac',
  );

  const nativeTx = (): Transaction => ({
    version: 0,
    inputs: [
      { amount: 100n, script: script1 },
      { amount: 200n, script: script2 },
      { amount: 300n, script: script2 },
    ].map((entry, index) => ({
      previousOutpoint: { transactionId: prevTxId, index },
      signatureScript: new Uint8Array(0),
      sequence: BigInt(index),
      sigOpCount: 0,
      utxo: {
        amount: entry.amount,
        scriptPublicKey: { version: 0, script: entry.script },
      },
    })),
    outputs: [
      { amount: 300n, scriptPublicKey: { version: 0, script: script2 } },
      { amount: 300n, scriptPublicKey: { version: 0, script: script1 } },
    ],
    lockTime: 1615462089000n,
    subnetworkId: SUBNETWORK_ID_NATIVE,
    gas: 0n,
    payload: new Uint8Array(0),
  });

  const subnetworkTx = (): Transaction => ({
    ...nativeTx(),
    subnetworkId: Uint8Array.from([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]),
    gas: 250n,
    payload: Uint8Array.from([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]),
  });

  type Change = (tx: Transaction) => void;
  const input = (tx: Transaction, index: number) => {
    const found = tx.inputs[index];
    if (!found) {
      throw new Error('missing input');
    }
    return found;
  };
  const output = (tx: Transaction, index: number) => {
    const found = tx.outputs[index];
    if (!found) {
      throw new Error('missing output');
    }
    return found;
  };
  const modifyInput =
    (index: number): Change =>
    (tx) => {
      input(tx, index).previousOutpoint = { transactionId: prevTxId, index: 2 };
    };
  const modifyOutput =
    (index: number): Change =>
    (tx) => {
      output(tx, index).amount = 100n;
    };
  const modifySequence =
    (index: number): Change =>
    (tx) => {
      input(tx, index).sequence = 12345n;
    };
  const modifyAmountSpent =
    (index: number): Change =>
    (tx) => {
      input(tx, index).utxo.amount = 666n;
    };
  const modifyPrevScript =
    (index: number): Change =>
    (tx) => {
      const { utxo } = input(tx, index);
      utxo.scriptPublicKey = {
        version: 0,
        script: Uint8Array.from([...utxo.scriptPublicKey.script, 1, 2, 3]),
      };
    };
  const modifyPayload: Change = (tx) => {
    tx.payload = Uint8Array.from([6, 6, 6, 4, 2, 0, 1, 3, 3, 7]);
  };
  const modifyGas: Change = (tx) => {
    tx.gas = 1234n;
  };
  const modifySubnetwork: Change = (tx) => {
    tx.subnetworkId = Uint8Array.from([
      6, 6, 6, 4, 2, 0, 1, 3, 3, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  };
  const none: Change = () => undefined;

  const ALL_ACP = SIGHASH_ALL | SIGHASH_ANYONECANPAY;
  const NONE_ACP = SIGHASH_NONE | SIGHASH_ANYONECANPAY;
  const SINGLE_ACP = SIGHASH_SINGLE | SIGHASH_ANYONECANPAY;

  const vectors: [string, () => Transaction, number, number, Change, string][] =
    [
      [
        'native-all-0',
        nativeTx,
        SIGHASH_ALL,
        0,
        none,
        '03b7ac6927b2b67100734c3cc313ff8c2e8b3ce3e746d46dd660b706a916b1f5',
      ],
      [
        'native-all-0-modify-input-1',
        nativeTx,
        SIGHASH_ALL,
        0,
        modifyInput(1),
        'a9f563d86c0ef19ec2e4f483901d202e90150580b6123c3d492e26e7965f488c',
      ],
      [
        'native-all-0-modify-output-1',
        nativeTx,
        SIGHASH_ALL,
        0,
        modifyOutput(1),
        'aad2b61bd2405dfcf7294fc2be85f325694f02dda22d0af30381cb50d8295e0a',
      ],
      [
        'native-all-0-modify-sequence-1',
        nativeTx,
        SIGHASH_ALL,
        0,
        modifySequence(1),
        '0818bd0a3703638d4f01014c92cf866a8903cab36df2fa2506dc0d06b94295e8',
      ],
      [
        'native-all-anyonecanpay-0',
        nativeTx,
        ALL_ACP,
        0,
        none,
        '24821e466e53ff8e5fa93257cb17bb06131a48be4ef282e87f59d2bdc9afebc2',
      ],
      [
        'native-all-anyonecanpay-0-modify-input-0',
        nativeTx,
        ALL_ACP,
        0,
        modifyInput(0),
        'd09cb639f335ee69ac71f2ad43fd9e59052d38a7d0638de4cf989346588a7c38',
      ],
      [
        'native-all-anyonecanpay-0-modify-input-1',
        nativeTx,
        ALL_ACP,
        0,
        modifyInput(1),
        '24821e466e53ff8e5fa93257cb17bb06131a48be4ef282e87f59d2bdc9afebc2',
      ],
      [
        'native-all-anyonecanpay-0-modify-sequence',
        nativeTx,
        ALL_ACP,
        0,
        modifySequence(1),
        '24821e466e53ff8e5fa93257cb17bb06131a48be4ef282e87f59d2bdc9afebc2',
      ],
      [
        'native-none-0',
        nativeTx,
        SIGHASH_NONE,
        0,
        none,
        '38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba',
      ],
      [
        'native-none-0-modify-output-1',
        nativeTx,
        SIGHASH_NONE,
        0,
        modifyOutput(1),
        '38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba',
      ],
      [
        'native-none-0-modify-sequence-0',
        nativeTx,
        SIGHASH_NONE,
        0,
        modifySequence(0),
        'd9efdd5edaa0d3fd0133ee3ab731d8c20e0a1b9f3c0581601ae2075db1109268',
      ],
      [
        'native-none-0-modify-sequence-1',
        nativeTx,
        SIGHASH_NONE,
        0,
        modifySequence(1),
        '38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba',
      ],
      [
        'native-none-anyonecanpay-0',
        nativeTx,
        NONE_ACP,
        0,
        none,
        '06aa9f4239491e07bb2b6bda6b0657b921aeae51e193d2c5bf9e81439cfeafa0',
      ],
      [
        'native-none-anyonecanpay-0-modify-amount-spent',
        nativeTx,
        NONE_ACP,
        0,
        modifyAmountSpent(0),
        'f07f45f3634d3ea8c0f2cb676f56e20993edf9be07a83bf0dfdb3debcf1441bf',
      ],
      [
        'native-none-anyonecanpay-0-modify-script-public-key',
        nativeTx,
        NONE_ACP,
        0,
        modifyPrevScript(0),
        '20a525c54dc33b2a61201f05233c086dbe8e06e9515775181ed96550b4f2d714',
      ],
      [
        'native-single-0',
        nativeTx,
        SIGHASH_SINGLE,
        0,
        none,
        '44a0b407ff7b239d447743dd503f7ad23db5b2ee4d25279bd3dffaf6b474e005',
      ],
      [
        'native-single-0-modify-output-1',
        nativeTx,
        SIGHASH_SINGLE,
        0,
        modifyOutput(1),
        '44a0b407ff7b239d447743dd503f7ad23db5b2ee4d25279bd3dffaf6b474e005',
      ],
      [
        'native-single-0-modify-sequence-0',
        nativeTx,
        SIGHASH_SINGLE,
        0,
        modifySequence(0),
        '83796d22879718eee1165d4aace667bb6778075dab579c32c57be945f466a451',
      ],
      [
        'native-single-0-modify-sequence-1',
        nativeTx,
        SIGHASH_SINGLE,
        0,
        modifySequence(1),
        '44a0b407ff7b239d447743dd503f7ad23db5b2ee4d25279bd3dffaf6b474e005',
      ],
      [
        'native-single-2-no-corresponding-output',
        nativeTx,
        SIGHASH_SINGLE,
        2,
        none,
        '022ad967192f39d8d5895d243e025ec14cc7a79708c5e364894d4eff3cecb1b0',
      ],
      [
        'native-single-2-no-corresponding-output-modify-output-1',
        nativeTx,
        SIGHASH_SINGLE,
        2,
        modifyOutput(1),
        '022ad967192f39d8d5895d243e025ec14cc7a79708c5e364894d4eff3cecb1b0',
      ],
      [
        'native-single-anyonecanpay-0',
        nativeTx,
        SINGLE_ACP,
        0,
        none,
        '43b20aba775050cf9ba8d5e48fc7ed2dc6c071d23f30382aea58b7c59cfb8ed7',
      ],
      [
        'native-single-anyonecanpay-2-no-corresponding-output',
        nativeTx,
        SINGLE_ACP,
        2,
        none,
        '846689131fb08b77f83af1d3901076732ef09d3f8fdff945be89aa4300562e5f',
      ],
      [
        'native-all-0-modify-payload',
        nativeTx,
        SIGHASH_ALL,
        0,
        modifyPayload,
        '72ea6c2871e0f44499f1c2b556f265d9424bfea67cca9cb343b4b040ead65525',
      ],
      [
        'subnetwork-all-0',
        subnetworkTx,
        SIGHASH_ALL,
        0,
        none,
        'b2f421c933eb7e1a91f1d9e1efa3f120fe419326c0dbac487752189522550e0c',
      ],
      [
        'subnetwork-all-modify-payload',
        subnetworkTx,
        SIGHASH_ALL,
        0,
        modifyPayload,
        '12ab63b9aea3d58db339245a9b6e9cb6075b2253615ce0fb18104d28de4435a1',
      ],
      [
        'subnetwork-all-modify-gas',
        subnetworkTx,
        SIGHASH_ALL,
        0,
        modifyGas,
        '2501edfc0068d591160c4bd98646c6e6892cdc051182a8be3ccd6d67f104fd17',
      ],
      [
        'subnetwork-all-subnetwork-id',
        subnetworkTx,
        SIGHASH_ALL,
        0,
        modifySubnetwork,
        'a5d1230ede0dfcfd522e04123a7bcd721462fed1d3a87352031a4f6e3c4389b6',
      ],
    ];

  it.each(vectors)('%s', (_name, makeTx, hashType, index, change, expected) => {
    const tx = makeTx();
    change(tx);
    expect(bytesToHex(calcSchnorrSignatureHash(tx, index, hashType))).toBe(
      expected,
    );
  });
});

describe('Kaspa mass (reference vectors)', () => {
  const cells = (amounts: bigint[]) =>
    amounts.map((amount) => ({ plurality: 1n, amount }));
  const PARAMETER = 10n ** 12n;

  it('charges nothing for a symmetric 3-to-2 compound', () => {
    expect(
      storageMass(cells([100n, 200n, 300n]), cells([300n, 300n]), PARAMETER),
    ).toBe(0n);
  });

  it('matches the reference formula for asymmetric outputs', () => {
    expect(
      storageMass(cells([100n, 200n, 300n]), cells([50n, 550n]), PARAMETER),
    ).toBe(PARAMETER / 50n + PARAMETER / 550n - 3n * (PARAMETER / 200n));
  });

  it('charges 1 per output that equals the parameter', () => {
    const base = 10_000n * 100_000_000n;
    expect(
      storageMass(
        cells([base, base, base * 2n]),
        cells([base, base, base, base]),
      ),
    ).toBe(4n);
  });

  it('uses the relaxed formula for 1 input and for 2-to-2', () => {
    // 1 input: harmonic credit for the input.
    expect(
      storageMass(cells([1000n]), cells([200n, 200n, 200n]), PARAMETER),
    ).toBe(3n * (PARAMETER / 200n) - PARAMETER / 1000n);
    // 2 inputs, 2 outputs: harmonic credit for both inputs.
    expect(
      storageMass(cells([350n, 500n]), cells([200n, 200n]), PARAMETER),
    ).toBe(2n * (PARAMETER / 200n) - (PARAMETER / 350n + PARAMETER / 500n));
  });

  it('computes the mass of a standard 1-in 2-out transaction', () => {
    const script = { version: 0, script: hexToBytes(`20${'11'.repeat(32)}ac`) };
    const tx: Transaction = {
      version: 0,
      inputs: [
        {
          previousOutpoint: { transactionId: '22'.repeat(32), index: 0 },
          signatureScript: new Uint8Array(0),
          sequence: 0n,
          sigOpCount: 1,
          utxo: { amount: 10_000_000_000n, scriptPublicKey: script },
        },
      ],
      outputs: [
        { amount: 5_000_000_000n, scriptPublicKey: script },
        { amount: 4_999_000_000n, scriptPublicKey: script },
      ],
      lockTime: 0n,
      subnetworkId: SUBNETWORK_ID_NATIVE,
      gas: 0n,
      payload: new Uint8Array(0),
    };
    // size = 94 + 118 + 2 * 52 = 316; scripts = 2 * 36 * 10; one sig op = 1000
    expect(computeMass(tx)).toBe(316n + 720n + 1000n);
    expect(transactionMass(tx)).toBe(2036n);
  });
});

describe('Kaspa signing', () => {
  const privateKey = hexToBytes('11'.repeat(32));
  const publicKey = schnorr.getPublicKey(privateKey);
  const ownScript = schnorrScriptPublicKey(publicKey);
  const otherScript = schnorrScriptPublicKey(
    schnorr.getPublicKey(hexToBytes('22'.repeat(32))),
  );

  const makeTx = (inputScript = ownScript): Transaction => ({
    version: 0,
    inputs: [0, 1].map((index) => ({
      previousOutpoint: { transactionId: 'aa'.repeat(32), index },
      signatureScript: new Uint8Array(0),
      sequence: 0n,
      sigOpCount: 1,
      utxo: { amount: 500_000_000n, scriptPublicKey: inputScript },
    })),
    outputs: [
      { amount: 700_000_000n, scriptPublicKey: otherScript },
      { amount: 299_990_000n, scriptPublicKey: ownScript },
    ],
    lockTime: 0n,
    subnetworkId: SUBNETWORK_ID_NATIVE,
    gas: 0n,
    payload: new Uint8Array(0),
  });

  it('uses a BIP-340 signer (reference vector 0)', () => {
    // BIP-340 test vector 0: derived nonce from key, message and aux bytes.
    const signature = schnorr.sign(
      new Uint8Array(32),
      hexToBytes(`${'00'.repeat(31)}03`),
      new Uint8Array(32),
    );
    expect(bytesToHex(signature).toUpperCase()).toBe(
      'E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA821525F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0',
    );
  });

  it('signs every input with a valid, correctly framed signature', () => {
    const tx = signTransaction(makeTx(), privateKey);
    tx.inputs.forEach((txInput, index) => {
      const script = txInput.signatureScript;
      expect(script).toHaveLength(66);
      expect(script[0]).toBe(0x41);
      expect(script[65]).toBe(SIGHASH_ALL);
      const hash = calcSchnorrSignatureHash(tx, index, SIGHASH_ALL);
      expect(schnorr.verify(script.slice(1, 65), hash, publicKey)).toBe(true);
    });
  });

  it('binds the signature to the outputs and the spent amount', () => {
    const tx = signTransaction(makeTx(), privateKey);
    const signature = (
      tx.inputs[0] as Transaction['inputs'][0]
    ).signatureScript.slice(1, 65);

    const redirected = makeTx();
    (redirected.outputs[0] as Transaction['outputs'][0]).amount = 700_000_001n;
    expect(
      schnorr.verify(
        signature,
        calcSchnorrSignatureHash(redirected, 0),
        publicKey,
      ),
    ).toBe(false);

    const wrongAmount = makeTx();
    (wrongAmount.inputs[0] as Transaction['inputs'][0]).utxo.amount = 1n;
    expect(
      schnorr.verify(
        signature,
        calcSchnorrSignatureHash(wrongAmount, 0),
        publicKey,
      ),
    ).toBe(false);
  });

  it('never repeats a nonce: two signatures of the same input differ', () => {
    const first = signTransaction(makeTx(), privateKey);
    const second = signTransaction(makeTx(), privateKey);
    const r1 = bytesToHex(
      (first.inputs[0] as Transaction['inputs'][0]).signatureScript.slice(
        1,
        33,
      ),
    );
    const r2 = bytesToHex(
      (second.inputs[0] as Transaction['inputs'][0]).signatureScript.slice(
        1,
        33,
      ),
    );
    expect(r1).not.toBe(r2);
  });

  it('refuses to sign an input that is not locked to its key', () => {
    expect(() => signTransaction(makeTx(otherScript), privateKey)).toThrow(
      "not locked to this wallet's key",
    );
  });

  it('refuses to serialize an unsigned transaction', () => {
    expect(() => serializeForSubmit(makeTx())).toThrow('not fully signed');
  });

  it('serializes 64-bit amounts exactly', () => {
    const tx = makeTx();
    // Above 2^53: a JavaScript number cannot hold this exactly.
    (tx.outputs[0] as Transaction['outputs'][0]).amount =
      9_007_199_254_740_993n;
    (tx.inputs[0] as Transaction['inputs'][0]).utxo.amount =
      9_007_199_254_740_993n;
    const json = serializeForSubmit(signTransaction(tx, privateKey));
    expect(json).toContain('"amount":9007199254740993,');
    expect(json).toContain('"allowOrphan":false');
    expect(json).toContain(
      '"subnetworkId":"0000000000000000000000000000000000000000"',
    );
    expect(json).not.toContain('__u64__');
    expect(() => JSON.parse(json)).not.toThrow();
  });
});
