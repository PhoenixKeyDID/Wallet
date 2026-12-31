/**
 * The node answered, and the answer was no.
 *
 * Its own module, with no imports, because four files need it and any of the
 * obvious homes would close an import cycle.
 *
 * ## Why this has to be a distinct type
 *
 * A submit ends one of two ways, and the wallet must not confuse them:
 *
 * - **Rejected.** The node read the transaction and refused it — bad inputs,
 *   expired TTL, fee too low. Nothing was recorded, no hash exists anywhere,
 *   and the person should fix the transaction and send again.
 * - **Unknown.** The bytes went out and no answer came back. It may be
 *   on-chain. Sending again is how the same amount leaves twice, so the screen
 *   locks and asks for the hash to be looked up.
 *
 * Before this type existed, the local-signing path put *both* into
 * `SubmitUncertainError`, because the only thing it had to go on was a string.
 * The result was the worse half of each: a preprod wallet whose transaction the
 * node had definitively rejected showed the lock, the alarm, and an instruction
 * to go look up a hash that **does not exist on any explorer**. A person who
 * does what that screen asks finds nothing, and learns that this notice means
 * nothing — which is exactly how the one real occurrence gets dismissed.
 *
 * ## The 4xx / 5xx line
 *
 * A `5xx` is the node or a proxy failing, and a failure on the way back
 * cannot tell you whether the transaction got through on the way in — so
 * `5xx` stays **unknown**, along with timeouts and dropped connections. The
 * split is deliberately on the side of caution: a rejection misread as
 * unknown costs one confusing screen, while an unknown misread as a
 * rejection invites a second payment.
 *
 * Within `4xx`, the same caution splits the statuses (issue #71):
 * `401/402/403/429` are the provider refusing the person's account before
 * forwarding anything — definite. A `400` is definite only when its body
 * names a ledger rule (the same `LEDGER_REASON` match the site's reason
 * reads), or is the one non-ledger 400 measured as pre-node (see
 * `MEASURED_PRE_NODE_400`): every other 400 body is unproven either way — a
 * proxy can answer `400` (`upstream connect error or disconnect/reset before
 * headers`) for bytes a node already read — so it counts as **unknown**, and
 * the hash is handed back to look up.
 */
export class SubmitRejectedError extends Error {
  constructor(
    /**
     * HTTP status from the submit endpoint — **4xx or 5xx**.
     *
     * It said "always 4xx", which was false and false in the direction that
     * costs money: both throw sites pass `res.status` for every non-ok reply.
     * A reader who believed it would take `instanceof SubmitRejectedError` as
     * enough and drop `isDefiniteRejection`, turning a 503 — a failure on the
     * way back, which says nothing about the way in — into "the node said no",
     * and inviting a second payment. Call `isDefiniteRejection` first.
     */
    readonly status: number,
    /** What the node said, already truncated by the caller. */
    readonly detail: string,
    /** Which endpoint answered, for a message a reader can act on. */
    readonly endpoint: string,
  ) {
    super(`${endpoint} → HTTP ${status}: ${detail}`);
    this.name = "SubmitRejectedError";
  }
}

/**
 * The one non-ledger 400 measured as never reaching a node (Koios,
 * `submittx`): its own backend failing to connect to one —
 * `TxCmdTxSubmitConnectionError: Network.Socket.connect: <socket: 14>: does
 * not exist (No such file or directory)` — for the same bytes that, a moment
 * earlier, got a real `ConwayIncompleteWithdrawals`. That body is definite:
 * the bytes were refused before any node read them.
 *
 * Anchored at the start and closed at `does not exist`, because it earns
 * "definite" only as the measured body itself: a proxy message that merely
 * quotes the words is one of the unproven ones.
 */
const MEASURED_PRE_NODE_400 =
  /^TxCmdTxSubmitConnectionError: Network\.Socket\.connect: .* does not exist/;

/**
 * "These inputs are gone" — which is also what a node answers when THIS
 * transaction already went through: a provider that forwards the bytes twice
 * gets the second copy refused for spending what the first one spent. The
 * refusal is real and still proves nothing about the payment, so it counts as
 * unknown and the person is asked to look the hash up before sending again.
 */
const INPUTS_ALREADY_SPENT = /BadInputsUTxO|inputs are spent|already been included/i;

/**
 * True when this error means the node definitively refused the transaction.
 *
 * A function rather than a bare `instanceof` at each call site: the status
 * check belongs with the type, and a caller that forgets it would treat a 5xx
 * as a rejection, which is the direction that loses money.
 *
 * The `400` half is decided by the body, not the status alone: a 400 body that
 * names no ledger rule and is not the one measured pre-node error
 * (`MEASURED_PRE_NODE_400`) may belong to bytes a node already read — a proxy
 * answering 400 after forwarding them. Reporting that as a rejection tells
 * the site the send failed, the site rebuilds the payment from other inputs,
 * and the person pays twice (issue #71). `401/402/403/429` stay definite:
 * those statuses are the provider refusing the person's account before
 * forwarding anything.
 */
export function isDefiniteRejection(err: unknown): err is SubmitRejectedError {
  if (!(err instanceof SubmitRejectedError)) return false;
  if (err.status < 400 || err.status >= 500) return false;
  // Before the status is looked at: a proxy may give the node's words any 4xx.
  if (INPUTS_ALREADY_SPENT.test(err.detail)) return false;
  if (err.status !== 400) return true;
  return MEASURED_PRE_NODE_400.test(err.detail) || ledgerNames(err.detail).length > 0;
}

/**
 * What a website is told when its `submitTx` was refused and the reply carries
 * no ledger reason the site could act on. Fixed on purpose: see
 * `rejectionReasonForSite`.
 */
export const PROVIDER_REFUSED_REASON = "the wallet's chain provider refused the request";

/**
 * Words that only the ledger's own rule failures use.
 *
 * Era-prefixed constructors (`ConwayIncompleteWithdrawals`,
 * `ConwayMempoolFailure`, `BabbageOutputTooSmallUTxO`), the `…UTxO` rule names
 * (`BadInputsUTxO`, `ValueNotConservedUTxO`, `FeeTooSmallUTxO`), the failures
 * named after the ledger rule that raised them, which carry that rule's name in
 * capitals (`MissingVKeyWitnessesUTXOW`, `StakeKeyNotRegisteredDELEG`), the two
 * names a failing script reports (`ValidationTagMismatch`, `PlutusFailure`),
 * and the two wrappers a node puts around them. Those inner names are the ones
 * a developer acts on: without them a missing signature, a failing script and
 * an unregistered stake key all read as the same `ConwayUtxowFailure`.
 *
 * The era prefix does not count when an era *type tag* follows or is part of
 * the word (`ConwayEra`, `ShelleyBasedEraConway`, `ShelleyToBabbageEraBabbage`,
 * `ConwayEraOnwardsConway`), nor for an era's value type (`MaryValue`) or a
 * redeemer's purpose tag (`ConwaySpending`, `ConwayMinting`…): tags travel
 * inside provider errors that also carry internal paths (`connection to
 * /ipc/node.socket refused`), and none of them names a rule.
 *
 * Every name must stand as a token of its own: a word glued to a letter,
 * digit, `_`, `.`, `/`, `-`, `@` or `=`, preceded by `:`, `\`, `&` or `?`, or
 * followed by `:` and a word — is part of a host name, a path, a URL or a
 * `key=value` pair (`ConwayRelay01_internal`, `/var/run/ShelleyHost/x`,
 * `C:\relays\ConwayRelay`, `?a=1&ConwayRelayHost`,
 * `user@ConwayHostPrimary:5432`, `upstream=ConwayRelayEuWest`,
 * `PgPrimary:cexplorer`) and gives nothing, and so does
 * `TxValidationErrorInCardanoMode`. A name followed by `: ` and a message
 * (`ConwayNodeUnavailable: dial tcp …`) still stands alone.
 *
 * The match is on the *shape* of a name, not on a list of the ledger's rules:
 * `ConwayNodeUnavailable` or `LedgerUTxO` standing alone would pass too, and
 * so would one quoted as a JSON value (`"upstream":"ConwayRelayEuWest"`) —
 * quotes cannot be refused, because real rule names arrive quoted in a JSON
 * body. That is why only the matched names reach the site
 * (`rejectionReasonForSite`), never the text around them: a provider message
 * that happens to hold a rule-shaped word gives the site that one word, never
 * the address or path next to it.
 *
 * The era set here is one of three in this file that stop at Conway: a new
 * epoch must join this one, `NESTING_WRAPPER` and `APPLY_TX_ERROR_AHEAD` in
 * the same change, or the new epoch's rule names stay home.
 */
const LEDGER_REASON =
  /(?<![\w./@:=\\&?-])(?:(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway)(?!(?:Spending|Minting|Certifying|Rewarding|Voting|Proposing)\b)(?![A-Za-z]*Era|[A-Za-z]*Value\b)[A-Z][A-Za-z]+|[A-Z][A-Za-z]*UTxO|[A-Z][A-Za-z]*[a-z](?:UTXOW|UTXOS|UTXO|DELEGS|DELEG|DELPL|POOL|GOVCERT|CERTS|CERT|GOV|LEDGERS|LEDGER|PPUP|MIR)|ApplyTxError|TxValidationError|ValidationTagMismatch|PlutusFailure)(?![\w./@=-]|:\w)/g;

/**
 * How many characters of a refused body the two submit paths keep (Koios in
 * `provider.ts`, the chain endpoint in `blockfrost.ts`). Shared so
 * `ledgerNames` knows when the last word may have been cut in half.
 */
export const SUBMIT_DETAIL_LIMIT = 300;

/**
 * The ledger rules that wrap another rule's failure: `ApplyTxError`, a rule's
 * `…Failure` that carries the failure of the rule below it
 * (`ConwayUtxowFailure (UtxoFailure (UtxosFailure (…`, `ConwayCertsFailure
 * (CertFailure (DelegFailure (…`), and the three bridges the ledger defines
 * between eras (`AlonzoInBabbageUtxoPredFailure`,
 * `AlonzoInBabbageUtxowPredFailure`, `ShelleyInAlonzoUtxowPredFailure`),
 * named one by one: a provider word of the same shape
 * (`SecretInHostUtxoPredFailure`) opens nothing.
 *
 * A closed set, unlike `LEDGER_REASON`: this decides whose *argument* is read,
 * and a provider's own `…Failure` (`ConwayRelayFailure`, `DbFailure`) must not
 * open one. `ConwayMempoolFailure` is left out on purpose: it carries free
 * text, not a rule.
 *
 * The era set here is one of three in this file that stop at Conway: a new
 * epoch must join this one, `LEDGER_REASON` and `APPLY_TX_ERROR_AHEAD` in the
 * same change, or the new epoch's wrappers stop opening.
 */
const NESTING_WRAPPER =
  /^(?:ApplyTxError|(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway)?(?:Utxow|Utxos|Utxo|Certs|Cert|Delegs|Deleg|Delpl|Pool|GovCert|Gov|Ledgers|Ledger|Ppup|Mir|Bbody)Failure|AlonzoInBabbageUtxoPredFailure|AlonzoInBabbageUtxowPredFailure|ShelleyInAlonzoUtxowPredFailure)$/;

/**
 * The ledger failures that carry no era prefix and no rule suffix, so
 * `LEDGER_REASON` cannot see them: the only names read from inside a wrapper
 * besides another wrapper and a name `LEDGER_REASON` accepts on its own.
 * A closed set, as `NESTING_WRAPPER` is: a rule left out reaches the site as
 * its wrapper alone, never as a provider's word.
 *
 * Every constructor of every `…PredFailure` type in cardano-ledger
 * (`eras/<era>/impl/src`, commit eccb3eaaa53a49a078d9183563e952d67b8b52a0) that
 * neither `LEDGER_REASON` nor `NESTING_WRAPPER` accepts, plus three names
 * that commit no longer defines and nodes still running an older ledger
 * print: `InvalidPolicyHash` (now `InvalidGuardrailsScriptHash`),
 * `TriesToForgeADA` and `MissingRequiredSigners`. `PoolMedataHashTooBig` is
 * spelled as the ledger spells it.
 */
const UNPREFIXED_RULE =
  /^(?:BodyRefScriptsSizeTooBig|CollateralContainsNonADA|CollectErrors|ConflictingCommitteeUpdate|ConflictingMetadataHash|DelegAccountAlreadyRegistered|DisallowedProposalDuringBootstrap|DisallowedVoters|DisallowedVotesDuringBootstrap|DuplicateGenesisVRFDELEG|ExpirationEpochTooSmall|ExtraRedeemers|GovActionsDoNotExist|HeaderProtVerTooHigh|IncorrectTotalCollateralField|InsufficientCollateral|InvalidBodyHashBBODY|InvalidGuardrailsScriptHash|InvalidMetadata|InvalidPolicyHash|InvalidPrevGovActionId|MIRNegativeTransfer|MIRNegativesNotCurrentlyAllowed|MIRProducesNegativeUpdate|MIRTransferNotCurrentlyAllowed|MalformedProposal|MalformedReferenceScripts|MalformedScriptWitnesses|MissingRedeemers|MissingRequiredDatums|MissingRequiredSigners|MissingTxBodyMetadataHash|MissingTxMetadata|NoCollateralInputs|NotAllowedSupplementalDatums|OutputBootAddrAttrsTooBig|OutsideForecast|PPUpdateWrongEpoch|PPViewHashesDontMatch|PoolMedataHashTooBig|ProposalCantFollow|ProposalDepositIncorrect|ProposalProcedureNetworkIdMismatch|ProposalReturnAccountDoesNotExist|ScriptIntegrityHashMismatch|TooManyCollateralInputs|TooManyExUnits|TreasuryWithdrawalReturnAccountsDoNotExist|TreasuryWithdrawalsNetworkIdMismatch|TriesToForgeADA|UnelectedCommitteeVoters|UnspendableUTxONoDatumHash|UpdateFailure|VRFKeyHashAlreadyRegistered|VotersDoNotExist|VotingOnExpiredGovAction|WrongBlockBodySizeBBODY|WrongNetwork|WrongNetworkInTxBody|WrongNetworkWithdrawal|ZeroTreasuryWithdrawals)$/;

/**
 * How `ApplyTxError (` opens in a node body: right behind
 * `ShelleyTxValidationError` and the era tag, nothing between. The era is a
 * closed set, so `ShelleyBasedEraKoios (` opens nothing — and the era set is
 * one of three in this file that stop at Conway: a new epoch must join this
 * one, `LEDGER_REASON` and `NESTING_WRAPPER` in the same change, or the new
 * epoch's `ApplyTxError (` stays closed. This is a test of shape, not of
 * origin: a provider that writes the node's words exactly can still open the
 * wrapper, and what keeps its own words home then is that a name inside must
 * be a known rule.
 */
const APPLY_TX_ERROR_AHEAD =
  /(?<![\w./@:=\\&?-])ShelleyTxValidationError ShelleyBasedEra(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway) \($/;

/**
 * A name, then ` (`, then the constructor inside it. The inner name is a
 * lookahead, so the next match can start on it: `A (B (C` gives `A→B`, then
 * `B→C`.
 *
 * The inner one is the failure a ledger rule raised, read from where the node
 * puts it rather than from its spelling. `InsufficientCollateral`,
 * `WrongNetwork`, `PPViewHashesDontMatch`, `MissingRedeemers` carry no era
 * prefix and no rule suffix, and they are what tells one rejection from
 * another. It counts only when the outer name was itself accepted (by
 * `LEDGER_REASON`, or as the inner name of an accepted wrapper) and is a
 * `NESTING_WRAPPER`. So the chain is walked from the outside in, and
 * `DbFailure (Postgres10 …)` or `ConwayRelayFailure (Koios …)` gives nothing,
 * even after a real `ApplyTxError` in the same body.
 *
 * The inner name is letters only and stands as a token by the same rules as
 * `LEDGER_REASON`, so a numbered host (`ConwayUtxowFailure (ConwayRelay01)`)
 * or a `host:database` pair (`ConwayUtxowFailure (PgPrimary:cexplorer)`)
 * gives nothing. A letters-only word passes that test, and every wrapper that
 * also stands alone as a name (`ApplyTxError`, and each era-prefixed one:
 * `ConwayUtxowFailure`, `BabbageUtxowFailure`, `ConwayLedgerFailure`,
 * `AlonzoInBabbageUtxoPredFailure`) can be written by a provider with any word
 * behind it. So the inner name must also be one `UNPREFIXED_RULE` knows, or a
 * `NESTING_WRAPPER`, or a name `LEDGER_REASON` accepts on its own:
 * `ConwayUtxowFailure (KoiosPrimaryReplica)` gives only the wrapper.
 */
const WRAPPED_RULE = /(?<![\w./@:=\\&?-])([A-Z][A-Za-z]*) \((?=([A-Z][A-Za-z]*)(?![\w./@=-]|:\w))/g;

/**
 * Ledger rule names in `detail`, each once, in the order they appear.
 *
 * A body cut at `SUBMIT_DETAIL_LIMIT` may end inside a word, and the trailing
 * guard matches at the end of the string, so `…ValidationTa` would pass as a
 * name. When the body is that long, a name that touches its end is dropped.
 *
 * `ApplyTxError` opens its wrapper only right behind
 * `ShelleyTxValidationError ShelleyBasedEra<Era> (` (`APPLY_TX_ERROR_AHEAD`).
 * Like the era-prefixed wrappers it stands alone as a name, and unlike them
 * nothing in its spelling ties it to the ledger, so a provider's own message
 * can carry the word with any word in brackets behind it: measured, `upstream ApplyTxError
 * (KoiosPrimaryReplica) at pg` and `ApplyTxError (UtxoFailure
 * (InternalRelaySecret))` reached the site as `HTTP 400: ApplyTxError
 * KoiosPrimaryReplica` and `… UtxoFailure InternalRelaySecret`. Every
 * measured node body that wraps in `ApplyTxError (` carries
 * `ShelleyTxValidationError` ahead of the wrapper (`… ShelleyTxValidationError
 * ShelleyBasedEraConway (ApplyTxError (…`), so that is what earns the
 * wrapper, and only right ahead of it: the same word after the wrapper, or
 * earlier in the body with other text between, earns nothing. The cardano-submit-api JSON body carries no `ApplyTxError (` at
 * all: its `error` list starts at the era's own wrapper (`ConwayUtxowFailure
 * (…`), which opens without this gate, and its `"kind":
 * "ShelleyTxValidationError"` comes after that list, where it earns nothing
 * and goes out as one more name. Without it the wrapper
 * stays closed: the names that stand on their own still travel (`ApplyTxError
 * (ConwayUtxowFailure (BadInputsUTxO` gives all three), and a chain that hangs
 * only off the lone `ApplyTxError` stays home with it.
 */
function ledgerNames(detail: string): string[] {
  const accepted = new Map<number, string>();
  for (const m of detail.matchAll(LEDGER_REASON)) accepted.set(m.index, m[0]);
  for (const m of detail.matchAll(WRAPPED_RULE)) {
    if (accepted.get(m.index) === m[1] && NESTING_WRAPPER.test(m[1])) {
      if (m[1] === "ApplyTxError" && !APPLY_TX_ERROR_AHEAD.test(detail.slice(0, m.index))) continue;
      const innerAt = m.index + m[1].length + 2;
      const inner = m[2];
      if (!(NESTING_WRAPPER.test(inner) || UNPREFIXED_RULE.test(inner) || accepted.get(innerAt) === inner)) continue;
      accepted.set(innerAt, inner);
    }
  }
  const found = [...accepted].sort((a, b) => a[0] - b[0]);
  const cut = detail.length >= SUBMIT_DETAIL_LIMIT;
  const whole = found.filter(([at, name]) => !(cut && at + name.length === detail.length));
  return [...new Set(whole.map(([, name]) => name))];
}

/**
 * The reason a website receives for a definite rejection.
 *
 * When the body names **ledger** rules, the site gets those names, each once,
 * in the order they appear in the body (`ShelleyTxValidationError ApplyTxError
 * ConwayUtxowFailure FeeTooSmallUTxO`) — the one thing its developer can act
 * on — and none of the text between them. That loses information, not only
 * words. Some of the dropped arguments are this transaction's own data, which
 * the site already has, but others are the ledger's own findings, and they go
 * with them: `FeeTooSmallUTxO (Mismatch {supplied = Coin 170000, required =
 * Coin 171234})` reaches the site without the required fee the ledger worked
 * out, and a `PlutusFailure` without its script trace. The names tell the
 * site which rule to fix; the numbers and the trace stay in the wallet's own
 * copy of the error. Any other words in the body are the provider's. A body
 * with no such name gets a fixed sentence, as does:
 *
 * - 401/403 an invalid or revoked project token, 402 a plan limit, 429 a rate
 *   limit. That body describes the person's account with the provider, not the
 *   transaction.
 * - A 400 that is not the ledger. The status alone does not say the node read
 *   anything: Koios was measured answering **400** with
 *   `TxCmdTxSubmitConnectionError: Network.Socket.connect: <socket: 14>: does
 *   not exist` — its own backend failing to reach a node — for the same bytes
 *   that, a moment earlier, got a real `ConwayIncompleteWithdrawals`. Passing
 *   that through tells a website how the wallet's provider is wired inside.
 *
 * The endpoint label is left out for every status. `message` starts with it
 * (`Koios /submittx`, `Chain endpoint /tx/submit`), and that tells the site
 * which provider this wallet uses and whether it is a custom one. The full
 * `message` stays available to the wallet's own code.
 *
 * This shapes the text only. Whether an error is a rejection at all is still
 * `isDefiniteRejection`'s call, made before this is reached, and that call
 * reads the body of a 400, not the status alone: a 400 that names no ledger
 * rule and is not the measured socket error is *unknown* and never reaches
 * here. A ledger refusal that a proxy turns into a 5xx
 * stays *unknown* — the direction that cannot cost a second payment.
 */
export function rejectionReasonForSite(err: SubmitRejectedError): string {
  if (err.status !== 400) return PROVIDER_REFUSED_REASON;
  const names = ledgerNames(err.detail);
  if (names.length === 0) return PROVIDER_REFUSED_REASON;
  return `HTTP 400: ${names.join(" ")}`;
}
