/**
 * Transaction building for the browser wallet — pure JS via @stricahq/typhonjs.
 *
 * EXPERIMENTAL / UNAUDITED. This module moves funds. It has unit tests for
 * the UTxO decoder but has NOT been verified end-to-end on-chain in this
 * environment. Keep it behind the dev-warning banner and test on preprod with
 * throwaway funds before trusting it. Never spend value you cannot lose.
 *
 * Flow (CIP-30 mode): build unsigned tx from the extension's UTxOs → the
 * extension signs (partialSign) → merge the returned witness set → submit.
 * The same unsigned CBOR feeds the air-gap QR path (`qr.ts`) once the offline
 * signer ships.
 */
import "../node-globals";
import { Buffer } from "buffer";
import BigNumber from "bignumber.js";
import { CborTag, Decoder } from "@stricahq/cbors";
import { Transaction, utils as tyUtils, types as tyTypes } from "@stricahq/typhonjs";
import { assertSameNetwork, type Cip30Api } from "./cip30";
import { mainnetSpendingBlocked } from "./mainnetGate";
import { walletOwnsOutput, walletOwnsRefScriptOutput } from "./ownUtxo";

type ProtocolParams = tyTypes.ProtocolParams;
type Input = tyTypes.Input;
type Output = tyTypes.Output;
type Token = tyTypes.Token;
type ShelleyAddress = tyTypes.ShelleyAddress;

/**
 * Coerce a CBOR-decoded integer to BigNumber, refusing anything that is not one.
 *
 * The input comes from the extension, i.e. from outside. `new BigNumber(String(undefined))`
 * is `NaN` and BigNumber does NOT throw on it — the NaN then flows into an input
 * amount, through the coin selection, and out as a malformed transaction or a
 * nonsense fee. Reject at the boundary so a broken wallet is a clear error, not
 * silent arithmetic damage.
 */
function coerceBig(v: unknown): BigNumber {
  const n =
    v instanceof BigNumber
      ? v
      : typeof v === "number"
        ? new BigNumber(v)
        : v && typeof (v as { toFixed?: (n: number) => string }).toFixed === "function"
          ? new BigNumber((v as { toFixed: (n: number) => string }).toFixed(0))
          : new BigNumber(String(v));
  if (!n.isFinite()) throw new Error("wallet returned a non-numeric amount in a UTxO");
  return n;
}

function decodeValue(value: unknown): { ada: BigNumber; tokens: Token[] } {
  if (!Array.isArray(value)) return { ada: coerceBig(value), tokens: [] };
  const [coin, multiasset] = value as [unknown, Map<Buffer, Map<Buffer, unknown>> | undefined];
  const tokens: Token[] = [];
  if (multiasset instanceof Map) {
    multiasset.forEach((names, policy) => {
      const policyId = Buffer.from(policy).toString("hex");
      names.forEach((qty, name) => {
        tokens.push({
          policyId,
          assetName: Buffer.from(name).toString("hex"),
          amount: coerceBig(qty),
        });
      });
    });
  }
  return { ada: coerceBig(coin), tokens };
}

/**
 * Decode a CIP-30 `getUtxos()` array (hex TransactionUnspentOutput) into typhon
 * `Input`s. Handles both legacy-array and Babbage-map output forms.
 *
 * Which UTxOs are kept is `walletOwnsOutput` (`ownUtxo.ts`), the rule the
 * indexer paths and the approval screen share: a reference script (Babbage key
 * 3) is skipped — spending it destroys code others may read by reference; a
 * datum (Babbage key 2, or the legacy third element, a datum hash) is kept when
 * the payment credential is a key — the ledger ignores the datum on a
 * key-locked input, and the LAMP drip-pot pays to key addresses under an inline
 * datum — and skipped when it is a script, which this wallet cannot witness.
 *
 * Duplicates are dropped by `txId#index`: a UTxO listed twice would be spent
 * twice in the same transaction, which the ledger rejects outright — better to
 * de-duplicate here than to hand the user an unexplainable submit failure.
 */
export function decodeUtxosToInputs(utxosHex: string[]): Input[] {
  return decodeOwnUtxosWhere(utxosHex, (f) => walletOwnsOutput(f));
}

/**
 * The wallet's reference-script UTxOs — the ones `decodeUtxosToInputs` drops
 * (`walletOwnsOutput` returns false), decoded here so the foreign-tx screen can
 * refuse a website that spends one. Never fed to the builder: these are kept
 * out of what can be spent on purpose, and spending one destroys published code.
 */
export function decodeOwnedRefScriptInputs(utxosHex: string[]): Input[] {
  return decodeOwnUtxosWhere(utxosHex, (f) => walletOwnsRefScriptOutput(f));
}

/** Decode a CIP-30 UTxO list, keeping the ones `keep` accepts. */
function decodeOwnUtxosWhere(
  utxosHex: string[],
  keep: (facts: { addressHex: string; datum: boolean; referenceScript: boolean }) => boolean,
): Input[] {
  const inputs: Input[] = [];
  const seen = new Set<string>();
  for (const hex of utxosHex) {
    const { value } = Decoder.decode(Buffer.from(hex, "hex"));
    const [input, output] = value as [[Buffer, number], unknown];
    const txId = Buffer.from(input[0]).toString("hex");
    const index = Number(input[1]);
    const ref = `${txId}#${index}`;
    if (seen.has(ref)) continue;

    let addrBuf: Buffer;
    let amountValue: unknown;
    let datum: boolean;
    let referenceScript: boolean;
    if (Array.isArray(output)) {
      // legacy: [address, value, ?datum_hash]
      addrBuf = Buffer.from(output[0] as Buffer);
      amountValue = output[1];
      datum = output.length >= 3;
      referenceScript = false;
    } else if (output instanceof Map) {
      // Babbage: {0: address, 1: value, 2: ?datum_option, 3: ?reference-script}
      addrBuf = Buffer.from(output.get(0) as Buffer);
      amountValue = output.get(1);
      datum = output.has(2);
      referenceScript = output.has(3);
    } else {
      throw new Error("unrecognised UTxO output format");
    }
    if (!keep({ addressHex: addrBuf.toString("hex"), datum, referenceScript })) continue;

    const { ada, tokens } = decodeValue(amountValue);
    const address = tyUtils.getAddressFromHex(addrBuf) as ShelleyAddress;
    seen.add(ref);
    inputs.push({ txId, index, amount: ada, tokens, address });
  }
  return inputs;
}

export type SendRequest = {
  toAddress: ShelleyAddress;
  lovelace: bigint;
  tokens?: Token[];
  changeAddress: ShelleyAddress;
  inputs: Input[];
  protocolParams: ProtocolParams;
  ttl: number;
};

export type BuiltTx = {
  transaction: Transaction;
  unsignedCbor: string;
  hash: string;
  fee: string;
};

/**
 * Does this self-built body name the chain whose address header is `header`
 * (0 testnets, 1 mainnet)? The builders never write body field 15, and this
 * reads the output addresses only. A withdrawal's reward account names a chain
 * too, but is not counted: a self-built withdrawal with no change output is
 * refused, which is stricter than the ledger needs and keeps one rule for every
 * self-built body. A body that names no chain is valid on every chain the same
 * keys live on, and a signature over it replays from preprod to mainnet. Both signing
 * chokepoints refuse it (`witnessesFor`, `signAndSubmitCip30`); bodies
 * from a website are read from their bytes instead (`requiredKeysFor`).
 */
export function bodyNamesNetwork(built: BuiltTx, header: number): boolean {
  return built.transaction.getOutputs().some((o) => {
    const a = o.address as { getNetworkId?: () => number };
    return typeof a.getNetworkId === "function" && a.getNetworkId() === header;
  });
}

/** Build a simple payment (ADA + optional native tokens). Returns unsigned CBOR. */
export function buildPaymentTx(req: SendRequest): BuiltTx {
  const output: Output = {
    address: req.toAddress,
    amount: new BigNumber(req.lovelace.toString()),
    tokens: req.tokens ?? [],
  };
  const tx = new Transaction({ protocolParams: req.protocolParams }).paymentTransaction({
    inputs: req.inputs,
    outputs: [output],
    changeAddress: req.changeAddress,
    ttl: req.ttl,
  });
  const built = tx.buildTransaction();
  return { transaction: tx, unsignedCbor: built.payload, hash: built.hash, fee: tx.getFee().toString() };
}

/**
 * Decode a CIP-30 witness-set CBOR into typhon VKeyWitnesses (map key 0).
 *
 * Key 0 may arrive two ways, and both are correct CBOR. A plain array is the
 * older encoding; from the Conway era a wallet may wrap the same array in
 * **tag 258**, the RFC 8742 set tag, because the ledger spec models a witness
 * set as a set. `@stricahq/cbors` surfaces the second form as a `CborTag`, not
 * an array — so a decoder that only checks `Array.isArray` reads a perfectly
 * good signature as "no signatures at all".
 *
 * That failure is silent and expensive: the caller merges zero witnesses,
 * rebuilds, and submits the *unsigned* body while everything upstream still
 * looks successful. Measured against `@stricahq/cbors`: tag-258 input decoded
 * to `CborTag`, and the old code returned `[]` for it.
 */
export function decodeVkeyWitnesses(witnessSetHex: string): tyTypes.VKeyWitness[] {
  const { value } = Decoder.decode(Buffer.from(witnessSetHex, "hex"));
  const key0 = value instanceof Map ? value.get(0) : undefined;
  // Tag 258 (RFC 8742 "set") wraps the same array a plain encoding gives directly.
  const set = key0 instanceof CborTag ? key0.value : key0;
  if (!Array.isArray(set)) return [];
  return (set as Array<[Buffer, Buffer]>).map(([publicKey, signature]) => ({
    publicKey: Buffer.from(publicKey),
    signature: Buffer.from(signature),
  }));
}

/**
 * CIP-30 signing: hand the unsigned tx to the extension for a partial sign,
 * merge the returned vkey witnesses, and submit. Returns the tx hash.
 *
 * `expectedNetworkId` is the CIP-30 network id captured when the wallet
 * connected (mainnet 1, any testnet 0). It is a REQUIRED parameter, not an
 * option: this is the one chokepoint every signing path in the app passes
 * through, so making it impossible to omit is what guarantees no flow can sign
 * against a wallet that silently switched networks. See `assertSameNetwork`.
 */
export async function signAndSubmitCip30(
  api: Cip30Api,
  built: BuiltTx,
  expectedNetworkId: number,
): Promise<string> {
  await assertSameNetwork(api, expectedNetworkId);
  // The host's mainnet switch (mainnetGate.ts), enforced at the chokepoint and
  // not only on the three screens. CIP-30 network id 1 and the wallet's own
  // network number 1 both mean mainnet, which is why the CIP-30 id is passed
  // straight in; if either numbering ever changes, this line must change with
  // it. The wallet has only been asked for its network id so far, never to sign.
  if (expectedNetworkId === 1 && mainnetSpendingBlocked(1)) throw new Error("mainnet_spending_blocked");
  // The extension holds the same keys on every chain, so a body that names
  // none is refused before it is asked to sign (`bodyNamesNetwork`). The CIP-30
  // network id is the address header, so it is passed straight in.
  if (!bodyNamesNetwork(built, expectedNetworkId)) throw new Error("sign_body_names_no_network");
  const witnessSetHex = await api.signTx(built.unsignedCbor, true);
  const witnesses = decodeVkeyWitnesses(witnessSetHex);
  // A wallet that returned from `signTx` without erroring has signed something.
  // Zero witnesses therefore means we failed to read what it sent, not that
  // there was nothing to read — and submitting here would put an unsigned body
  // on the wire while handing the caller a tx hash that looks like success.
  if (witnesses.length === 0) throw new Error("tx_no_witnesses_decoded");
  for (const w of witnesses) built.transaction.addWitness(w);
  const signed = built.transaction.buildTransaction();
  try {
    // Lower-case: the form this wallet stores and the indexer answers in. A
    // CIP-30 wallet may return capitals, and a hash kept in capitals is never
    // matched by the look-up that tells a sent transaction has landed.
    return (await api.submitTx(signed.payload)).toLowerCase();
  } catch (err) {
    // TxSendError.Refused (1) is the wallet declining to send: the transaction
    // never left, and saying so plainly is safe. Anything else — a node error,
    // a dropped connection, a timeout inside the extension — leaves the one
    // question that matters unanswered: did it go out or not? Answering that
    // with a bare "failed" is what makes people send the same money twice.
    if (err && typeof err === "object" && (err as { code?: unknown }).code === 1) throw err;
    throw new SubmitUncertainError(signed.hash, err);
  }
}

/**
 * The transaction was signed and handed over, but the submit did not come back
 * with an answer. It may be on the network already. The hash is the way out:
 * with it the user can look the transaction up before deciding to resend, which
 * is the only safe way to resolve the doubt.
 */
export class SubmitUncertainError extends Error {
  constructor(
    readonly txHash: string,
    override readonly cause: unknown,
  ) {
    super(`Transaction ${txHash} was signed, but its submission was not confirmed.`);
    this.name = "SubmitUncertainError";
  }
}
