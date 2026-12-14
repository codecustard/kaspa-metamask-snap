/* eslint-disable n/no-sync */
import { execFileSync } from 'child_process';
import { join } from 'path';

import {
  keyVector,
  privateKeyOf,
  toTransfer,
  transferVector,
  vectors,
} from './sui-vectors';
import { bytesToHex, hexToBytes } from '../src/kaspa/bytes';
import {
  formatAddress,
  parseAddress,
  publicKeyToAddress,
} from '../src/sui/address';
import { mistToSui, suiToMist } from '../src/sui/amount';
import { base58Decode, base58Encode } from '../src/sui/base58';
import { base64Encode } from '../src/sui/base64';
import type { Transfer } from '../src/sui/transaction';
import {
  encodeTransfer,
  signTransfer,
  signingDigest,
  transactionDigest,
} from '../src/sui/transaction';

// The vectors in fixtures/sui-vectors.json are produced by the official Sui
// SDK (scripts/sui-fixtures.mjs). The snap's own encoder and signer must
// reproduce them exactly.

describe('Sui test vectors', () => {
  it('are exactly what the official SDK produces', () => {
    const output = execFileSync(
      process.execPath,
      [join(__dirname, '..', 'scripts', 'sui-fixtures.mjs'), '--check'],
      { encoding: 'utf8' },
    );
    expect(output).toContain('matches the official SDK output');
  });

  it('cover several keys and transfers', () => {
    expect(vectors.keys).toHaveLength(3);
    expect(vectors.transfers).toHaveLength(4);
  });
});

describe('Sui addresses', () => {
  it.each(vectors.keys)('derives $address from its public key', (key) => {
    expect(publicKeyToAddress(hexToBytes(key.publicKey))).toBe(key.address);
  });

  it('accepts a full address in either case and writes it lowercase', () => {
    const { address } = keyVector(0);
    const upper = `0x${address.slice(2).toUpperCase()}`;
    expect(formatAddress(parseAddress(address))).toBe(address);
    expect(formatAddress(parseAddress(upper))).toBe(address);
  });

  it.each([
    ['a short form', '0x2'],
    ['no prefix', 'ab'.repeat(32)],
    ['63 hex digits', `0x${'a'.repeat(63)}`],
    ['65 hex digits', `0x${'a'.repeat(65)}`],
    ['a non-hex character', `0x${'a'.repeat(63)}g`],
    ['spaces', ` 0x${'a'.repeat(64)}`],
    [
      'a Kaspa address',
      'kaspa:qz7ulu4c25dh7fzec9zjyrmlhnkzrg4wmf89q7gzr3gfrsj3uz6xjellj43pf',
    ],
    ['a number', 5],
    ['nothing', undefined],
  ])('rejects %s', (_name, value) => {
    expect(() => parseAddress(value)).toThrow('Not a Sui address');
  });

  it.each([
    ['the zero address', `0x${'0'.repeat(64)}`],
    ['the framework package 0x2', `0x${'0'.repeat(63)}2`],
    ['the clock 0x6', `0x${'0'.repeat(63)}6`],
    ['0xff', `0x${'0'.repeat(62)}ff`],
  ])('rejects %s as reserved', (_name, value) => {
    expect(() => parseAddress(value)).toThrow('reserved by the Sui system');
  });

  it('accepts the first address that is not reserved', () => {
    expect(() => parseAddress(`0x${'0'.repeat(61)}100`)).not.toThrow();
  });
});

describe('Sui amounts', () => {
  it.each([
    ['1', 1_000_000_000n],
    ['0.000000001', 1n],
    ['1.5', 1_500_000_000n],
    ['0', 0n],
    ['18446744073.709551615', 18446744073709551615n],
  ])('parses %s', (text, mist) => {
    expect(suiToMist(text)).toBe(mist);
    expect(suiToMist(mistToSui(mist))).toBe(mist);
  });

  it.each([
    '1e3',
    '-1',
    '1.',
    '.5',
    '1,5',
    '0x10',
    ' 1',
    '1.0000000001',
    '',
    'NaN',
  ])('rejects %p', (text) => {
    expect(() => suiToMist(text)).toThrow('plain number');
  });

  it('rejects a number, so no float can slip in', () => {
    expect(() => suiToMist(1.5 as unknown as string)).toThrow('plain number');
  });

  it('rejects more than fits in 64 bits', () => {
    expect(() => suiToMist('18446744073.709551616')).toThrow('too large');
  });
});

describe('Sui encodings', () => {
  it('round-trips base58, including leading zeros', () => {
    const bytes = Uint8Array.of(0, 0, 1, 2, 255, 0);
    expect(Array.from(base58Decode(base58Encode(bytes)))).toStrictEqual(
      Array.from(bytes),
    );
    expect(base58Encode(Uint8Array.of(0, 0))).toBe('11');
  });

  it('decodes the SDK’s object digests to 32 bytes', () => {
    for (const transfer of vectors.transfers) {
      for (const ref of transfer.payment) {
        expect(base58Decode(ref.digest)).toHaveLength(32);
        expect(base58Encode(base58Decode(ref.digest))).toBe(ref.digest);
      }
    }
  });

  it('rejects text that is not base58', () => {
    expect(() => base58Decode('0OIl')).toThrow('Invalid base58');
    expect(() => base58Decode('')).toThrow('Invalid base58');
  });

  it('encodes base64 like the platform does', () => {
    for (let length = 0; length < 40; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) % 256);
      expect(base64Encode(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });
});

describe('Sui transfer encoding', () => {
  it.each(vectors.transfers)('matches the SDK bytes: $name', (vector) => {
    expect(bytesToHex(encodeTransfer(toTransfer(vector)))).toBe(vector.bcs);
  });

  it.each(vectors.transfers)('matches the SDK digests: $name', (vector) => {
    const bytes = hexToBytes(vector.bcs);
    expect(bytesToHex(signingDigest(bytes))).toBe(vector.signingDigest);
    expect(transactionDigest(bytes)).toBe(vector.digest);
  });

  it.each(vectors.transfers)(
    'matches the SDK signature: $name',
    async (vector) => {
      const signed = signTransfer(
        toTransfer(vector),
        await privateKeyOf(vector.mnemonic),
      );
      expect(bytesToHex(signed.bytes)).toBe(vector.bcs);
      expect(base64Encode(signed.signature)).toBe(vector.signature);
      expect(signed.digest).toBe(vector.digest);
    },
  );

  it('changes the bytes when any field changes', () => {
    const base = toTransfer(transferVector(1));
    const original = bytesToHex(encodeTransfer(base));
    const flipped = (bytes: Uint8Array): Uint8Array => {
      const copy = Uint8Array.from(bytes);
      copy[31] = ((copy[31] as number) + 1) % 256;
      return copy;
    };
    const first = base.payment[0] as Transfer['payment'][number];
    const variants: Transfer[] = [
      { ...base, sender: flipped(base.sender) },
      { ...base, recipient: flipped(base.recipient) },
      { ...base, amount: base.amount + 1n },
      { ...base, gasPrice: base.gasPrice + 1n },
      { ...base, gasBudget: base.gasBudget + 1n },
      { ...base, expirationEpoch: base.expirationEpoch + 1n },
      { ...base, payment: base.payment.slice(1) },
      {
        ...base,
        payment: [
          { ...first, version: first.version + 1n },
          ...base.payment.slice(1),
        ],
      },
      {
        ...base,
        payment: [
          { ...first, objectId: flipped(first.objectId) },
          ...base.payment.slice(1),
        ],
      },
    ];
    const seen = new Set([original]);
    for (const variant of variants) {
      seen.add(bytesToHex(encodeTransfer(variant)));
    }
    expect(seen.size).toBe(variants.length + 1);
  });

  it('refuses malformed transfers', () => {
    const base = toTransfer(transferVector(0));
    const first = base.payment[0] as Transfer['payment'][number];
    expect(() => encodeTransfer({ ...base, amount: 0n })).toThrow(
      'greater than zero',
    );
    expect(() => encodeTransfer({ ...base, amount: 2n ** 64n })).toThrow(
      '64 bits',
    );
    expect(() => encodeTransfer({ ...base, gasBudget: 0n })).toThrow(
      'Gas price and budget',
    );
    expect(() => encodeTransfer({ ...base, gasPrice: 0n })).toThrow(
      'Gas price and budget',
    );
    expect(() => encodeTransfer({ ...base, payment: [] })).toThrow(
      'between 1 and 256',
    );
    expect(() => encodeTransfer({ ...base, payment: [first, first] })).toThrow(
      'listed twice',
    );
    expect(() =>
      encodeTransfer({ ...base, recipient: new Uint8Array(31) }),
    ).toThrow('32 bytes');
    expect(() =>
      encodeTransfer({ ...base, payment: [{ ...first, digest: 'abc' }] }),
    ).toThrow('32 bytes');
    expect(() => encodeTransfer({ ...base, expirationEpoch: -1n })).toThrow(
      '64 bits',
    );
  });

  it('refuses to sign with a key that is not the sender’s', async () => {
    const vector = transferVector(0);
    const other = transferVector(1);
    const wrongKey = await privateKeyOf(other.mnemonic);
    expect(() => signTransfer(toTransfer(vector), wrongKey)).toThrow(
      'does not match the sender',
    );
    expect(() => signTransfer(toTransfer(vector), new Uint8Array(31))).toThrow(
      '32 bytes',
    );
  });
});
