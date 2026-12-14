import type { OnRpcRequestHandler } from '@metamask/snaps-sdk';

import {
  getBalance,
  requestSendTransaction,
  generateAddress,
  getTransactions,
  getUtxos,
} from '../rpc';

// Every method here can be called by any connected website. A method that
// moves funds or changes wallet state must ask the user first (see
// requestSendTransaction); __tests__/rpc-guard.test.ts enforces this.
export const onRpcRequest: OnRpcRequestHandler = async ({
  origin,
  request,
}) => {
  const params = request.params as any;

  switch (request.method) {
    case 'getBalance':
      return await getBalance(params?.address);

    case 'sendTransaction':
      return await requestSendTransaction(origin, params);

    case 'getTransactions':
      return await getTransactions();

    case 'getUtxos':
      return await getUtxos(params?.address);

    case 'generateAddress':
      return await generateAddress();

    default:
      throw new Error('Method not found in the snap onRpcRequest.');
  }
};
