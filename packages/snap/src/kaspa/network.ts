import type { KaspaPrefix } from './address';

export type KaspaNetworkId = 'kaspa-mainnet' | 'kaspa-testnet-10';

export type KaspaNetwork = {
  id: KaspaNetworkId;
  /** Name shown to the user, including on confirmation dialogs. */
  name: string;
  /** Address prefix. An address with another prefix is rejected. */
  prefix: KaspaPrefix;
  ticker: string;
  apiUrl: string;
  explorerUrl: string;
  isTestnet: boolean;
};

export const KASPA_NETWORKS: Record<KaspaNetworkId, KaspaNetwork> = {
  'kaspa-mainnet': {
    id: 'kaspa-mainnet',
    name: 'Kaspa Mainnet',
    prefix: 'kaspa',
    ticker: 'KAS',
    apiUrl: 'https://api.kaspa.org',
    explorerUrl: 'https://explorer.kaspa.org',
    isTestnet: false,
  },
  'kaspa-testnet-10': {
    id: 'kaspa-testnet-10',
    name: 'Kaspa Testnet 10',
    prefix: 'kaspatest',
    ticker: 'TKAS',
    apiUrl: 'https://api-tn10.kaspa.org',
    explorerUrl: 'https://explorer-tn10.kaspa.org',
    isTestnet: true,
  },
};

export const DEFAULT_KASPA_NETWORK: KaspaNetworkId = 'kaspa-mainnet';

/**
 * Resolve a network id supplied by a caller. An unknown id is an error, never
 * a silent fallback, so a typo cannot move a request onto another network.
 *
 * @param id - Network id, or undefined for the default
 * @returns The network definition
 */
export function resolveKaspaNetwork(id?: unknown): KaspaNetwork {
  if (id === undefined || id === null) {
    return KASPA_NETWORKS[DEFAULT_KASPA_NETWORK];
  }
  if (
    typeof id === 'string' &&
    Object.prototype.hasOwnProperty.call(KASPA_NETWORKS, id)
  ) {
    return KASPA_NETWORKS[id as KaspaNetworkId];
  }
  throw new Error('Unknown Kaspa network.');
}
