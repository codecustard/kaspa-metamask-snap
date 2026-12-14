import type { ScriptPublicKey } from './address';
import type { Transaction } from './transaction';

// Transaction "mass" decides the minimum fee and whether a transaction is
// standard. Reference: rusty-kaspa consensus/core/src/mass/mod.rs and KIP-9.

const MASS_PER_TX_BYTE = 1n;
const MASS_PER_SCRIPT_PUB_KEY_BYTE = 10n;
const MASS_PER_SIG_OP = 1000n;
/** Upper bound on the transient mass factor, so it is never under-counted. */
const TRANSIENT_MASS_PER_TX_BYTE = 4n;
/** KIP-9 storage mass parameter: 10,000 KAS in sompi. */
export const STORAGE_MASS_PARAMETER = 1_000_000_000_000n;
/** Transactions above this mass are not relayed. */
export const MAXIMUM_STANDARD_TRANSACTION_MASS = 100_000n;

const HASH_SIZE = 32n;
const SUBNETWORK_ID_SIZE = 20n;
/** Size of a Schnorr signature script: one push opcode + 64 + 1 bytes. */
export const SIGNATURE_SCRIPT_SIZE = 66;

/**
 * Serialized size the network assumes for a transaction.
 *
 * @param tx - The transaction
 * @param signatureScriptSize - Size to assume for each signature script
 * @returns Size in bytes
 */
export function estimatedSerializedSize(
  tx: Transaction,
  signatureScriptSize = SIGNATURE_SCRIPT_SIZE,
): bigint {
  let size = 2n + 8n; // version, input count
  for (const input of tx.inputs) {
    const scriptSize =
      input.signatureScript.length > 0
        ? input.signatureScript.length
        : signatureScriptSize;
    size += HASH_SIZE + 4n + 8n + BigInt(scriptSize) + 8n;
  }
  size += 8n; // output count
  for (const output of tx.outputs) {
    size += 8n + 2n + 8n + BigInt(output.scriptPublicKey.script.length);
  }
  size += 8n + SUBNETWORK_ID_SIZE + 8n + HASH_SIZE; // lock time, subnetwork, gas, payload hash
  size += 8n + BigInt(tx.payload.length);
  return size;
}

/**
 * Compute mass: size, output scripts and signature operations.
 *
 * @param tx - The transaction
 * @returns Compute mass in grams
 */
export function computeMass(tx: Transaction): bigint {
  const size = estimatedSerializedSize(tx);
  const scriptBytes = tx.outputs.reduce(
    (sum, output) => sum + 2n + BigInt(output.scriptPublicKey.script.length),
    0n,
  );
  const sigOps = tx.inputs.reduce(
    (sum, input) => sum + BigInt(input.sigOpCount),
    0n,
  );
  return (
    size * MASS_PER_TX_BYTE +
    scriptBytes * MASS_PER_SCRIPT_PUB_KEY_BYTE +
    sigOps * MASS_PER_SIG_OP
  );
}

/**
 * Number of 100-byte storage units an output occupies.
 *
 * @param script - The output's script public key
 * @returns The plurality (1 for every standard script)
 */
export function utxoPlurality(script: ScriptPublicKey): bigint {
  return (63n + BigInt(script.script.length) + 99n) / 100n;
}

type Cell = { plurality: bigint; amount: bigint };

/**
 * Storage mass (KIP-9): charges transactions that create outputs much smaller
 * than their inputs.
 *
 * @param inputs - Plurality and amount of each input
 * @param outputs - Plurality and amount of each output
 * @param parameter - Storage mass parameter
 * @returns Storage mass in grams
 */
export function storageMass(
  inputs: Cell[],
  outputs: Cell[],
  parameter: bigint = STORAGE_MASS_PARAMETER,
): bigint {
  if (
    inputs.length === 0 ||
    [...inputs, ...outputs].some((cell) => cell.amount <= 0n)
  ) {
    throw new Error('Storage mass needs non-zero inputs and outputs.');
  }
  const harmonic = (cells: Cell[]) =>
    cells.reduce(
      (sum, cell) =>
        sum + (parameter * cell.plurality * cell.plurality) / cell.amount,
      0n,
    );
  const inputPlurality = inputs.reduce((sum, cell) => sum + cell.plurality, 0n);
  const outputPlurality = outputs.reduce(
    (sum, cell) => sum + cell.plurality,
    0n,
  );
  const outputsCharge = harmonic(outputs);

  const relaxed =
    outputPlurality === 1n ||
    (inputs.length <= 2 &&
      (inputPlurality === 1n ||
        (outputPlurality === 2n && inputPlurality === 2n)));

  let inputsCredit: bigint;
  if (relaxed) {
    inputsCredit = harmonic(inputs);
  } else {
    const total = inputs.reduce((sum, cell) => sum + cell.amount, 0n);
    const mean = total / inputPlurality;
    inputsCredit = inputPlurality * (parameter / (mean > 1n ? mean : 1n));
  }
  return outputsCharge > inputsCredit ? outputsCharge - inputsCredit : 0n;
}

/**
 * The mass a transaction is charged for: the largest of its compute, storage
 * and transient masses.
 *
 * @param tx - The transaction (signature scripts may still be empty)
 * @returns Mass in grams
 */
export function transactionMass(tx: Transaction): bigint {
  const compute = computeMass(tx);
  const storage = storageMass(
    tx.inputs.map((input) => ({
      plurality: utxoPlurality(input.utxo.scriptPublicKey),
      amount: input.utxo.amount,
    })),
    tx.outputs.map((output) => ({
      plurality: utxoPlurality(output.scriptPublicKey),
      amount: output.amount,
    })),
  );
  const transient = estimatedSerializedSize(tx) * TRANSIENT_MASS_PER_TX_BYTE;
  return [compute, storage, transient].reduce((a, b) => (a > b ? a : b));
}
