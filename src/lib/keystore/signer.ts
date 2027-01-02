/**
 * Local signing — the in-page counterpart to `signAndSubmitCip30`.
 *
 * The two paths deliberately converge: both take the same `BuiltTx`, both end
 * by merging vkey witnesses into the same `Transaction` and submitting the same
 * bytes. Only the source of the signature differs. That is what keeps the send,
 * staking and governance builders from having to know which mode is in use.
 *
 * ## Signing exactly the required keys, and no more
 *
 * The fee was computed while building, from the number of witnesses the
 * transaction expects. Adding an extra witness makes the transaction bigger
 * than the fee paid for, and the node rejects it; missing one makes it
 * invalid. So the signer does not guess and does not sign "everything it
 * owns" — it asks the builder, via `getRequiredWitnesses()`, which key hashes
 * need a signature, and answers exactly those.
 *
 * If a required hash is not one of ours, that is a bug or a tampered
 * transaction, and it fails loudly rather than producing a half-signed
 * transaction that dies at the node with an opaque error.
 */
import { Buffer } from "buffer";
import type { types as tyTypes } from "@stricahq/typhonjs";
import type { BuiltTx } from "../cardano/tx";
import { bodyNamesNetwork, SubmitUncertainError } from "../cardano/tx";
import { KoiosBaseError } from "../cardano/provider";
import { isDefiniteRejection } from "../cardano/submitError";
import type { Account } from "./derive";
import { mainnetSpendingBlocked } from "../cardano/mainnetGate";
import { toNetworkId, type PhoenixNetwork } from "../cardano/address";

export class LocalSignError extends Error {
  constructor(
    readonly key: string,
    readonly detail?: string,
  ) {
    super(detail ? `${key}: ${detail}` : key);
    this.name = "LocalSignError";
  }
}

/**
 * Produce the vkey witnesses this transaction requires, using the account's
 * in-memory keys. Pure: it does not mutate the transaction.
 *
 * Exported, so a host with its own screen can call it without
 * `signAndSubmitLocal`. Both refusals therefore live here, where the keys are
 * used, and hold for every caller.
 */
export function witnessesFor(built: BuiltTx, account: Account): tyTypes.VKeyWitness[] {
  // The host's mainnet switch, enforced where the keys are used and not only
  // on the three screens. A host that builds its own screen from the exported
  // builders would otherwise sign on mainnet with the switch off.
  if (mainnetSpendingBlocked(account.network)) {
    throw new LocalSignError("mainnet_spending_blocked");
  }

  assertBodyNamesNetwork(built, account.network);

  const required = [...built.transaction.getRequiredWitnesses().keys()];
  if (required.length === 0) throw new LocalSignError("sign_no_required_witnesses");

  const bodyHash = Buffer.from(built.hash, "hex");
  if (bodyHash.length !== 32) throw new LocalSignError("sign_bad_body_hash");

  return required.map((keyHashHex) => {
    const prv = account.keyByHash.get(keyHashHex);
    if (!prv) throw new LocalSignError("sign_key_not_in_wallet", keyHashHex);
    return {
      publicKey: prv.toPublicKey().toBytes(),
      signature: prv.sign(bodyHash),
    };
  });
}

/**
 * Refuse a body that would be valid on a chain other than the account's.
 *
 * One seed holds the same keys on every network; only the address header
 * differs. The builders never write body field 15 (network id), so this
 * looks for the chain in the output addresses — which the ledger checks
 * against the chain it runs on. (A reward account in a withdrawal names it
 * too; `bodyNamesNetwork` says why that is not counted.) A body with no output
 * on the account's network is refused here. typhon produces one when the inputs cover the outputs and fee exactly, and
 * when the change is both under 2 ADA and no more than the minimum UTxO plus
 * the fee (it moves the whole remainder into the fee). A read source that hands back a mainnet UTxO
 * ref against the preprod address with the same key hash can steer a
 * delegation or vote into exactly that shape. Signed on preprod, it replays
 * on mainnet: the inputs are spent as fee and the stake key's pool or DRep
 * changes there.
 *
 * So the signer requires at least one Shelley-type output on the account's
 * own network. The change output of every self-built body is one, so honest
 * bodies pass; the cost is that a wallet too small to keep a change output
 * gets a refusal instead of a transaction that spends its last ADA as fee.
 *
 * Preprod and preview share the testnet header, so this separates mainnet
 * from the test chains and not the test chains from each other.
 */
export function assertBodyNamesNetwork(built: BuiltTx, network: PhoenixNetwork): void {
  if (!bodyNamesNetwork(built, toNetworkId(network))) throw new LocalSignError("sign_body_names_no_network");
}

/** How the signed bytes reach the network. Injected so tests never touch it. */
export type Submitter = (signedCborHex: string) => Promise<string>;

/**
 * Sign with local keys and submit.
 *
 * `expectedNetwork` mirrors the guard on the CIP-30 path. There is no
 * extension to drift out from under us here, but the account itself is bound
 * to a network at derivation time (its addresses carry the network tag), and a
 * mismatch means the UI is about to send a transaction built for one chain
 * signed by an account belonging to another. Refusing costs nothing.
 */
export async function signAndSubmitLocal(
  built: BuiltTx,
  account: Account,
  expectedNetwork: number,
  submit: Submitter,
): Promise<string> {
  if (account.network !== expectedNetwork) {
    throw new LocalSignError(
      "sign_network_mismatch",
      `account=${account.network} expected=${expectedNetwork}`,
    );
  }
  // `witnessesFor` refuses a blocked mainnet and a body that names no network.
  // It runs after the network check, so a mismatch is still named as one.
  for (const w of witnessesFor(built, account)) built.transaction.addWitness(w);
  const signed = built.transaction.buildTransaction();

  try {
    return await submit(signed.payload);
  } catch (err) {
    // A node that read the transaction and refused it is not an unknown
    // outcome — nothing was recorded and no hash exists. Wrapping it as
    // uncertain locked the screen and sent the reader to look up a hash that is
    // on no explorer; the CIP-30 path already filtered its one equivalent case
    // (`code === 1`, user declined) and this one filtered nothing. What counts
    // as refused is `isDefiniteRejection`'s call, body included: a 400 that
    // names no ledger rule may belong to bytes a node already read, so it goes
    // below with the hash.
    if (isDefiniteRejection(err)) throw err;
    // Thrown while working out where to send, before a byte leaves. There is no
    // hash to look up: nothing was sent.
    if (err instanceof KoiosBaseError) throw err;
    // Everything else: a submit whose outcome is unknown must hand back the
    // hash, because resending blind is how people pay twice. There is no "user
    // declined" case here — the user already confirmed, and nothing else can
    // decline on their behalf.
    throw new SubmitUncertainError(signed.hash, err);
  }
}
