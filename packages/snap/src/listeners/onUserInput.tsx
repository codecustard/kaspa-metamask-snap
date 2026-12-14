import type { OnUserInputHandler } from '@metamask/snaps-sdk';
import { UserInputEventType } from '@metamask/snaps-sdk';
import {
  Box,
  Container,
  Heading,
  Text,
  Button,
  Copyable,
} from '@metamask/snaps-sdk/jsx';
import { HoosatUtils } from 'hoosat-sdk-web';

import { handleKaspaButton, isKaspaEvent } from '../kaspa/ui';
import {
  compoundTransaction,
  shouldSuggestCompound,
} from '../rpc/compoundTransaction';
import { getAllTransactions } from '../rpc/getAllTransactions';
import { getTransactionDetails } from '../rpc/getTransactionDetails';
import { getTransactions } from '../rpc/getTransactions';
import { handleSuiButton, isSuiEvent } from '../sui/ui';
import {
  send,
  receive,
  reviewSend,
  confirmSend,
  home,
  viewUTXOs,
  transactionDetails,
  allTransactions,
} from '../ui';
import { client } from '../util/client';
import { getWallet } from '../util/wallet';

/**
 * Refresh home page with updated balance and data
 *
 * @param id - Interface ID for the snap
 * @param hideBalance - Whether to hide balance in the UI
 */
async function refreshHomePage(id: string, hideBalance = false) {
  let balance = '0.00000000';
  let address = 'hoosat:qr1234567890abcdef1234567890abcdef12345678';

  try {
    const wallet = await getWallet();
    address = wallet.address;

    try {
      const balanceResult = await client.getBalance(address);

      if (typeof balanceResult?.balance !== 'undefined') {
        const balanceAmount = HoosatUtils.sompiToAmount(balanceResult.balance);
        balance = balanceAmount.toString();
      }
    } catch {
      // Balance fetch failed, using default
    }
  } catch {
    // Wallet access failed, using defaults
  }

  // Get transaction history
  const transactionHistory = await getTransactions();

  // Check if we should suggest compound
  const compoundSuggestion = await shouldSuggestCompound();

  await snap.request({
    method: 'snap_updateInterface',
    params: {
      id,
      ui: home({
        balance,
        address,
        hideBalance,
        transactions: transactionHistory.transactions,
        debugMessage: `Refreshed at ${new Date().toLocaleTimeString()}`,
        shouldSuggestCompound: compoundSuggestion.suggest,
        utxoCount: compoundSuggestion.utxoCount,
      }),
    },
  });
}

export const onUserInput: OnUserInputHandler = async ({
  id,
  event,
  context,
}) => {
  // Kaspa screens are handled on their own, separate from the Hoosat flow.
  const eventName = event.name;
  if (typeof eventName === 'string' && isKaspaEvent(eventName)) {
    if (event.type === UserInputEventType.ButtonClickEvent) {
      await handleKaspaButton(id, eventName, context);
    }
    return;
  }

  // So are the Sui screens.
  if (typeof eventName === 'string' && isSuiEvent(eventName)) {
    if (event.type === UserInputEventType.ButtonClickEvent) {
      await handleSuiButton(id, eventName, context);
    }
    return;
  }

  if (
    event.type === UserInputEventType.ButtonClickEvent ||
    event.type === UserInputEventType.InputChangeEvent
  ) {
    // Get form state from interface
    const state = await snap.request({
      method: 'snap_getInterfaceState',
      params: { id },
    });

    switch (event.name) {
      case 'send':
        await send(id);
        break;

      case 'receive':
        await receive(id);
        break;

      case 'sendReview': {
        const recipient = state.recipient as string;
        const amount = state.amount as string;

        if (!recipient || !amount) {
          // Stay on send page if form is incomplete
          await send(id);
          break;
        }

        const wallet = await getWallet();
        await reviewSend(id, recipient, amount, wallet.address);
        break;
      }

      case 'sendConfirm': {
        const recipient = (context?.recipient ?? state.recipient) as string;
        const amount = (context?.amount ?? state.amount) as string;

        await confirmSend(id, recipient, amount);
        break;
      }

      case 'backToHome':
      case 'refreshBalances':
        // Refresh home page with updated balance
        await refreshHomePage(id);
        break;

      case 'hideBalance':
      case 'showBalance':
        // Toggle balance visibility and refresh
        await refreshHomePage(id, event.name === 'hideBalance');
        break;

      case 'viewAllTransactions': {
        // Show full transaction history screen
        const allTransactionHistory = await getAllTransactions();
        await snap.request({
          method: 'snap_updateInterface',
          params: {
            id,
            ui: allTransactions({
              transactions: allTransactionHistory.transactions,
              currentPage: 1,
            }),
            context: {
              currentPage: 1,
              totalTransactions: allTransactionHistory.transactions.length,
            },
          },
        });
        break;
      }

      case 'viewUTXOs':
        await viewUTXOs(id);
        break;

      case 'refreshUTXOs':
      case 'refreshAndViewUTXOs':
        await viewUTXOs(id);
        break;

      case 'compoundUTXOs':
        // Compound/consolidate UTXOs
        try {
          const compoundResult = await compoundTransaction();

          if (compoundResult.success) {
            await snap.request({
              method: 'snap_updateInterface',
              params: {
                id,
                ui: (
                  <Container>
                    <Box>
                      <Heading>Compound Successful</Heading>
                      <Text color="success">
                        Successfully consolidated{' '}
                        {compoundResult.utxosConsolidated?.toString() ?? '0'}{' '}
                        UTXOs
                      </Text>
                      <Text color="alternative">
                        Total Amount: {compoundResult.totalAmount ?? '0'} HTN
                      </Text>
                      <Text color="alternative">Transaction ID:</Text>
                      <Copyable value={compoundResult.txId ?? 'N/A'} />
                      <Text color="alternative">Explorer Link:</Text>
                      <Copyable
                        value={`https://explorer.hoosat.fi/txs/${compoundResult.txId ?? ''}`}
                      />
                      <Text color="muted">
                        Note: It may take a few moments for the blockchain to
                        update
                      </Text>
                      <Button name="refreshAndViewUTXOs" variant="primary">
                        Refresh UTXOs
                      </Button>
                      <Button name="backToHome">Home</Button>
                    </Box>
                  </Container>
                ),
              },
            });
          } else {
            await snap.request({
              method: 'snap_updateInterface',
              params: {
                id,
                ui: (
                  <Container>
                    <Box>
                      <Heading>Compound Failed</Heading>
                      <Text color="error">
                        {compoundResult.error ?? 'Unknown error occurred'}
                      </Text>
                      {compoundResult.error?.includes('already spent') ? (
                        <Text color="alternative">
                          This usually means a previous compound was successful
                          but the UI needs to refresh.
                        </Text>
                      ) : null}
                      <Button name="refreshAndViewUTXOs" variant="primary">
                        Refresh UTXOs
                      </Button>
                      <Button name="backToHome">Home</Button>
                    </Box>
                  </Container>
                ),
              },
            });
          }
        } catch (error) {
          await snap.request({
            method: 'snap_updateInterface',
            params: {
              id,
              ui: (
                <Container>
                  <Box>
                    <Heading>Compound Error</Heading>
                    <Text color="error">
                      Failed to compound UTXOs:{' '}
                      {error instanceof Error ? error.message : String(error)}
                    </Text>
                    <Button name="viewUTXOs" variant="primary">
                      Back to UTXOs
                    </Button>
                    <Button name="backToHome">Home</Button>
                  </Box>
                </Container>
              ),
            },
          });
        }
        break;

      case 'goBack':
        // Go back to home page
        await refreshHomePage(id);
        break;

      case 'nextPage':
      case 'previousPage':
      case 'firstPage':
      case 'lastPage': {
        // Handle pagination for transaction history
        const currentPageFromContext = (context?.currentPage ?? 1) as number;
        const paginatedTransactionHistory = await getAllTransactions();
        const totalPages = Math.ceil(
          paginatedTransactionHistory.transactions.length / 10,
        );

        let newPage: number;
        switch (event.name) {
          case 'nextPage':
            newPage = currentPageFromContext + 1;
            break;
          case 'previousPage':
            newPage = currentPageFromContext - 1;
            break;
          case 'firstPage':
            newPage = 1;
            break;
          case 'lastPage':
            newPage = totalPages;
            break;
          default:
            newPage = currentPageFromContext;
        }

        await snap.request({
          method: 'snap_updateInterface',
          params: {
            id,
            ui: allTransactions({
              transactions: paginatedTransactionHistory.transactions,
              currentPage: newPage,
            }),
            context: {
              currentPage: newPage,
              totalTransactions:
                paginatedTransactionHistory.transactions.length,
            },
          },
        });
        break;
      }

      case 'showDebug':
      case 'hideDebug':
        // Get the current transaction ID from context or state
        if (context?.transactionId) {
          const wallet = await getWallet();
          const transactionDetail = await getTransactionDetails(
            typeof context.transactionId === 'string'
              ? context.transactionId
              : '',
          );

          if (transactionDetail) {
            await snap.request({
              method: 'snap_updateInterface',
              params: {
                id,
                ui: transactionDetails({
                  transaction: transactionDetail,
                  userAddress: wallet.address,
                  showDebug: event.name === 'showDebug',
                }),
                // Preserve the transaction context so subsequent debug
                // toggles continue to have access to the transactionId.
                context: {
                  transactionId:
                    typeof context.transactionId === 'string'
                      ? context.transactionId
                      : '',
                },
              },
            });
          }
        }
        break;

      case 'settings':
        // Settings not implemented yet
        break;
      case undefined:
        break;

      default:
        // Check if it's a UTXO view event
        if (event.name?.startsWith('viewUTXO:')) {
          const eventData = event.name.substring(9); // Remove 'viewUTXO:' prefix
          const parts = eventData.split(':');
          const txId = parts[0];
          const index = parts[1];
          // Address might contain colons, so join everything after index
          const address = parts.slice(2).join(':');

          const txExplorerUrl = `https://explorer.hoosat.fi/txs/${txId}`;
          const addressExplorerUrl = `https://explorer.hoosat.fi/addresses/${address}`;

          // Show both explorer links
          await snap.request({
            method: 'snap_updateInterface',
            params: {
              id,
              ui: (
                <Container>
                  <Box>
                    <Heading>UTXO Details</Heading>

                    <Text>Transaction Explorer:</Text>
                    <Copyable value={txExplorerUrl} />

                    <Text>Address Explorer:</Text>
                    <Copyable value={addressExplorerUrl} />

                    <Text>TX ID:</Text>
                    <Copyable value={txId ?? 'Unknown'} />

                    <Text>Index: {index ?? 'Unknown'}</Text>

                    <Button name="goBack" variant="primary">
                      Go Back
                    </Button>
                  </Box>
                </Container>
              ),
            },
          });
          break;
        }

        // Check if it's a transaction view event
        if (event.name?.startsWith('viewTransaction:')) {
          const txId = event.name.substring(16); // Remove 'viewTransaction:' prefix
          const wallet = await getWallet();

          const transactionDetail = await getTransactionDetails(txId);

          if (transactionDetail) {
            await snap.request({
              method: 'snap_updateInterface',
              params: {
                id,
                ui: transactionDetails({
                  transaction: transactionDetail,
                  userAddress: wallet.address,
                  showDebug: false,
                }),
                context: {
                  transactionId: txId,
                },
              },
            });
          } else {
            // Show error if transaction details couldn't be fetched
            await snap.request({
              method: 'snap_updateInterface',
              params: {
                id,
                ui: (
                  <Container>
                    <Box>
                      <Heading>Transaction Details</Heading>
                      <Text color="error">
                        Failed to load transaction details
                      </Text>
                      <Button name="goBack" variant="primary">
                        Go Back
                      </Button>
                    </Box>
                  </Container>
                ),
              },
            });
          }
          break;
        }

        break;
    }
  }
};
