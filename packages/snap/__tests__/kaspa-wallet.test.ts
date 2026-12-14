import { SLIP10Node } from '@metamask/key-tree';
import { sha256 } from '@noble/hashes/sha2';

import { bytesToHex } from '../src/kaspa/bytes';
import { KASPA_NETWORKS } from '../src/kaspa/network';
import {
  KASPA_DERIVATION_ROOT,
  getKaspaAccount,
  withKaspaPrivateKey,
} from '../src/kaspa/wallet';

// Derivation vector from the Kaspa reference wallet
// (rusty-kaspa wallet/keys/src/derivation/gen1/hd.rs, test hd_wallet_gen1):
// this master key must give this first receive address. If the snap derived
// on a different path, the same recovery phrase would show a different
// address than other Kaspa wallets.
const MASTER_XPRV =
  'kprv5y2qurMHCsXYrNfU3GCihuwG3vMqFji7PZXajMEqyBkNh9UZUJgoHYBLTKu1eM4MvUtomcXPQ3Sw9HZ5ebbM4byoUciHo1zrPJBQfqpLorQ';
const FIRST_RECEIVE_ADDRESS =
  'kaspa:qz7ulu4c25dh7fzec9zjyrmlhnkzrg4wmf89q7gzr3gfrsj3uz6xjellj43pf';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * Decode a base58check string and verify its checksum.
 *
 * @param text - Base58check text
 * @returns The payload without the checksum
 */
function base58CheckDecode(text: string): Uint8Array {
  let value = 0n;
  for (const char of text) {
    const digit = BASE58.indexOf(char);
    if (digit === -1) {
      throw new Error('bad base58');
    }
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value % 256n));
    value /= 256n;
  }
  const data = Uint8Array.from(bytes);
  const payload = data.slice(0, -4);
  const check = sha256(sha256(payload)).slice(0, 4);
  if (bytesToHex(check) !== bytesToHex(data.slice(-4))) {
    throw new Error('bad checksum');
  }
  return payload;
}

const snapRequest = (global as any).snap.request as jest.Mock;

describe('Kaspa wallet derivation', () => {
  beforeEach(async () => {
    snapRequest.mockReset();

    // Extended key layout: version(4) depth(1) fingerprint(4) child(4)
    // chain code(32) 0x00 private key(32).
    const raw = base58CheckDecode(MASTER_XPRV);
    if (raw.length !== 78 || raw[4] !== 0) {
      throw new Error('expected a master extended private key');
    }
    const master = await SLIP10Node.fromExtendedKey({
      depth: 0,
      parentFingerprint: 0,
      index: 0,
      chainCode: raw.slice(13, 45),
      privateKey: raw.slice(46, 78),
      curve: 'secp256k1',
    });

    // MetaMask hands the snap the node at the path it has permission for.
    snapRequest.mockImplementation(async ({ method, params }) => {
      if (method !== 'snap_getBip32Entropy') {
        throw new Error(`unexpected snap method ${String(method)}`);
      }
      if (
        JSON.stringify(params) !==
        JSON.stringify({ path: ['m', "44'", "111111'"], curve: 'secp256k1' })
      ) {
        throw new Error('the snap asked for a path it has no permission for');
      }
      const node = await master.derive(["bip32:44'", "bip32:111111'"]);
      return node.toJSON();
    });
  });

  it('asks only for the Kaspa path', () => {
    expect([...KASPA_DERIVATION_ROOT]).toStrictEqual(['m', "44'", "111111'"]);
  });

  it('derives the reference wallet address for the reference key', async () => {
    const account = await getKaspaAccount(KASPA_NETWORKS['kaspa-mainnet']);
    expect(account.address).toBe(FIRST_RECEIVE_ADDRESS);
    expect(account.publicKey).toHaveLength(32);
    expect(bytesToHex(account.script.script)).toBe(
      `20${bytesToHex(account.publicKey)}ac`,
    );
  });

  it('uses the same key with the testnet prefix on testnet', async () => {
    const mainnet = await getKaspaAccount(KASPA_NETWORKS['kaspa-mainnet']);
    const testnet = await getKaspaAccount(KASPA_NETWORKS['kaspa-testnet-10']);
    expect(testnet.address.startsWith('kaspatest:')).toBe(true);
    expect(bytesToHex(testnet.publicKey)).toBe(bytesToHex(mainnet.publicKey));
  });

  it('never writes the key to snap state', async () => {
    await getKaspaAccount(KASPA_NETWORKS['kaspa-mainnet']);
    const methods = snapRequest.mock.calls.map(([arg]) => arg.method);
    expect(methods).not.toContain('snap_manageState');
  });

  it('wipes its copy of the private key after use', async () => {
    let seen: Uint8Array | undefined;
    await withKaspaPrivateKey((key) => {
      seen = key;
      expect(key.some((byte) => byte !== 0)).toBe(true);
    });
    expect(seen?.every((byte) => byte === 0)).toBe(true);
  });

  it('fails, with no fallback key, when MetaMask refuses the seed', async () => {
    snapRequest.mockRejectedValue(new Error('denied'));
    await expect(
      getKaspaAccount(KASPA_NETWORKS['kaspa-mainnet']),
    ).rejects.toThrow('denied');
  });
});
