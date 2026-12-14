# Hoosnap - Hoosat Wallet MetaMask Snap

A MetaMask Snap that provides wallet functionality for the Hoosat Network, enabling users to manage HTN tokens directly within MetaMask.

## Features

- **Wallet Management**: Generate and manage Hoosat Network addresses
- **Balance Tracking**: View HTN token balances in real-time
- **Transaction History**: Browse and view detailed transaction records with pagination
- **Send Transactions**: Send HTN tokens to other addresses with confirmation flow
- **UTXO Management**: View and compound UTXOs for optimal transaction efficiency
- **Address Generation**: Get receive addresses with QR codes
- **Security**: Uses MetaMask's secure entropy for private key generation
- **Kaspa (experimental)**: A Kaspa wallet (mainnet and testnet-10) with send and receive, kept separate from the Hoosat wallet. See [Kaspa](#kaspa).

## Installation

### From NPM (Production)

```bash
# Install the snap from npm registry
npm install -g hoosnap@0.1.3
```

### Development Setup

```bash
# Clone the repository
git clone https://github.com/codecustard/kaspa-metamask-snap.git
cd kaspa-metamask-snap

# Install dependencies
yarn install

# Build the snap
yarn build

# Start development server
yarn start
```

## Usage

1. **Install MetaMask Flask** (required for snap development)
2. **Add the Snap** to MetaMask:

   - Production: `npm:hoosnap@0.1.3`
   - Development: Connect to `http://localhost:8000`

3. **Access Wallet Features**:
   - View your HTN balance on the home page
   - Send tokens using the "Send" button
   - Receive tokens by sharing your address/QR code
   - View transaction history with detailed information
   - Manage UTXOs and compound when needed

## API Methods

The snap exposes the following RPC methods for dApp integration:

### `getAddress`

Returns the current wallet address.

```javascript
const address = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: {
    snapId: 'npm:hoosnap',
    request: { method: 'getAddress' },
  },
});
```

### `getBalance`

Returns the current wallet balance.

```javascript
const balance = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: {
    snapId: 'npm:hoosnap',
    request: { method: 'getBalance' },
  },
});
```

### `sendTransaction`

Send HTN tokens to an address. `to` and `amount` are required. The user is
shown a confirmation dialog (requesting site, recipient, amount and fee) and
must approve it; if they decline, the request is rejected with the standard
"user rejected" error (code 4001) and nothing is signed.

```javascript
const result = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: {
    snapId: 'npm:hoosnap',
    request: {
      method: 'sendTransaction',
      params: {
        to: 'hoosat:qr...',
        amount: '1.0',
      },
    },
  },
});
```

## Kaspa

Kaspa support is experimental: it is covered by tests against the Kaspa
reference node's own test vectors, but has not yet been used on a live
network. Try it on testnet-10 first.

- **Address**: derived from the MetaMask seed on Kaspa's standard path
  `m/44'/111111'/0'/0/0` (Schnorr), so the same recovery phrase gives the same
  address in other Kaspa wallets. One address; no transaction history or UTXO
  screens yet (the home screen links to the explorer).
- **Networks**: `kaspa-mainnet` (default) and `kaspa-testnet-10`. An address of
  the wrong network is rejected.
- **Not supported yet**: spending mining rewards (coinbase outputs), sending
  the whole balance in one step, KRC-20 tokens.

### `kaspa_getAddress`, `kaspa_getBalance`

```javascript
const { address } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: {
    snapId: 'npm:hoosnap',
    request: {
      method: 'kaspa_getAddress',
      params: { network: 'kaspa-testnet-10' }, // optional
    },
  },
});
```

`kaspa_getBalance` takes the same optional `network` and returns `balance`
(KAS, as a string) and `balanceSompi`.

### `kaspa_sendTransaction`

`to` and `amount` (KAS, as a decimal string) are required; `network` is
optional. The user is shown the requesting site, network, recipient, amount
and the exact fee, and must approve. If they decline, the request is rejected
with the standard "user rejected" error (code 4001) and nothing is signed.

```javascript
const { txId } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: {
    snapId: 'npm:hoosnap',
    request: {
      method: 'kaspa_sendTransaction',
      params: {
        to: 'kaspatest:q...',
        amount: '1.5',
        network: 'kaspa-testnet-10',
      },
    },
  },
});
```

### How Kaspa sends are kept safe

- **Signatures**: Schnorr (BIP-340) through the audited `@noble/curves`
  library. Nonces are derived from the key, the message and fresh randomness,
  never taken straight from a random number generator, and every signature is
  verified before it is used.
- **Keys**: derived when needed and wiped after; never written to snap state.
  If derivation fails the wallet fails. There is no fallback key.
- **Approval**: a website's send always shows a confirmation with the exact
  fee, and the snap's own send screen only sends what its review showed.
- **Untrusted server**: data from the public REST API is validated, and it
  cannot redirect a payment. The recipient and amount come from the user,
  change goes to the wallet's own address, and the signature commits to the
  input amounts.
- **Limits**: the fee can never exceed 1 KAS, and at most 0.001 KAS of
  leftover is ever folded into a fee.
- **Amounts**: integers end to end; no floating point.

## Security

- **Private Key Management**: Uses MetaMask's BIP32 entropy for secure key generation
- **No Console Logging**: Production build removes all debug logging
- **Input Validation**: All user inputs are validated and sanitized
- **Error Handling**: Comprehensive error handling with user-friendly messages

## Testing

```bash
# Run unit tests
yarn test

# Run security scan
npm install -g @sayfer_io/snapper
snapper --path /path/to/snap

# Lint code
yarn lint
```

## Development

### Project Structure

```
src/
├── index.tsx              # Main snap entry point
├── listeners/             # Event handlers
│   ├── onHomePage.tsx    # Home page UI handler
│   ├── onUserInput.tsx   # User interaction handler
│   └── onRpcRequest.tsx  # RPC method handler
├── rpc/                  # RPC method implementations
│   ├── getBalance.ts     # Balance queries
│   ├── sendTransaction.ts # Transaction sending
│   ├── getUtxos.ts      # UTXO management
│   └── compoundTransaction.ts # UTXO compounding
├── ui/                   # User interface components
│   ├── home/            # Home page components
│   ├── send/            # Send transaction flow
│   └── components/      # Reusable UI components
└── util/                # Utility functions
    ├── client.ts        # API client
    └── wallet.ts        # Wallet management
```

### Building

```bash
# Build for production
yarn build

# Build and watch for changes
yarn dev
```

## Network Information

- **Network**: Hoosat Mainnet
- **API Endpoint**: https://proxy.hoosat.net
- **Explorer**: https://explorer.hoosat.fi
- **Token Symbol**: HTN
- **Decimals**: 8

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Support

For support and questions:

- Create an issue on [GitHub](https://github.com/codecustard/kaspa-metamask-snap/issues)
- Join the Hoosat community for network-specific questions

---

**Note**: This snap requires MetaMask Flask for development and testing. Production users can install directly from the npm registry once allowlisted by MetaMask.
