import type { OnRpcRequestHandler } from '@metamask/snaps-sdk';

import {
  kaspaGetAddress,
  kaspaGetBalance,
  requestKaspaSend,
} from '../kaspa/rpc';
import {
  getBalance,
  requestSendTransaction,
  generateAddress,
  getTransactions,
  getUtxos,
} from '../rpc';
import { requestSuiSend, suiGetAddress, suiGetBalance } from '../sui/rpc';

// Every method here can be called by any connected website. A method that
// moves funds must ask the user first (see requestSendTransaction,
// requestKaspaSend and requestSuiSend); __tests__/rpc-guard.test.ts enforces this.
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

    case 'kaspa_getAddress':
      return await kaspaGetAddress(params);

    case 'kaspa_getBalance':
      return await kaspaGetBalance(params);

    case 'kaspa_sendTransaction':
      return await requestKaspaSend(origin, params);

    case 'sui_getAddress':
      return await suiGetAddress(params);

    case 'sui_getBalance':
      return await suiGetBalance(params);

    case 'sui_sendTransaction':
      return await requestSuiSend(origin, params);

    default:
      throw new Error('Method not found in the snap onRpcRequest.');
  }
};
