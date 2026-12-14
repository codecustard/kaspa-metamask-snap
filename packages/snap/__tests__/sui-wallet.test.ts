/* eslint-disable n/no-sync */
import { ed25519 } from '@noble/curves/ed25519';
import { readFileSync } from 'fs';
import { join } from 'path';

import { keyVector, suiNode, vectors } from './sui-vectors';
import { bytesToHex } from '../src/kaspa/bytes';
import {
  SUI_DERIVATION_ROOT,
  getSuiAccount,
  withSuiPrivateKey,
} from '../src/sui/wallet';

// The wallet must derive the same address as the official Sui SDK for the
// same recovery phrase. If the snap derived on a different path, a phrase
// would show a different address here than in other Sui wallets.

const snapRequest = (global as any).snap.request as jest.Mock;

/**
 * Make MetaMask hand out the Sui node of a test phrase, the way it does for
 * a snap with permission for m/44'/784' on ed25519.
 *
 * @param mnemonic - A published test phrase
 */
function useSeed(mnemonic: string): void {
  snapRequest.mockImplementation(async ({ method, params }) => {
    if (method !== 'snap_getBip32Entropy') {
      throw new Error(`unexpected snap method ${String(method)}`);
    }
    if (
      JSON.stringify(params) !==
      JSON.stringify({ path: ['m', "44'", "784'"], curve: 'ed25519' })
    ) {
      throw new Error('the snap asked for a path it has no permission for');
    }
    return (await suiNode(mnemonic)).toJSON();
  });
}

describe('Sui wallet derivation', () => {
  beforeEach(() => {
    snapRequest.mockReset();
    useSeed(keyVector(0).mnemonic);
  });

  it('asks only for the Sui path', () => {
    expect([...SUI_DERIVATION_ROOT]).toStrictEqual(['m', "44'", "784'"]);
  });

  it('has permission in the manifest for exactly the path it asks for', () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '..', 'snap.manifest.json'), 'utf8'),
    );
    expect(manifest.initialPermissions.snap_getBip32Entropy).toContainEqual({
      path: [...SUI_DERIVATION_ROOT],
      curve: 'ed25519',
    });
  });

  it.each(vectors.keys.map((key) => [key.address, key] as const))(
    'derives %s, the address the official SDK gives the same phrase',
    async (_address, key) => {
      useSeed(key.mnemonic);
      const account = await getSuiAccount();
      expect(account.address).toBe(key.address);
      expect(bytesToHex(account.publicKey)).toBe(key.publicKey);
      expect(`0x${bytesToHex(account.addressBytes)}`).toBe(key.address);
    },
  );

  it('hands out the private key that owns the address', async () => {
    const publicKey = await withSuiPrivateKey((privateKey) => {
      expect(privateKey).toHaveLength(32);
      return ed25519.getPublicKey(privateKey);
    });
    expect(bytesToHex(publicKey)).toBe(keyVector(0).publicKey);
  });

  it('wipes its copy of the key after use, even if the use fails', async () => {
    let seen: Uint8Array | undefined;
    await withSuiPrivateKey((privateKey) => {
      seen = privateKey;
      expect(privateKey.some((byte) => byte !== 0)).toBe(true);
    });
    expect(seen?.every((byte) => byte === 0)).toBe(true);

    let seenOnFailure: Uint8Array | undefined;
    await expect(
      withSuiPrivateKey((privateKey) => {
        seenOnFailure = privateKey;
        throw new Error('use failed');
      }),
    ).rejects.toThrow('use failed');
    expect(seenOnFailure?.every((byte) => byte === 0)).toBe(true);
  });

  it('never writes the key to snap state', async () => {
    await getSuiAccount();
    await withSuiPrivateKey(() => undefined);
    const methods = snapRequest.mock.calls.map(([arg]) => arg.method);
    expect(methods.length).toBeGreaterThan(0);
    expect(new Set(methods)).toStrictEqual(new Set(['snap_getBip32Entropy']));
  });

  it('fails, with no fallback key, when MetaMask gives no seed', async () => {
    snapRequest.mockReset();
    snapRequest.mockRejectedValue(new Error('no entropy'));
    await expect(getSuiAccount()).rejects.toThrow('no entropy');
    await expect(withSuiPrivateKey(() => 'used')).rejects.toThrow('no entropy');
  });
});
