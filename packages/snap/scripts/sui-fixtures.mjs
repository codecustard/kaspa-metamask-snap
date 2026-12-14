// Generates the Sui test vectors in __tests__/fixtures/sui-vectors.json with
// the official Sui SDK (@mysten/sui). The snap does not ship the SDK: it has
// its own small encoder and signer, and the tests check them byte for byte
// against these vectors.
//
//   node scripts/sui-fixtures.mjs          rewrite the file
//   node scripts/sui-fixtures.mjs --check  fail if the file is out of date
//
// Every key here comes from a published test phrase. Never fund them.

import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { toBase58, toHex } from '@mysten/sui/utils';
import { blake2b } from '@noble/hashes/blake2.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '__tests__',
  'fixtures',
  'sui-vectors.json',
);

const PATH = "m/44'/784'/0'/0'/0'";

const PHRASES = [
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter always',
];

const keys = PHRASES.map((mnemonic) => {
  const keypair = Ed25519Keypair.deriveKeypair(mnemonic, PATH);
  return {
    mnemonic,
    path: PATH,
    publicKey: toHex(keypair.getPublicKey().toRawBytes()),
    address: keypair.toSuiAddress(),
  };
});

/**
 * A made-up object reference. The ids and digests are arbitrary bytes.
 *
 * @param {number} seed - Byte that makes the reference unique.
 * @param {string} version - Object version.
 * @returns {{ objectId: string, version: string, digest: string }} An object
 * reference.
 */
function coin(seed, version) {
  return {
    objectId: `0x${toHex(Uint8Array.from({ length: 32 }, (_, i) => (seed * 7 + i * 13) % 256))}`,
    version,
    digest: toBase58(
      Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 5 + 1) % 256),
    ),
  };
}

const CASES = [
  {
    name: 'one gas coin, 1 SUI',
    key: 0,
    recipient: keys[1].address,
    amount: '1000000000',
    gasPrice: '750',
    gasBudget: '6750000',
    epoch: '500',
    payment: [coin(1, '1')],
  },
  {
    name: 'three gas coins, 1 MIST',
    key: 1,
    recipient: keys[2].address,
    amount: '1',
    gasPrice: '1000',
    gasBudget: '8000000',
    epoch: '1234',
    payment: [coin(2, '77'), coin(3, '300'), coin(4, '65536')],
  },
  {
    name: 'large values and versions',
    key: 2,
    recipient: keys[0].address,
    amount: '18446744073709551615',
    gasPrice: '9400',
    gasBudget: '50000000',
    epoch: '4294967296',
    payment: [coin(5, '9007199254740991')],
  },
  {
    name: 'thirty-two gas coins, to self',
    key: 0,
    recipient: keys[0].address,
    amount: '123456789',
    gasPrice: '1',
    gasBudget: '3005000',
    epoch: '0',
    payment: Array.from({ length: 32 }, (_, i) => coin(40 + i, String(i + 1))),
  },
];

const transfers = [];
for (const entry of CASES) {
  const keypair = Ed25519Keypair.deriveKeypair(PHRASES[entry.key], PATH);
  const sender = keypair.toSuiAddress();

  const tx = new Transaction();
  const [sent] = tx.splitCoins(tx.gas, [tx.pure.u64(entry.amount)]);
  tx.transferObjects([sent], tx.pure.address(entry.recipient));
  tx.setSender(sender);
  tx.setGasOwner(sender);
  tx.setGasPrice(BigInt(entry.gasPrice));
  tx.setGasBudget(BigInt(entry.gasBudget));
  tx.setGasPayment(entry.payment);
  tx.setExpiration({ Epoch: entry.epoch });

  const bytes = await tx.build();
  const { signature } = await keypair.signTransaction(bytes);
  const intentMessage = new Uint8Array(3 + bytes.length);
  intentMessage.set([0, 0, 0]);
  intentMessage.set(bytes, 3);

  transfers.push({
    name: entry.name,
    mnemonic: PHRASES[entry.key],
    sender,
    recipient: entry.recipient,
    amount: entry.amount,
    gasPrice: entry.gasPrice,
    gasBudget: entry.gasBudget,
    epoch: entry.epoch,
    payment: entry.payment,
    bcs: toHex(bytes),
    signingDigest: toHex(blake2b(intentMessage, { dkLen: 32 })),
    digest: await tx.getDigest(),
    signature,
  });
}

const text = `${JSON.stringify({ sdk: '@mysten/sui', keys, transfers }, null, 2)}\n`;

if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error('sui-vectors.json does not match the official SDK output.');
    process.exit(1);
  }
  console.log('sui-vectors.json matches the official SDK output.');
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT}`);
}
