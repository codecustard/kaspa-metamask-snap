export type SuiNetworkId = 'sui-mainnet' | 'sui-testnet';

export type SuiNetwork = {
  id: SuiNetworkId;
  /** Name shown to the user, including on confirmation dialogs. */
  name: string;
  ticker: string;
  /** Sui GraphQL endpoint. */
  apiUrl: string;
  explorerUrl: string;
  isTestnet: boolean;
};

export const SUI_NETWORKS: Record<SuiNetworkId, SuiNetwork> = {
  'sui-mainnet': {
    id: 'sui-mainnet',
    name: 'Sui Mainnet',
    ticker: 'SUI',
    apiUrl: 'https://graphql.mainnet.sui.io/graphql',
    explorerUrl: 'https://suiscan.xyz/mainnet',
    isTestnet: false,
  },
  'sui-testnet': {
    id: 'sui-testnet',
    name: 'Sui Testnet',
    ticker: 'SUI',
    apiUrl: 'https://graphql.testnet.sui.io/graphql',
    explorerUrl: 'https://suiscan.xyz/testnet',
    isTestnet: true,
  },
};

export const DEFAULT_SUI_NETWORK: SuiNetworkId = 'sui-mainnet';

/**
 * Resolve a network id supplied by a caller. An unknown id is an error, never
 * a silent fallback, so a typo cannot move a request onto another network.
 *
 * Sui addresses look the same on every network, so the network name on the
 * confirmation dialog is the only thing that tells mainnet from testnet.
 *
 * @param id - Network id, or undefined for the default
 * @returns The network definition
 */
export function resolveSuiNetwork(id?: unknown): SuiNetwork {
  if (id === undefined || id === null) {
    return SUI_NETWORKS[DEFAULT_SUI_NETWORK];
  }
  if (
    typeof id === 'string' &&
    Object.prototype.hasOwnProperty.call(SUI_NETWORKS, id)
  ) {
    return SUI_NETWORKS[id as SuiNetworkId];
  }
  throw new Error('Unknown Sui network.');
}
