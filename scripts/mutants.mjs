/**
 * Mutation runs for the guards that decide what a wallet screen may claim.
 *
 * Why this file exists rather than a sentence in a commit message: "each guard
 * was re-broken and the tests went red" is a claim about work nobody else can
 * repeat. It ages into folklore — the guard gets refactored, the test that was
 * supposedly pinning it stops pinning anything, and the sentence stays true-
 * sounding. A list of exact edits, runnable on demand, is the difference
 * between a claim and evidence.
 *
 * It also answers a sharper question than "do the tests pass". A red test at a
 * guard does not prove that test pins the guard: the case can slide past the
 * line it names and die at the *next* one, printing the right colour for the
 * wrong reason. Deleting the guard and watching a specific test go red is the
 * measurement that distinguishes those.
 *
 * Deliberately NOT named `check:*` and NOT run in CI. Each mutation is a full
 * test run, and a gate slow enough to be skipped is a gate that gets skipped.
 * Run it when touching one of these guards:
 *
 *     node scripts/mutants.mjs
 *     node scripts/mutants.mjs "signer:"   # only mutants whose name contains this
 *
 * A mutation that stays GREEN is the finding. It means the guard on that line
 * can be removed without a single test objecting.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { classifyRun } from "./lib/classify-run.mjs";
import { createTypechecker } from "./lib/typecheck-mutant.mjs";
import { restoreOnExit, runCollected } from "./lib/restore-on-exit.mjs";
import { constants as osConstants } from "node:os";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const HISTORY = "src/lib/cardano/history.ts";
const PRICE = "src/lib/cardano/price.ts";
const SEND = "src/components/wallet/SendPanel.tsx";
const STAKING = "src/components/wallet/StakingPanel.tsx";
// The library read the withdraw door decides from.
const STAKING_LIB = "src/lib/cardano/staking.ts";
const GOV = "src/components/wallet/GovernancePanel.tsx";
const TABS = "src/components/wallet/WalletTabs.tsx";
// What the delegation waiting lines decide from: when "waiting" becomes "not
// seen", and when a sent vote delegation can no longer land.
const FEEDBACK = "src/components/wallet/delegationFeedback.ts";
const VOTE_STORE = "src/components/wallet/voteDelegationStore.ts";
const GOV_LIB = "src/lib/cardano/governance.ts";
const PROVIDER = "src/lib/cardano/provider.ts";
const BLOCKFROST = "src/lib/cardano/blockfrost.ts";
const TX_SUMMARY = "src/lib/cardano/txSummary.ts";
// Whether a site's transaction trades with a contract, so the screen can say
// the price was not checked.
const SWAP_PRICE = "src/lib/cardano/swapPrice.ts";
// The two screens where a token name is the last thing read before signing.
// Their helpers were pinned long before the screens were: reverting a screen
// to the bare name left every helper test green until these were rendered.
const REVIEW_OUTPUT = "src/components/wallet/ReviewOutput.tsx";
const CONFIRM_GATE = "src/components/wallet/ConfirmGate.tsx";
const TX_SUMMARY_VIEW = "extension/src/TxSummaryView.tsx";
const CONNECTED_SITES = "src/components/wallet/ConnectedSitesCard.tsx";
const STORE = "src/components/wallet/uncertainStore.ts";
// Round six: the store-readiness work. A phrase on the clipboard, the web
// page's sentences inside the extension, and the stylesheet gate.
const SEED_STEP = "src/components/wallet/SeedPhraseStep.tsx";
const PANEL = "src/components/wallet/LocalWalletPanel.tsx";
const TESTNET_BADGE = "src/components/wallet/TestnetBadge.tsx";
const CSS_GATE = "scripts/check-popup-css.mjs";
const LOCALES_GATE = "scripts/check-locales.mjs";
const BALANCE = "src/components/wallet/BalanceView.tsx";
const POPUP_CSS = "extension/src/popup.css";
const COPY_BTN = "src/components/CopyBtn.tsx";
const WALLET_HUB = "src/components/wallet/WalletHub.tsx";
const CUSTODY = "src/components/wallet/PhoenixCustodyPanel.tsx";
// The copy-button guard's own lists, which a mutant edits the way an author
// would to make a new component look declared.
const COPY_GUARD_TEST = "src/components/wallet/__tests__/SeedPhraseStep.test.tsx";
const COPYABLE_ANCHOR = '    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: watched",';
const FORWARDS_ANCHOR = '    "src/components/wallet/WalletTabs.tsx#WalletTabs: port",\n  ];';
const PENDING = "extension/background/pending.ts";
const SIGN_FOREIGN = "src/lib/keystore/signForeign.ts";
// The raw-byte CBOR walker whose key identity must match what the decoder
// collapses: revert any branch to raw bytes and a non-canonical duplicate the
// decoder folds slips past, which the dup-key suite must catch.
const CBOR_DUP = "src/lib/cardano/cborDupKeys.ts";
// The one helper both the screen and the signer read a Conway set through
// (issue #60): a plain array or the same array under tag 258, nothing else.
const CBOR_SET = "src/lib/cardano/cborSet.ts";
const UTXO_CBOR = "src/lib/cardano/utxoCbor.ts";
const APPROVE = "extension/src/approve.tsx";
const SUBMIT_ERROR = "src/lib/cardano/submitError.ts";
const UTXO_SELECT = "src/lib/cardano/utxoSelect.ts";
const SIGN_DATA = "src/lib/keystore/signData.ts";
const RIGHT_TO_LEFT_FILE = "src/lib/cardano/rightToLeft.ts";
const ATTACHED_DATA = "src/lib/cardano/attachedData.ts";
const NETWORK_OPTIONS = "src/components/wallet/networkOptions.ts";
const WATCH_ONLY = "src/components/wallet/WatchOnlyPanel.tsx";
const SIGNER_FILE = "src/lib/keystore/signer.ts";
const WORKER = "extension/background/worker.ts";
// The grant record the worker checks and the popup's Settings revokes from,
// and the Settings card that lists it.
const GRANTS = "extension/background/grants.ts";
const SITES_CARD = "src/components/wallet/ConnectedSitesCard.tsx";
const DATA_SIGN_VIEW = "extension/src/DataSignView.tsx";
// The one rule for which outputs at the wallet's addresses are its own money,
// and the CIP-30 path that reads UTxOs back from another wallet.
const OWN_UTXO = "src/lib/cardano/ownUtxo.ts";
const TX = "src/lib/cardano/tx.ts";
// A gate is worth mutating too. "Is this guard pinned" and "is the thing that
// checks the guard pinned" are different questions, and the second one has gone
// unanswered here before: two table rows named after a detector were going red
// because a *count* elsewhere fell, not because the detector did its job.
const NOTICE_TEST = "src/components/wallet/__tests__/moneyNotice.test.ts";
const CLASSIFY_RUN = "scripts/lib/classify-run.mjs";
// The packaging gate and the build step for the two scripts that run inside a
// website. Both went wrong together once: the build emitted ES modules, the
// gate allowed exactly that import, and Chrome refused the file.
const PKG_GATE = "scripts/check-extension-package.mjs";
const EXT_VITE = "extension/vite.config.ts";
const WALLET_LIB = "src/lib/wallet.ts";
const IMPORTED_PANEL = "src/components/wallet/ImportedWalletsPanel.tsx";
const CHAIN_ENV = "src/lib/cardano/chainEnv.ts";
// The host switch that keeps send, staking and governance off on mainnet.
const MAINNET_GATE = "src/lib/cardano/mainnetGate.ts";
const DERIVE = "src/lib/keystore/derive.ts";
const STORAGE = "src/lib/keystore/storage.ts";
const DID_SLOT = "src/lib/keystore/didSlot.ts";
const ACCOUNT_BACKUP = "src/lib/keystore/accountBackup.ts";
const PHOENIX_ACCOUNT = "src/components/wallet/phoenixAccount.ts";
const PHOENIX_CARD = "src/components/wallet/PhoenixAccountCard.tsx";
const SESSION = "src/lib/keystore/session.ts";
const TESTS = [
  "src/lib/cardano/__tests__/attachedData.test.ts",
  "src/components/wallet/__tests__/networkOptions.test.ts",
  "src/components/wallet/__tests__/WatchOnlyPanel.notSetUp.test.tsx",
  "src/components/wallet/__tests__/LocalWalletPanel.switch.test.tsx",
  "src/lib/cardano/__tests__/koiosBase.test.ts",
  "src/lib/cardano/__tests__/koiosTruncation.test.ts",
  // A build-time key with no base: refused, never sent to a vendor default.
  "src/lib/cardano/__tests__/chainEnv.test.ts",
  "extension/manifestForBuild.test.ts",
  "src/lib/cardano/__tests__/history.test.ts",
  "src/lib/cardano/__tests__/price.test.ts",
  "src/components/wallet/__tests__/moneyNotice.test.ts",
  "src/components/wallet/__tests__/uncertainStore.test.ts",
  "src/lib/cardano/submitError.test.ts",
  "src/lib/keystore/__tests__/keystore.test.ts",
  "src/lib/cardano/__tests__/txSummary.test.ts",
  "src/lib/cardano/__tests__/swapPrice.test.ts",
  "src/components/wallet/__tests__/ReviewOutput.test.tsx",
  "extension/src/__tests__/TxSummaryView.test.tsx",
  "src/components/wallet/__tests__/SeedPhraseStep.test.tsx",
  "src/components/wallet/__tests__/LocalWalletPanel.context.test.tsx",
  "src/components/wallet/__tests__/LocalWalletPanel.popup.test.tsx",
  "src/components/wallet/__tests__/LocalWalletPanel.safety.test.tsx",
  // The shipped restore lock, and the note older wallets get beside it.
  "src/components/wallet/__tests__/LocalWalletPanel.restoreLock.test.tsx",
  "src/components/wallet/__tests__/Cip30Panel.balance.test.tsx",
  // Where the extension's banners sit relative to the popup's tab bar.
  "extension/src/__tests__/toast.test.ts",
  "scripts/__tests__/checkPopupCss.test.ts",
  "scripts/__tests__/checkLocales.test.ts",
  "extension/background/__tests__/pending.test.ts",
  "src/lib/keystore/__tests__/foreignTxAttack.test.ts",
  "src/lib/cardano/__tests__/cborDupKeys.test.ts",
  "src/lib/cardano/__tests__/utxoCbor.test.ts",
  "src/lib/keystore/__tests__/extensionApprove.test.tsx",
  "src/lib/keystore/__tests__/dripPotClaim.test.ts",
  "src/lib/keystore/__tests__/signData.test.ts",
  "src/lib/cardano/__tests__/utxoSelect.test.ts",
  "src/lib/cardano/__tests__/ownUtxo.test.ts",
  "src/lib/cardano/__tests__/blockfrost.test.ts",
  "src/lib/cardano/__tests__/e2e-journey.test.ts",
  "src/lib/keystore/__tests__/signForeign.test.ts",
  // Clear signing of foreign withdrawals, votes, proposals and script inputs.
  "src/lib/keystore/__tests__/foreignActions.test.ts",
  "src/lib/keystore/__tests__/foreignMint.test.ts",
  // Conway sets read bare or under tag 258, on the screen and in the signer.
  "src/lib/keystore/__tests__/tag258Sets.test.ts",
  "extension/background/__tests__/worker.test.ts",
  "extension/background/__tests__/grants.test.ts",
  // The worker as the grant record's one writer, through its message listener.
  "extension/background/__tests__/worker.grants.test.ts",
  "extension/src/__tests__/DataSignView.test.tsx",
  "scripts/__tests__/classifyRun.test.ts",
  "scripts/__tests__/checkExtensionPackage.test.ts",
  "extension/pageWorldBuild.test.ts",
  "src/components/wallet/__tests__/StakingPanel.withdraw.test.tsx",
  "src/lib/cardano/__tests__/stakeAccountState.test.ts",
  // The Delegate-while-loading refusal, and the in-flight vote delegation as
  // both tabs read it across a tab switch.
  "src/components/wallet/__tests__/StakingPanel.delegation.test.tsx",
  "src/components/wallet/__tests__/StakingPanel.voteGate.test.tsx",
  // The sent vote delegation found by its hash.
  "src/components/wallet/__tests__/delegationFeedback.test.ts",
  "src/lib/cardano/__tests__/txSeen.test.ts",
  // The in-flight vote delegation kept across a lock and a reload, and the
  // Governance tab's DRep read across a network switch.
  "src/components/wallet/__tests__/voteDelegationStore.test.ts",
  "src/components/wallet/__tests__/GovernancePanel.delegate.test.tsx",
  // The vote-delegation read refusing a row without its DRep field.
  "src/lib/cardano/indexer-errors.test.ts",
  // A tick or a typed tail made right after a review appears, and the re-arm
  // when the review switches to another destination.
  "src/components/wallet/__tests__/ConfirmGate.rearm.test.tsx",
  // #68 point 4: attach fields refused before signing, and the sentence shown.
  "src/lib/keystore/__tests__/importedWallet.test.ts",
  "src/components/wallet/__tests__/ImportedWalletsPanel.test.tsx",
  // The mainnet switch: its literal-true rule, and the three screens it blocks.
  "src/lib/cardano/__tests__/mainnetGate.test.ts",
  "src/components/wallet/__tests__/MainnetGate.panels.test.tsx",
  // #101: the CIP-30 signer's own mainnet refusal lives in this file.
  "src/lib/cardano/__tests__/connect-guard.test.ts",
  // #6: a custody balance shown only when the backend read it.
  "src/components/wallet/__tests__/PhoenixCustodyPanel.test.tsx",
  // The child derivation against another implementation, and the older record
  // that keeps the one it was made with.
  "src/lib/keystore/__tests__/derivation.test.ts",
  "src/lib/keystore/__tests__/storage-context.test.ts",
  "src/lib/keystore/__tests__/storage.idb.test.ts",
  "src/lib/keystore/__tests__/session.test.ts",
  // What an indexer may claim: protocol parameters, deposits, the chain tip.
  "src/lib/cardano/__tests__/hostile-page.test.ts",
  "src/lib/cardano/__tests__/epochParams.test.ts",
  "src/components/wallet/__tests__/SendPanel.scriptRecipient.test.tsx",
  // The Phoenix account: the copy kept there, and opening with the DID.
  "src/components/wallet/__tests__/LocalWalletPanel.phoenixAccount.test.tsx",
  "src/lib/keystore/__tests__/phoenixAccount.test.ts",
];

/**
 * Each entry deletes or reverts exactly one guard. `from` must appear once —
 * if a refactor moves the code, this file fails loudly rather than quietly
 * measuring nothing, which is the failure mode it was written to prevent.
 */
const MUTANTS = [
  {
    name: "batch-0102: the settings picker offers Preview regardless",
    file: PANEL,
    from: "{offersPreview(account.network) && <option",
    to: "{offersPreview(account.network) /* MUT_PREVIEW_SETTINGS */ !== null && <option",
    marker: "MUT_PREVIEW_SETTINGS",
  },
  {
    name: "batch-0102: the popup's new-wallet picker offers Preview regardless",
    file: PANEL,
    from: "{offersPreview(network) && <option value={2}>{t(\"popup_net_preview\")}",
    to: "{offersPreview(network) /* MUT_PREVIEW_POPUP */ !== null && <option value={2}>{t(\"popup_net_preview\")}",
    marker: "MUT_PREVIEW_POPUP",
  },
  {
    name: "batch-0102: the web page's new-wallet picker offers Preview regardless",
    file: PANEL,
    from: "{offersPreview(network) && <option value={2}>{t(\"network_preview\")}",
    to: "{offersPreview(network) /* MUT_PREVIEW_WEB */ !== null && <option value={2}>{t(\"network_preview\")}",
    marker: "MUT_PREVIEW_WEB",
  },
  {
    name: "batch-0102: attached data is shown without checking it against the signed hash",
    file: ATTACHED_DATA,
    from: "if (toHex(blake2b256(raw)) !== Buffer.from(committed).toString(\"hex\")) return",
    to: "if (false /* MUT_AUX_HASH */) return",
    marker: "MUT_AUX_HASH",
  },
  {
    name: "batch-0102: attached data with no hash in the body is shown as if signed",
    file: ATTACHED_DATA,
    from: "if (!span || !(committed instanceof Uint8Array)) return { readable: false };",
    to: "if (!span) return { readable: false };\n    if (!(committed instanceof Uint8Array)) return { readable: true, bytes: span[1] - span[0], ...read(aux) }; /* MUT_AUX_NO_HASH */",
    marker: "MUT_AUX_NO_HASH",
  },
  {
    name: "batch-0102: a hash with no data behind it goes unsaid",
    file: ATTACHED_DATA,
    from: "if (aux === null && committed === undefined) return null;",
    to: "if (aux === null /* MUT_AUX_MISSING */) return null;",
    marker: "MUT_AUX_MISSING",
  },
  {
    name: "batch-0102: attached data of any size is printed",
    file: ATTACHED_DATA,
    from: "if (raw.length > MAX_BYTES) return",
    to: "if (false /* MUT_AUX_SIZE */) return",
    marker: "MUT_AUX_SIZE",
  },
  {
    name: "batch-0102: attached text can close its own quote",
    file: ATTACHED_DATA,
    from: "if (c === '\"' ||",
    to: "if ((false /* MUT_AUX_QUOTE */ && c === '\"') ||",
    marker: "MUT_AUX_QUOTE",
  },
  {
    name: "batch-0102: attached text shows characters that draw as nothing",
    file: ATTACHED_DATA,
    from: " && !INVISIBLE.test(c)",
    to: " /* MUT_AUX_INVISIBLE */",
    marker: "MUT_AUX_INVISIBLE",
  },
  {
    name: "batch-0102: attached text shows right-to-left letters",
    file: ATTACHED_DATA,
    from: " && !RIGHT_TO_LEFT.test(c)",
    to: " /* MUT_AUX_RTL */",
    marker: "MUT_AUX_RTL",
  },
  {
    name: "batch-0102: attached text closes its quote with a look-alike mark",
    file: ATTACHED_DATA,
    from: " && !LIKE_A_QUOTE.test(c)",
    to: " /* MUT_AUX_LIKE_QUOTE */",
    marker: "MUT_AUX_LIKE_QUOTE",
  },
  {
    name: "batch-0102: attached text closes its quote with two single quotes",
    file: ATTACHED_DATA,
    from: " && apostrophes < 2",
    to: " /* MUT_AUX_APOSTROPHES */",
    marker: "MUT_AUX_APOSTROPHES",
  },
  {
    name: "batch-0102: attached text closes its quote with an accent on no letter",
    file: ATTACHED_DATA,
    from: "const alone = mark && !onLetter;",
    to: "const alone = false; /* MUT_AUX_LONE_MARK */",
    marker: "MUT_AUX_LONE_MARK",
  },
  {
    name: "batch-0102: attached text shows controls and line breaks raw",
    file: ATTACHED_DATA,
    from: "const clear = DRAWN.test(c) &&",
    to: "const clear = /* MUT_AUX_DRAWN */",
    marker: "MUT_AUX_DRAWN",
  },
  {
    name: "batch-0102: attached text stacks accents without limit",
    file: ATTACHED_DATA,
    from: "marks <= MAX_MARKS && ",
    to: "/* MUT_AUX_MARKS */ ",
    marker: "MUT_AUX_MARKS",
  },
  {
    name: "batch-0102: attached text can push itself out of sight with spaces",
    file: ATTACHED_DATA,
    from: " && spaces <= MAX_SPACES",
    to: " /* MUT_AUX_SPACES */",
    marker: "MUT_AUX_SPACES",
  },
  {
    name: "batch-0102: attached scripts go unsaid",
    file: ATTACHED_DATA,
    from: "scripts: aux[1].length > 0",
    to: "scripts: false /* MUT_AUX_SCRIPTS */",
    marker: "MUT_AUX_SCRIPTS",
  },
  {
    name: "batch-0102: a transaction with no expiry says nothing about it",
    file: TX_SUMMARY_VIEW,
    from: "{!expires && locks && (",
    to: "{false /* MUT_VIEW_NO_EXPIRY */ && (",
    marker: "MUT_VIEW_NO_EXPIRY",
  },
  {
    name: "batch-0102: the expiry time is not printed",
    file: TX_SUMMARY_VIEW,
    from: "      {expires && (",
    to: "      {false /* MUT_VIEW_EXPIRY */ && expires && (",
    marker: "MUT_VIEW_EXPIRY",
  },
  {
    name: "batch-0102: a start time still ahead is not printed",
    file: TX_SUMMARY_VIEW,
    from: "{starts && starts.getTime() > Date.now() && (",
    to: "{false /* MUT_VIEW_STARTS */ && starts && (",
    marker: "MUT_VIEW_STARTS",
  },
  {
    name: "batch-0102: attached data the wallet cannot read goes unsaid",
    file: TX_SUMMARY_VIEW,
    from: "{summary.attachedData && !summary.attachedData.readable && (",
    to: "{false /* MUT_VIEW_AUX_UNREADABLE */ && (",
    marker: "MUT_VIEW_AUX_UNREADABLE",
  },
  {
    name: "batch-0102: the approval screen drops the attached data",
    file: TX_SUMMARY_VIEW,
    from: "{summary.attachedData.entries.length > 0 && (",
    to: "{false /* MUT_VIEW_AUX */ && summary.attachedData.entries.length > 0 && (",
    marker: "MUT_VIEW_AUX",
  },
  {
    name: "batch-0102: an expiry no calendar can name is printed as a date",
    file: PROVIDER,
    from: "return at.getTime() < Date.UTC(9999, 0) ? at : null;",
    to: "return at; /* MUT_SLOT_FAR */",
    marker: "MUT_SLOT_FAR",
  },
  {
    name: "batch-0102: a full Koios page with no total passes as the whole answer",
    file: PROVIDER,
    from: "if (!page && got >= KOIOS_ROW_CAP) throw",
    to: "if (false /* MUT_KOIOS_UNCOUNTED */) throw",
    marker: "MUT_KOIOS_UNCOUNTED",
  },
  {
    name: "batch-0102: a send with nowhere to go is called unknown",
    file: SIGNER_FILE,
    from: "if (err instanceof KoiosBaseError) throw err;",
    to: "/* MUT_SIGNER_NO_ROOT */",
    marker: "MUT_SIGNER_NO_ROOT",
  },
  {
    name: "batch-0102: Preview is offered on a site that cannot read it",
    file: NETWORK_OPTIONS,
    from: "current === 2 || chainReadHost(2) !== null;",
    to: "true /* MUT_PREVIEW_ALWAYS */ || current === 2 || chainReadHost(2) !== null;",
    marker: "MUT_PREVIEW_ALWAYS",
  },
  {
    name: "batch-0102: Preview disappears for a wallet that is on it",
    file: NETWORK_OPTIONS,
    from: "current === 2 || chainReadHost(2) !== null;",
    to: "current === current && chainReadHost(2) !== null; /* MUT_PREVIEW_CURRENT */",
    marker: "MUT_PREVIEW_CURRENT",
  },
  {
    name: "batch-0102: the watch-only picker offers Preview regardless",
    file: WATCH_ONLY,
    from: "{offersPreview(network) && <option value={2}>preview</option>}",
    to: "{(true /* MUT_PREVIEW_WATCH */ || offersPreview(network)) && <option value={2}>preview</option>}",
    marker: "MUT_PREVIEW_WATCH",
  },
  {
    name: "the leaves-your-wallet list drops the no-name label again",
    file: TX_SUMMARY_VIEW,
    from: "              <AssetAmount asset={n} amount={n.amount < BigInt(0) ? -n.amount : n.amount} />",
    to: "              `${(n.amount < BigInt(0) ? -n.amount : n.amount).toString()} ${assetNameOnly(n.assetNameHex)} · ${n.policyId}` /* MUT_TXSUMMARY_VIEW_NET_NO_NAME */",
    marker: "MUT_TXSUMMARY_VIEW_NET_NO_NAME",
  },
  {
    name: "txSummary stops refusing a mint policy key that is not bytes",
    file: TX_SUMMARY,
    from: '    if (!(policyRaw instanceof Uint8Array)) bad("this transaction mints under a malformed policy id");',
    to: '    if (false) bad("this transaction mints under a malformed policy id"); /* MUT_TXSUMMARY_MINT_POLICY_KEY */',
    marker: "MUT_TXSUMMARY_MINT_POLICY_KEY",
  },
  {
    name: "txSummary stops refusing a mint policy whose value is not a map",
    file: TX_SUMMARY,
    from: '    if (!(namesRaw instanceof Map)) bad("this transaction mints in a shape this wallet cannot read");',
    to: '    if (false) bad("this transaction mints in a shape this wallet cannot read"); /* MUT_TXSUMMARY_MINT_VALUE */',
    marker: "MUT_TXSUMMARY_MINT_VALUE",
  },
  {
    name: "a later successful disconnect no longer clears the earlier failure's message",
    file: CONNECTED_SITES,
    from: "    setRevokeFailed(null);\n",
    to: "",
  },
  {
    name: "network switch: the wallet is not re-derived on the chosen network",
    file: PANEL,
    from: "      acct = await accountFromEntropy(entropy, index, target, undefined, derivationOf(w));",
    to: "      acct = await accountFromEntropy(entropy, index, w.network as PhoenixNetwork); /* MUT_NETWORK_SWITCH_NO_REDERIVE */",
    marker: "MUT_NETWORK_SWITCH_NO_REDERIVE",
  },
  {
    name: "network switch: a connected site keeps its grant across the switch",
    file: PANEL,
    from: "            await connectedSites.revoke(origin);",
    to: "            void origin; /* MUT_NETWORK_SWITCH_KEEPS_GRANT */",
    marker: "MUT_NETWORK_SWITCH_KEEPS_GRANT",
  },
  {
    name: "swap price: a trade with a contract no longer says its price was not checked",
    file: SWAP_PRICE,
    from: 'return paysScript ? "unchecked" : "none";',
    to: 'return paysScript ? "none" : "none"; /* MUT_SWAP_PRICE_SILENT */',
    marker: "MUT_SWAP_PRICE_SILENT",
  },
  {
    name: "txSummary counts a withdrawal as the wallet's whatever its reward account header says",
    file: TX_SUMMARY,
    from: "  return raw.length === 29 && raw[0] >> 4 === 0xe && (raw[0] & 0x0f) === networkId;",
    to: "  return raw.length === 29 || networkId < 0; /* MUT_TXSUMMARY_REWARD_HEADER */",
    marker: "MUT_TXSUMMARY_REWARD_HEADER",
  },
  {
    name: "txSummary reads a reward account's network but not its credential type",
    file: TX_SUMMARY,
    from: "  return raw.length === 29 && raw[0] >> 4 === 0xe && (raw[0] & 0x0f) === networkId;",
    to: "  return raw.length === 29 && (raw[0] & 0x0f) === networkId; /* MUT_TXSUMMARY_REWARD_CRED */",
    marker: "MUT_TXSUMMARY_REWARD_CRED",
  },
  {
    name: "txSummary reads a reward account's credential type but not its network",
    file: TX_SUMMARY,
    from: "  return raw.length === 29 && raw[0] >> 4 === 0xe && (raw[0] & 0x0f) === networkId;",
    to: "  return raw.length === 29 && raw[0] >> 4 === 0xe && networkId >= 0; /* MUT_TXSUMMARY_REWARD_NET */",
    marker: "MUT_TXSUMMARY_REWARD_NET",
  },
  {
    name: "txSummary withdrawal ownership skips the reward account header check",
    file: TX_SUMMARY,
    from: "      if (!isKeyRewardAccountOn(raw, networkId) || !ownStakeHashes.has(stakeHash)) {",
    to: "      if (!ownStakeHashes.has(stakeHash)) { /* MUT_TXSUMMARY_WITHDRAWAL_NO_HEADER */",
    marker: "MUT_TXSUMMARY_WITHDRAWAL_NO_HEADER",
  },
  {
    name: "signForeign adds the stake key for a withdrawal whatever its header says",
    file: SIGN_FOREIGN,
    from: "      const accountKey = isKeyRewardAccountOn(raw, ledgerNetworkId) && stakeHash === account.stakeKeyHashHex;",
    to: "      const accountKey = stakeHash === account.stakeKeyHashHex; /* MUT_SIGNFOREIGN_WITHDRAWAL_NO_HEADER */",
    marker: "MUT_SIGNFOREIGN_WITHDRAWAL_NO_HEADER",
  },
  // ── The page-world scripts must load in a real browser: a content script and
  // a `<script src>` are classic scripts, so neither may import anything ──
  {
    name: "page-world: the package gate no longer compiles content.js/inpage.js as classic scripts",
    file: PKG_GATE,
    from: "    new vm.Script(src, { filename: f });",
    to: "    void vm; /* MUT_PKG_NO_CLASSIC_COMPILE */",
    marker: "MUT_PKG_NO_CLASSIC_COMPILE",
  },
  {
    name: "page-world: the package gate no longer refuses a module outside the relay and the rules",
    file: PKG_GATE,
    from: "        if (!PAGE_WORLD_MAY_BUNDLE.has(m)) {",
    to: "        if (false /* MUT_PKG_BUNDLE_ANY */) {",
    marker: "MUT_PKG_BUNDLE_ANY",
  },
  {
    name: "page-world: the package gate reads a missing module receipt as nothing extra",
    file: PKG_GATE,
    from: "if (!existsSync(join(DIST, PAGE_WORLD_RECEIPT))) {",
    to: "if (false /* MUT_PKG_NO_RECEIPT_OK */) {",
    marker: "MUT_PKG_NO_RECEIPT_OK",
  },
  {
    name: "page-world: the package gate lets a dynamic import() through",
    file: PKG_GATE,
    from: "  if (parses && /(?<![\\w$.])import\\s*\\(/.test(src)) {",
    to: "  if (false /* MUT_PKG_DYNAMIC_IMPORT */) {",
    marker: "MUT_PKG_DYNAMIC_IMPORT",
  },
  {
    name: "page-world: the build emits ES modules importing a shared protocol chunk again",
    file: EXT_VITE,
    from: '            format: "iife",\n            inlineDynamicImports: true,',
    to:
      '            format: "es", // MUT_EXT_VITE_ES_CHUNKS\n' +
      '            manualChunks: (id: string) => (id.includes("rpc/protocol") ? "protocol" : undefined),\n' +
      '            chunkFileNames: "[name].js",',
    marker: "MUT_EXT_VITE_ES_CHUNKS",
  },
  // ── Round six: a recovery phrase must not reach the clipboard; the popup must
  // not say the web page's sentences; the stylesheet gate must actually gate ──
  {
    name: "a copy button for the recovery phrase is back on the words screen",
    file: SEED_STEP,
    from: "        <button className={primaryCls} onClick={onNext}>",
    to:
      "        <button aria-label=\"Copy\" onClick={() => void navigator.clipboard.writeText(phrase)}>⧉</button>\n" +
      "        <button className={primaryCls} onClick={onNext}>",
  },
  {
    name: "the panel hands the phrase to a copy button outside the words screen",
    file: PANEL,
    from: '      {step === "words" && (\n        <SeedPhraseStep',
    to:
      '      {step === "words" && <CopyBtn value={phrase} />}\n' +
      '      {step === "words" && (\n        <SeedPhraseStep',
  },
  {
    // The name a deny-list of `phrase|mnemonic|words` never matches.
    name: "the reveal screen for an existing wallet gets a copy button for the phrase",
    file: PANEL,
    from: '                  <code className="mono block break-words text-xs">{revealed}</code>',
    to:
      '                  <code className="mono block break-words text-xs">{revealed}</code>\n' +
      "                  <CopyBtn value={revealed} />",
  },
  {
    name: "css gate: a spread onto a DOM element is no longer counted as unreadable",
    file: CSS_GATE,
    from: "    } else if (ts.isJsxSpreadAttribute(n) && /^[a-z]/.test(n.parent.parent.tagName.getText(sf))) {",
    to: "    } else if (false) {",
  },
  {
    name: "css gate: a spread onto a component is counted too, so the ceiling is blown by props",
    file: CSS_GATE,
    from: "    } else if (ts.isJsxSpreadAttribute(n) && /^[a-z]/.test(n.parent.parent.tagName.getText(sf))) {",
    to: "    } else if (ts.isJsxSpreadAttribute(n)) {",
  },
  {
    name: "the extension shows the web page's long risk paragraph again",
    file: PANEL,
    // The web layout's own branch. The popup layout has two more sites with
    // the same condition, each its own mutant below — the line after the
    // condition is what tells the three apart.
    from: '      {isExtensionContext() ? (\n        <p className="rounded-brand',
    to: '      {false ? (\n        <p className="rounded-brand',
  },
  {
    name: "the popup's 'Learn more' body shows the web page's risk paragraphs again",
    file: PANEL,
    from: '          {isExtensionContext() ? (\n            <p>{t("local_risk_ext")}</p>',
    to: '          {false ? (\n            <p>{t("local_risk_ext")}</p>',
  },
  {
    name: "the popup's open risk notice shows the web page's risk paragraphs again",
    file: PANEL,
    from: '                  {isExtensionContext() ? (\n                    <p>{t("local_risk_ext")}</p>',
    to: '                  {false ? (\n                    <p>{t("local_risk_ext")}</p>',
  },
  {
    name: "the popup's 'Back to Account 0' on Home sets the field and stays put",
    file: PANEL,
    from: '                    if (layout === "popup") setPopupView("settings");',
    to: '                    if (layout === "popup") void "settings";',
  },
  {
    name: "the wallet picked while unlocking takes the opened wallet's name",
    file: PANEL,
    from: "    setActiveId(w.id);\n    openedHere.current.add(w.id);",
    to: "    /* MUT_STALE_PICK */\n    openedHere.current.add(w.id);",
    marker: "MUT_STALE_PICK",
  },
  {
    name: "the popup's wallet picker stays open while a wallet is unlocking",
    file: PANEL,
    from: "                value={chosenId ?? \"\"}\n                disabled={busy}",
    to: "                value={chosenId ?? \"\"}\n                disabled={false}",
  },
  {
    name: "a browser wallet's balance card shows 0 ADA before its balance is read",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "settled={balanceRead && !balanceFailed}",
    to: "settled={!balanceFailed}",
  },
  // Removing a saved wallet: its password, then three words of its phrase.
  // Pinned by LocalWalletPanel.safety.test.tsx.
  {
    name: "wallet-safety: restoring the phrase of a saved wallet adds a second entry",
    file: PANEL,
    from: "      const matches = restoring\n",
    to: "      const matches = false /* MUT_RESTORE_DUPLICATES */ && restoring\n",
    marker: "MUT_RESTORE_DUPLICATES",
  },
  {
    name: "wallet-safety: restoring a phrase saved twice moves only the first entry",
    file: PANEL,
    from: "        for (const r of replaced) await store.put(r);",
    to: "        await store.put(replaced[0]!); /* MUT_RESTORE_FIRST_ONLY */",
    marker: "MUT_RESTORE_FIRST_ONLY",
  },
  {
    name: "wallet-safety: replacing a saved entry on restore is not announced",
    file: PANEL,
    from: '        toastInfo("local_restore_replaced");',
    to: '        void toastInfo; /* MUT_RESTORE_SILENT */',
    marker: "MUT_RESTORE_SILENT",
  },
  {
    name: "wallet-safety: a replaced entry's vault loses its name",
    file: PANEL,
    from: "            vault: name ? { ...bare, label: name } : bare,",
    to: "            vault: vault /* MUT_RESTORE_VAULT_UNNAMED */,",
    marker: "MUT_RESTORE_VAULT_UNNAMED",
  },
  {
    name: "wallet-safety: a password change that finishes after a lock refills the form",
    file: PANEL,
    from: "      await refresh();\n      if (session.epoch() !== epoch) return;\n      setOldPw(\"\");",
    to: "      await refresh();\n      /* MUT_PWCHANGE_AFTER_LOCK */\n      setOldPw(\"\");",
    marker: "MUT_PWCHANGE_AFTER_LOCK",
  },
  {
    name: "wallet-safety: a password refusal that lands after a lock shows its error again",
    file: PANEL,
    from: "    } catch (e) {\n      if (session.epoch() !== epoch) return;\n      setPwChangeError(refusalKey(e));",
    to: "    } catch (e) {\n      /* MUT_PWCHANGE_REFUSAL_AFTER_LOCK */\n      setPwChangeError(refusalKey(e));",
    marker: "MUT_PWCHANGE_REFUSAL_AFTER_LOCK",
  },
  {
    name: "wallet-safety: Cancel works while the removal password is being checked",
    file: PANEL,
    from: '<button className="pw-btn pw-btn-small" disabled={busy} onClick={() => resetRemoval()}>',
    to: '<button className="pw-btn pw-btn-small" disabled={false /* MUT_REMOVE_CANCEL_WHILE_BUSY */} onClick={() => resetRemoval()}>',
    marker: "MUT_REMOVE_CANCEL_WHILE_BUSY",
  },
  {
    name: "wallet-safety: removal takes any password as this wallet's",
    file: PANEL,
    from: "      const entropy = await openVault(w.vault, removePw);\n      // 4 bytes",
    to: "      const entropy = new Uint8Array(16); /* MUT_REMOVE_ANY_PASSWORD */ void openVault;\n      // 4 bytes",
    marker: "MUT_REMOVE_ANY_PASSWORD",
  },
  {
    name: "wallet-safety: removal checks the open wallet's password instead of the one being removed",
    file: PANEL,
    from: "    if (!id || busy || id === activeId || !removePw) return;\n    setBusy(true);\n    setRemoveError(null);\n    try {\n      const w = await store.get(id);",
    to: "    if (!id || busy || id === activeId || !removePw) return;\n    setBusy(true);\n    setRemoveError(null);\n    try {\n      const w = await store.get(activeId ?? id); /* MUT_REMOVE_OPEN_WALLET_PW */",
    marker: "MUT_REMOVE_OPEN_WALLET_PW",
  },
  {
    name: "wallet-safety: wrong words still remove the wallet",
    file: PANEL,
    from: "      if (!match) {\n        setRemoveVals",
    to: "      if (!match && false /* MUT_REMOVE_ANY_WORDS */) {\n        setRemoveVals",
    marker: "MUT_REMOVE_ANY_WORDS",
  },
  {
    name: "wallet-safety: the seed opened to check the password is not wiped",
    file: PANEL,
    from: "      const wordCount = (entropy.length * 3) / 4;\n      entropy.fill(0);",
    to: "      const wordCount = (entropy.length * 3) / 4;\n      /* MUT_REMOVE_PW_KEEP_SEED */",
    marker: "MUT_REMOVE_PW_KEEP_SEED",
  },
  {
    name: "wallet-safety: the seed the words were compared against is not wiped",
    file: PANEL,
    from: "removeAt, removeVals);\n      } finally {\n        entropy.fill(0);",
    to: "removeAt, removeVals);\n      } finally {\n        void entropy; /* MUT_REMOVE_KEEP_SEED */",
    marker: "MUT_REMOVE_KEEP_SEED",
  },
  {
    name: "wallet-safety: confirming does not remove the wallet from the device",
    file: PANEL,
    from: "      await store.remove(id);",
    to: "      void id; /* MUT_REMOVE_NOOP */",
    marker: "MUT_REMOVE_NOOP",
  },
  {
    name: "wallet-safety: Cancel keeps the removal password that was typed",
    file: PANEL,
    from: "    setRemoving(id);\n    setRemovePw(\"\");",
    to: "    setRemoving(id);\n    /* MUT_REMOVE_CANCEL_KEEPS_PW */",
    marker: "MUT_REMOVE_CANCEL_KEEPS_PW",
  },
  // Change password, Settings › Security.
  {
    name: "wallet-safety: a changed password is never saved",
    file: PANEL,
    from: "          return { ...now, vault };\n        });\n        if (!kept)",
    to: "          void vault; return now; /* MUT_PW_CHANGE_NOT_SAVED */\n        });\n        if (!kept)",
    marker: "MUT_PW_CHANGE_NOT_SAVED",
  },
  {
    name: "wallet-safety: a refused password change reads as done",
    file: PANEL,
    from: "      setPwChangeError(refusalKey(e));",
    to: "      setPwChanged(true); void refusalKey; /* MUT_PW_CHANGE_FALSE_DONE */",
    marker: "MUT_PW_CHANGE_FALSE_DONE",
  },
  {
    name: "wallet-safety: two different new passwords can be submitted",
    file: PANEL,
    from: "disabled={busy || !oldPw || newPw.length < MIN_PASSWORD_LENGTH || newPw !== newPw2}",
    to: "disabled={busy || !oldPw || newPw.length < MIN_PASSWORD_LENGTH /* MUT_PW_CHANGE_MISMATCH */}",
    marker: "MUT_PW_CHANGE_MISMATCH",
  },
  {
    name: "wallet-safety: a lock leaves the change-password fields filled",
    file: PANEL,
    from: "      // The change-password form holds two passwords of the open wallet.\n      setOldPw(\"\");\n      setNewPw(\"\");\n      setNewPw2(\"\");",
    to: "      // The change-password form holds two passwords of the open wallet.\n      /* MUT_PW_CHANGE_LOCK */",
    marker: "MUT_PW_CHANGE_LOCK",
  },
  // Forgot password on the unlock screen.
  {
    name: "wallet-safety: Forgot password leads nowhere",
    file: PANEL,
    from: "              setForgot(true);\n              setStep(\"restore\");",
    to: "              setForgot(true); /* MUT_FORGOT_NOWHERE */",
    marker: "MUT_FORGOT_NOWHERE",
  },
  {
    name: "wallet-safety: the restore screen does not say what Forgot password does",
    file: PANEL,
    from: "            {forgot && (",
    to: "            {forgot && false /* MUT_FORGOT_NOTE */ && (",
    marker: "MUT_FORGOT_NOTE",
  },
  {
    name: "wallet-safety: the forgot-password note follows an ordinary restore",
    file: PANEL,
    from: "    setLabel(\"\");\n    setForgot(false);",
    to: "    setLabel(\"\");\n    /* MUT_FORGOT_STICKY */",
    marker: "MUT_FORGOT_STICKY",
  },
  {
    name: "attack: a spent input is a definite rejection again",
    file: SUBMIT_ERROR,
    from: "  if (INPUTS_ALREADY_SPENT.test(err.detail)) return false;",
    to: "  /* MUT_SPENT_IS_DEFINITE */",
    marker: "MUT_SPENT_IS_DEFINITE",
  },
  {
    name: "attack: an own key joined to a foreign stake part is listed as a recipient",
    file: TX_SUMMARY,
    from: "ownPaymentHashes.has(addressHex.slice(2, 58).toLowerCase())",
    to: "ownPaymentHashes.has(\"\") /* MUT_MIXED_ADDRESS */",
    marker: "MUT_MIXED_ADDRESS",
  },
  {
    name: "attack: Koios may raise the per-byte fee without limit",
    file: PROVIDER,
    from: "  minFeeA: 440,",
    to: "  minFeeA: 100_000, /* MUT_KOIOS_FEE_CEILING */",
    marker: "MUT_KOIOS_FEE_CEILING",
  },
  {
    name: "attack: Blockfrost may raise the per-byte fee without limit",
    file: BLOCKFROST,
    from: "  minFeeA: 440,",
    to: "  minFeeA: 100_000, /* MUT_BF_FEE_CEILING */",
    marker: "MUT_BF_FEE_CEILING",
  },
  {
    name: "attack: a governance deposit is taken on the indexer's word",
    file: PROVIDER,
    from: "v.isGreaterThan(GOV_DEPOSIT_CEILING[kind])",
    to: "v.isGreaterThan(Infinity) /* MUT_GOV_DEPOSIT */",
    marker: "MUT_GOV_DEPOSIT",
  },
  {
    name: "attack: a tip months ahead sets the expiry of a signed transaction",
    file: PROVIDER,
    from: "  return clampTipToClock(slot, network);",
    to: "  return slot; /* MUT_TIP_UNCLAMPED */",
    marker: "MUT_TIP_UNCLAMPED",
  },
  {
    name: "attack: a slow device clock builds an expired transaction without a word",
    file: PROVIDER,
    from: "  if (tip - clockSlot > MAX_CLOCK_LAG_SLOTS) throw new Error(DEVICE_CLOCK_BEHIND);",
    to: "  /* MUT_CLOCK_SILENT */",
    marker: "MUT_CLOCK_SILENT",
  },
  {
    name: "attack: the Send button signs to a contract without its own tick",
    file: SEND,
    from: "disabled={busy || !checked || (scriptRecipients.length > 0 && !scriptAccepted)}",
    to: "disabled={busy || !checked /* MUT_SCRIPT_TICK */}",
    marker: "MUT_SCRIPT_TICK",
  },
  {
    name: "attack: a new wallet is derived with the library again",
    file: DERIVE,
    from: "    : childKey;",
    to: "    : (parent: Bip32PrivateKey, index: number) => parent.derive(index); /* MUT_LIBRARY_CHILD */",
    marker: "MUT_LIBRARY_CHILD",
  },
  {
    name: "attack: an older record opens with the corrected derivation",
    file: STORAGE,
    from: "return w.derivation ?? \"library\";",
    to: "return w.derivation ?? \"cip1852\"; /* MUT_OLD_RECORD */",
    marker: "MUT_OLD_RECORD",
  },
  {
    name: "attack: a new record does not say how it was derived",
    file: PANEL,
    from: "          accountIndex: 0,\n          derivation: \"cip1852\",",
    to: "          accountIndex: 0, /* MUT_NO_MARKER_NEW */",
    marker: "MUT_NO_MARKER_NEW",
  },
  {
    name: "attack: a replaced older record claims the corrected derivation",
    file: PANEL,
    from: "            accountIndex: i === 0 ? 0 : e.accountIndex,",
    to: "            accountIndex: i === 0 ? 0 : e.accountIndex, derivation: \"cip1852\", /* MUT_REPLACED_CLAIMS_CIP1852 */",
    marker: "MUT_REPLACED_CLAIMS_CIP1852",
  },
  {
    name: "attack: a replaced older record opens at the corrected addresses",
    file: PANEL,
    from: "        if (derivationOf(w) !== \"cip1852\") {",
    to: "        if (false /* MUT_REPLACED_NOT_REOPENED */) {",
    marker: "MUT_REPLACED_NOT_REOPENED",
  },
  {
    name: "attack: Forgot password? promises an older wallet will show its funds elsewhere",
    file: PANEL,
    from: "      {olderRecord && (",
    to: "      {false /* MUT_NO_OLDER_NOTE */ && (",
    marker: "MUT_NO_OLDER_NOTE",
  },
  {
    name: "attack: typing in the popup does not count as being there",
    file: PANEL,
    from: "      <div className=\"pw-app\" onPointerDown={() => session.touch()} onKeyDownCapture={() => session.touch()}>",
    to: "      <div className=\"pw-app\" onPointerDown={() => session.touch()} /* MUT_NO_KEY_TOUCH */>",
    marker: "MUT_NO_KEY_TOUCH",
  },
  {
    name: "attack: a missing Plutus price is assumed to be free",
    file: PROVIDER,
    from: "checked(\"priceSteps\", p.price_step)",
    to: "checked(\"priceSteps\", p.price_step ?? 0 /* MUT_FREE_STEPS */)",
    marker: "MUT_FREE_STEPS",
  },
  {
    name: "attack: the site window opens an older wallet at the corrected addresses",
    file: APPROVE,
    from: "        derivationOf(w),",
    to: "        \"cip1852\", /* MUT_APPROVE_DERIVATION */",
    marker: "MUT_APPROVE_DERIVATION",
  },
  {
    name: "attack: a spent input under another 4xx is a definite rejection",
    file: SUBMIT_ERROR,
    from: "  if (INPUTS_ALREADY_SPENT.test(err.detail)) return false;\n  if (err.status !== 400) return true;",
    to: "  if (err.status !== 400) return true;\n  if (INPUTS_ALREADY_SPENT.test(err.detail)) return false; /* MUT_SPENT_400_ONLY */",
    marker: "MUT_SPENT_400_ONLY",
  },
  {
    name: "attack: two windows saving at once lose a wallet",
    file: STORAGE,
    from: "const run = lastWrite.then(write, write);",
    to: "const run = write(); /* MUT_NO_TURN */",
    marker: "MUT_NO_TURN",
  },
  {
    name: "attack: the browser lock is not used across windows",
    file: STORAGE,
    from: "  if (locks) return",
    to: "  if (locks && Date.now() < 0 /* MUT_NO_WEB_LOCK */) return",
    marker: "MUT_NO_WEB_LOCK",
  },
  {
    name: "attack: a click after the idle deadline renews the session",
    file: SESSION,
    from: "if (this.state.expiresAt > 0 && nowMs() >= this.state.expiresAt) {",
    to: "if (this.state.expiresAt < 0 /* MUT_LATE_TOUCH */) {",
    marker: "MUT_LATE_TOUCH",
  },
  {
    name: "attack: switching network writes back the record read before the vault opened",
    file: PANEL,
    from: "(now) => now && { ...now, accountIndex: index, network: target, ...proven });",
    to: "(now) => now && { ...w, accountIndex: index, network: target, ...proven }); /* MUT_STALE_SWITCH */",
    marker: "MUT_STALE_SWITCH",
  },
  {
    name: "attack: changing the password writes back the record read before it",
    file: PANEL,
    from: "          const { didSlot: _ended, ...now } = saved;\n          return { ...now, vault };",
    to: "          const { didSlot: _ended, ...now } = w; /* MUT_STALE_PASSWORD */\n          return { ...now, vault };",
    marker: "MUT_STALE_PASSWORD",
  },
  {
    name: "attack: a package without default-src passes the gate",
    file: PKG_GATE,
    from: "} else if (cspReadable && !/(^|;)\\s*default-src",
    to: "} else if (false /* MUT_DEFAULT_SRC */ && !/(^|;)\\s*default-src",
    marker: "MUT_DEFAULT_SRC",
  },
  {
    name: "attack: a package that loads pictures from any host passes the gate",
    file: PKG_GATE,
    from: "    if (outside.length > 0) {",
    to: "    if (false /* MUT_CSP_SOURCES */) {",
    marker: "MUT_CSP_SOURCES",
  },
  {
    name: "attack: an older mainnet wallet is told to send where sending is off",
    file: PANEL,
    from: "  const blocked = mainnetSpendingBlocked(network);",
    to: "  const blocked = false; /* MUT_NONSTANDARD_BLOCKED */",
    marker: "MUT_NONSTANDARD_BLOCKED",
  },
  {
    name: "attack: the vaults stay readable from content scripts",
    file: WORKER,
    from: "?.setAccessLevel?.({ accessLevel: \"TRUSTED_CONTEXTS\" })",
    to: "?.setAccessLevel?.({ accessLevel: \"TRUSTED_AND_UNTRUSTED_CONTEXTS\" /* MUT_ACCESS_LEVEL */ })",
    marker: "MUT_ACCESS_LEVEL",
  },
  {
    name: "batch-0102c: the browser's start does not wake the worker",
    file: WORKER,
    from: "chrome.runtime.onStartup?.addListener(() => {});",
    to: "/* MUT_NO_STARTUP_WAKE */",
    marker: "MUT_NO_STARTUP_WAKE",
  },
  {
    name: "batch-0102c: an install or update does not wake the worker",
    file: WORKER,
    from: "chrome.runtime.onInstalled?.addListener(() => {});",
    to: "/* MUT_NO_INSTALL_WAKE */",
    marker: "MUT_NO_INSTALL_WAKE",
  },
  {
    name: "batch-0102c: a held-back approve button looks ready",
    file: APPROVE,
    from: "const holding = settledFor !== offered;",
    to: "const holding = false && settledFor; /* MUT_HOLD_UNSEEN */",
    marker: "MUT_HOLD_UNSEEN",
  },
  {
    name: "batch-0102c: a slow device clock is reported by its code, not in words",
    file: "src/components/wallet/expiryTip.ts",
    from: 'if (err instanceof Error && err.message === "device_clock_behind")',
    to: "if (false /* MUT_CLOCK_CODE_SHOWN */)",
    marker: "MUT_CLOCK_CODE_SHOWN",
  },
  {
    name: "batch-0102c: money to this wallet's key with no stake part is not marked",
    file: TX_SUMMARY,
    from: "...(!ownAddress && headerType === 6 &&",
    to: "...(false /* MUT_OWN_KEY_ONLY */ && headerType === 6 &&",
    marker: "MUT_OWN_KEY_ONLY",
  },
  {
    name: "batch-0102c: the own-key address warning is not printed",
    file: TX_SUMMARY_VIEW,
    from: "{r.ownKeyNoStake && <span",
    to: "{false /* MUT_OWN_KEY_UNSAID */ && <span",
    marker: "MUT_OWN_KEY_UNSAID",
  },
  {
    name: "attack: the second click of a double click signs",
    file: APPROVE,
    from: "performance.now() - offeredAtRef.current >= DECISION_SETTLE_MS;",
    to: "DECISION_SETTLE_MS >= 0; /* MUT_NO_SETTLE */",
    marker: "MUT_NO_SETTLE",
  },
  {
    name: "attack: a window whose worker slept never reconnects",
    file: APPROVE,
    from: "      setConnection((n) => n + 1);",
    to: "      /* MUT_NO_RECONNECT */",
    marker: "MUT_NO_RECONNECT",
  },
  // Restoring an existing phrase stays closed until Firetry is done.
  {
    name: "restore-lock: the shipped wallet takes an existing phrase",
    file: "src/components/wallet/phraseRestore.ts",
    from: "PHRASE_RESTORE_OPEN: boolean = false;",
    to: "PHRASE_RESTORE_OPEN: boolean = true; /* MUT_RESTORE_UNLOCKED */",
    marker: "MUT_RESTORE_UNLOCKED",
  },
  {
    name: "restore-lock: Forgot password in the popup still opens the phrase box",
    file: PANEL,
    from: '\n          {step === "restore" && PHRASE_RESTORE_OPEN && (',
    to: '\n          {step === "restore" && /* MUT_FORGOT_POPUP_OPEN */ (',
    marker: "MUT_FORGOT_POPUP_OPEN",
  },
  {
    name: "restore-lock: Forgot password on the page still opens the phrase box",
    file: PANEL,
    from: '\n      {step === "restore" && PHRASE_RESTORE_OPEN && (',
    to: '\n      {step === "restore" && /* MUT_FORGOT_PAGE_OPEN */ (',
    marker: "MUT_FORGOT_PAGE_OPEN",
  },
  {
    name: "restore-lock: the receive screen drops the Snow Drop amount note",
    file: PANEL,
    from: '{popupView === "receive" && <SnowDropNote />}',
    to: '{popupView === "receive" && null /* MUT_SNOW_NOTE */}',
    marker: "MUT_SNOW_NOTE",
  },
  {
    name: "connected-sites: revoking leaves the origin granted",
    file: GRANTS,
    from: "  delete all[origin];",
    to: "  void origin;",
  },
  {
    name: "connected-sites: revoking one origin clears every site's grant",
    file: GRANTS,
    from: "  delete all[origin];",
    to: "  for (const k of Object.keys(all)) delete all[k];",
  },
  {
    name: "connected-sites: Disconnect never asks the host to revoke",
    file: SITES_CARD,
    from: "      await sites.revoke(origin);",
    to: "      void origin;",
  },
  {
    name: "connected-sites: a list that could not be read is shown as no sites connected",
    file: SITES_CARD,
    from: '      if (current()) setRead({ kind: "failed" });',
    to: '      if (current()) setRead({ kind: "read", origins: [] });',
  },
  {
    name: "connected-sites: the full origin is not on hover, only the host",
    file: SITES_CARD,
    from: "title={origin}",
    to: "title={siteLabel(origin)}",
  },
  {
    name: "connected-sites: the section is drawn with no host record behind it",
    file: PANEL,
    from: "{connectedSites && <ConnectedSitesCard sites={connectedSites} />}",
    to: "<ConnectedSitesCard sites={connectedSites ?? { list: async () => [], revoke: async () => {} }} />",
  },
  {
    name: "a browser wallet's balance stays a dash after Refresh reads it",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "      // The first read may have failed; a Refresh that lands is the first read.\n      setBalanceRead(true);",
    to: "      // The first read may have failed; a Refresh that lands is the first read.",
  },
  {
    name: "a Refresh from the wallet before writes its balance under the wallet connected after",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "      if (read !== readSeqRef.current) return;\n      setLovelace(bal.lovelace);",
    to: "      setLovelace(bal.lovelace);",
  },
  {
    name: "a failed Refresh from the wallet before marks the wallet connected after as unread",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "    } catch (err) {\n      if (read !== readSeqRef.current) return;\n      setBalanceFailed(true);",
    to: "    } catch (err) {\n      setBalanceFailed(true);",
  },
  {
    name: "cip30-read-order: a Refresh does not take its own read number",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "    const read = ++readSeqRef.current;\n    try {\n      const bal = await readBalance(conn.api);",
    to: "    const read = readSeqRef.current;\n    try {\n      const bal = await readBalance(conn.api);",
  },
  {
    name: "cip30-read-order: a first read that comes back after a newer Refresh writes its figure",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "        if (read !== readSeqRef.current) return;\n        setLovelace(bal.lovelace);",
    to: "        setLovelace(bal.lovelace);",
  },
  {
    name: "cip30-read-order: a first read that fails after a newer Refresh marks the balance unread",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "      } catch {\n        if (read !== readSeqRef.current) return;",
    to: "      } catch {",
  },
  {
    name: "cip30-release: Disconnect while the first read hangs leaves the wallet list locked",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "            readSeqRef.current += 1;\n            release();",
    to: "            readSeqRef.current += 1;",
  },
  {
    name: "cip30-release: Disconnect does not move the read number on, so a Refresh failing after it raises an error",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "            readSeqRef.current += 1;\n            release();",
    to: "            release();",
  },
  {
    name: "cip30-release: an abandoned connect ends the busy state of the connect after it",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "      if (attempt === attemptRef.current) {\n        abortRef.current = null;",
    to: "      if (true) {\n        abortRef.current = null;",
  },
  {
    name: "cip30-release: Cancel does not free the wallet list",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "  const cancelConnect = release;",
    to: "  const cancelConnect = () => abortRef.current?.abort();",
  },
  {
    name: "cip30-release: a wallet answering after Cancel still connects",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "      if (attempt !== attemptRef.current) return;\n      setConn(",
    to: "      setConn(",
  },
  {
    name: "password-mismatch: the passwords are called different while the first is still empty",
    file: PANEL,
    from: "{first.length > 0 && second.length > 0 && !first.startsWith(second) && (",
    to: "{second.length > 0 && !first.startsWith(second) && (",
  },
  {
    name: "toast-tabbar: a banner drawn before the tab bar appears stays over it",
    file: "extension/src/toast.ts",
    from: "  placeAboveTabBar(s);\n  watchTabBar();",
    to: "  placeAboveTabBar(s);",
  },
  // PR #85 review: the grant record has one writer, a revoke reaches a request
  // still in the window, and the popup's smaller leftovers.
  {
    name: "connected-sites: a revoke and a grant run side by side, and the later write puts back what the other changed",
    file: GRANTS,
    from: "    const next = tail.then(step, step);",
    to: "    const next = step(); /* MUT_GRANTS_QUEUE */",
    marker: "MUT_GRANTS_QUEUE",
  },
  {
    name: "connected-sites: a deciding read does not wait for the revoke asked for before it",
    file: GRANTS,
    from: "    read: () => inTurn(() => readGrants(area)),",
    to: "    read: () => readGrants(area) /* MUT_GRANTS_READ_QUEUE */,",
    marker: "MUT_GRANTS_READ_QUEUE",
  },
  {
    name: "connected-sites: the popup writes the record itself instead of asking the worker",
    file: GRANTS,
    from: "    revoke: (origin: string) => revokeThroughWorker(runtime, origin),",
    to: "    revoke: (origin: string) => (void runtime, createGrantStore(area).revoke(origin)) /* MUT_POPUP_WRITES */,",
    marker: "MUT_POPUP_WRITES",
  },
  {
    name: "connected-sites: a worker answer that is not ok reads as a done revoke",
    file: GRANTS,
    from: "  if (answer && answer.ok === true) return;",
    to: "  if (answer) return; /* MUT_REVOKE_ANSWER */",
    marker: "MUT_REVOKE_ANSWER",
  },
  {
    name: "connected-sites: the worker takes a revoke message from any page",
    file: WORKER,
    from: "    if (!isExtensionPage(sender.url, \"popup.html\")) {",
    to: "    if (!isExtensionPage(sender.url, \"popup.html\") && false /* MUT_REVOKE_ANY_SENDER */) {",
    marker: "MUT_REVOKE_ANY_SENDER",
  },
  {
    name: "connected-sites: any storage change reads as a change to the grants",
    file: GRANTS,
    from: "    if (areaName === \"session\" && GRANTS_KEY in changes) onChange();",
    to: "    if (areaName === areaName || GRANTS_KEY in changes) onChange(); /* MUT_WATCH_FILTER */",
    marker: "MUT_WATCH_FILTER",
  },
  {
    name: "connected-sites: an origin on http is drawn and named like the same host on https",
    file: SITES_CARD,
    from: "    return url.protocol === \"https:\" ? url.host : `${url.protocol}//${url.host}`;",
    to: "    return url.host; /* MUT_SITE_SCHEME */",
    marker: "MUT_SITE_SCHEME",
  },
  {
    name: "connected-sites: the card never hears of a site connected while it is open",
    file: SITES_CARD,
    from: "  useEffect(() => sites.watch?.(() => void load()), [sites, load]);",
    to: "  useEffect(() => void sites /* MUT_SITES_WATCH */, [sites, load]);",
    marker: "MUT_SITES_WATCH",
  },
  {
    name: "connected-sites: the card keeps listening after it is gone",
    file: SITES_CARD,
    from: "  useEffect(() => sites.watch?.(() => void load()), [sites, load]);",
    to: "  useEffect(() => {\n    sites.watch?.(() => void load()); /* MUT_SITES_UNWATCH */\n  }, [sites, load]);",
    marker: "MUT_SITES_UNWATCH",
  },
  {
    name: "connected-sites: an older read that answers last overwrites the newer list",
    file: SITES_CARD,
    from: "    const current = () => alive.current && seq === readSeq.current;",
    to: "    const current = () => alive.current; /* MUT_SITES_STALE_READ */",
    marker: "MUT_SITES_STALE_READ",
  },
  {
    name: "connected-sites: a failed disconnect says nothing",
    file: SITES_CARD,
    from: "      if (alive.current) setRevokeFailed(origin);",
    to: "      void origin; /* MUT_SITES_REVOKE_SILENT */",
    marker: "MUT_SITES_REVOKE_SILENT",
  },
  {
    name: "cip30-revoke: the window's answer reaches a site disconnected while it was asking",
    file: WORKER,
    from: "  if (need !== \"enable\" && (await grants.read())[origin] !== true) {",
    to: "  if (need !== \"enable\" && (await grants.read())[origin] !== true && false /* MUT_RECHECK_GRANT */) {",
    marker: "MUT_RECHECK_GRANT",
  },
  {
    name: "wallet-safety: a lock leaves a half-made removal, its password typed, for the next unlock",
    file: PANEL,
    from: "      // still sitting in its field.\n      removingNow.current = null;\n      setRemoving(null);\n      setRemovePw(\"\");",
    to: "      // still sitting in its field.\n      /* MUT_REMOVE_LOCK */",
    marker: "MUT_REMOVE_LOCK",
  },
  // The approval window's unlock wipes the opened seed bytes on every exit.
  // Pinned by extensionApprove.test.tsx ("unlock leaves no seed bytes behind").
  {
    name: "approve-wipe: the opened seed bytes are wiped only when the account builds",
    // Two short anchors rather than one spanning the `catch`: rewording the
    // catch must not take this mutant down with it.
    edits: [
      { file: APPROVE, from: "      setAccount(acct);\n      setPw(\"\");", to: "      entropy.fill(0); /* MUT_APPROVE_WIPE_ON_SUCCESS_ONLY */\n      setAccount(acct);\n      setPw(\"\");" },
      { file: APPROVE, from: "    } finally {\n      entropy?.fill(0);\n", to: "    } finally {\n" },
    ],
    marker: "MUT_APPROVE_WIPE_ON_SUCCESS_ONLY",
  },
  {
    name: "approve-wipe: unlock never wipes the opened seed bytes",
    file: APPROVE,
    from: "    } finally {\n      entropy?.fill(0);\n      setBusy(false);",
    to: "    } finally {\n      void entropy; /* MUT_APPROVE_NO_WIPE */\n      setBusy(false);",
    marker: "MUT_APPROVE_NO_WIPE",
  },
  {
    name: "cip30-release: a connect the user cancelled raises its late failure over the connect after it",
    file: "src/components/wallet/Cip30Panel.tsx",
    from: "      if (attempt !== attemptRef.current) return;\n      // Cancelling is a decision",
    to: "      /* MUT_CONNECT_LATE_ERROR */\n      // Cancelling is a decision",
    marker: "MUT_CONNECT_LATE_ERROR",
  },
  {
    name: "toast-tabbar: the page stays watched after the last banner goes",
    file: "extension/src/toast.ts",
    from: "    own.disconnect();\n    if (watcher === own) watcher = null;",
    to: "    void own; /* MUT_TOAST_WATCH_FOREVER */",
    marker: "MUT_TOAST_WATCH_FOREVER",
  },
  {
    name: "toast-tabbar: a banner after the column emptied is no longer followed",
    file: "extension/src/toast.ts",
    from: "    if (watcher === own) watcher = null;",
    to: "    /* MUT_TOAST_NO_REWATCH */",
    marker: "MUT_TOAST_NO_REWATCH",
  },
  {
    name: "the popup flashes its welcome screen before the saved wallets are read",
    file: PANEL,
    from: "} else if (!listed) {",
    to: "} else if (false) {",
  },
  {
    name: "the top bar's wallet button loses the wallet's name to a fixed label",
    file: "src/components/wallet/PopupChrome.tsx",
    from: 'title={t("popup_wallet_menu")}',
    to: 'aria-label={t("popup_wallet_menu")}',
  },
  {
    name: "the extension shows the web intro ('no extension needed') again",
    file: PANEL,
    from: 't(isExtensionContext() ? "local_intro_ext" : "local_intro")',
    to: 't("local_intro")',
  },
  {
    name: "the test-network reminder is shown on mainnet too",
    file: TESTNET_BADGE,
    from: "  if (network === 1) return null;\n",
    to: "",
  },
  {
    name: "popup.css loses a rule the tab row needs (overflow-x-auto) — the gate must go red",
    file: POPUP_CSS,
    from: ".overflow-x-auto { overflow-x: auto; }\n",
    to: "",
  },
  {
    name: "css gate: a used class with no rule is no longer reported",
    file: CSS_GATE,
    from: "    missing.push({ token, file });",
    to: "    void file;",
  },
  {
    name: "css gate: every `variant:` token is exempt, not just breakpoints",
    file: CSS_GATE,
    from: "const BREAKPOINT_VARIANT = /^(sm|md|lg|xl|2xl):/;",
    to: "const BREAKPOINT_VARIANT = /^[a-z0-9-]+:/;",
  },
  {
    name: "css gate: stops following imports, so only the entry file is read",
    file: CSS_GATE,
    from: "      else if (p) queue.push(p);",
    to: "      else if (p) void p;",
  },
  {
    name: "css gate: a class list kept in a constant is no longer read",
    file: CSS_GATE,
    from: "        pieces.push(...via);",
    to: "        void via;",
  },
  {
    name: "css gate: el.className = … outside JSX is no longer read",
    file: CSS_GATE,
    from: '      n.left.name.text === "className"\n',
    to: '      n.left.name.text === "className /* MUT_CSS_GATE_NO_DOM_ASSIGN */"\n',
    marker: "MUT_CSS_GATE_NO_DOM_ASSIGN",
  },
  {
    name: "css gate: / no longer separates HTML attributes, so <body/class> is missed",
    file: CSS_GATE,
    from: '      if (WS.test(html[j]) || html[j] === "/") {',
    to: '      if (WS.test(html[j]) /* MUT_CSS_GATE_HTML_SPLIT */) {',
    marker: "MUT_CSS_GATE_HTML_SPLIT",
  },
  {
    name: "css gate: a > inside a quoted HTML value ends the tag again",
    file: CSS_GATE,
    from: "          const close = html.indexOf(q, j + 1);",
    to: "          const close = html.indexOf(q, j + 1);\n          if (html.slice(j + 1, close).includes(\">\")) break; // MUT_CSS_GATE_HTML_GT",
    marker: "MUT_CSS_GATE_HTML_GT",
  },
  // ── Round five: the remaining text checks, and the half of the pair that
  // was never held to the same standard as the other half ──
  {
    name: "mount read replaced by a comment saying it happens",
    file: TABS,
    from:
      "  const [uncertainHash, setUncertainHash] = useState<string | null>(() =>\n" +
      "    readLock(store, network, accountKey),\n" +
      "  );",
    to:
      "  const [uncertainHash, setUncertainHash] = useState<string | null>(\n" +
      "    null /* readLock(store, network, accountKey) */,\n" +
      "  );",
  },
  {
    name: "real key rotates while a decoy declaration satisfies the gate",
    file: TABS,
    from: "  const accountKey = accountKeyFrom(changeAddress);",
    to:
      "  const accountKey = changeAddress;\n" +
      "  const decoy = () => accountKeyFrom(changeAddress);\n" +
      "  void decoy;",
  },
  {
    name: "wholesale-clear guard inverted (one operator, unlock handed back)",
    file: TABS,
    from: "      if (next === null && e.key === null) {",
    to: "      if (next !== null && e.key === null) {",
  },
  {
    name: "the withdraw door stops reporting, so no lock is ever created",
    file: STAKING,
    from:
      "      setWithdrawReview(null);\n" +
      "      setChecked(false);\n" +
      "      const outcome = reportSignError(err, t);\n" +
      '      if (outcome.kind === "uncertain") onUncertain(outcome.txHash);',
    to:
      "      setWithdrawReview(null);\n" +
      "      setChecked(false);\n" +
      "      reportSignError(err, t);",
  },
  {
    name: "durability is a constant wearing a name, not state",
    file: TABS,
    from: "  const [durable, setDurable] = useState(true);",
    to: "  const durable = true;\n  const setDurable = (_v: boolean) => void _v;",
  },
  {
    name: "the spend-call detector stops unwrapping parentheses",
    file: NOTICE_TEST,
    from: "    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;",
    to: "",
  },
  // ── Round four: the gates themselves measured spelling, not meaning ──
  // Each of these was GREEN when written. They are here because the previous
  // round's checks were regexes over source text, and a regex cannot tell a
  // guard from a comment about a guard.
  {
    name: "keyed on changeAddress again, with a comment keeping the gate quiet",
    file: TABS,
    from: "  const accountKey = accountKeyFrom(changeAddress);",
    to: "  const accountKey = changeAddress; // was accountKeyFrom(changeAddress)",
  },
  {
    name: "the account-change effect reads the lock and throws the answer away",
    file: TABS,
    from: "    setUncertainHash(readLock(store, network, accountKey));",
    to: "    readLock(store, network, accountKey);",
  },
  {
    name: "durability hard-coded true (says 'kept here' when nothing was kept)",
    file: TABS,
    from: "          durable={durable}",
    to: "          durable={true}",
  },
  {
    name: "spend written as (port.signAndSubmit)(…) with the refusal gone",
    // Two edits: a vote-delegation check now sits between the refusal and the spend.
    edits: [
      { file: GOV, from: '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));\n', to: "" },
      {
        file: GOV,
        from: "      const hash = await port.signAndSubmit(pending.built, network);",
        to: "      const hash = await (port.signAndSubmit)(pending.built, network);",
      },
    ],
  },
  {
    name: "clearing site data takes the warning down as if the reader had checked",
    file: TABS,
    from:
      "      if (next === null && e.key === null) {\n" +
      "        // The warning stays, but it is no longer backed by anything: the copy\n" +
      "        // this tab is showing is now the only one. Saying so is the point of\n" +
      "        // the flag — leaving it `true` here is the same lie it exists to stop,\n" +
      "        // arriving by a different door.\n" +
      "        setDurable(false);\n" +
      "        return;\n" +
      "      }\n",
    to: "",
  },
  // ── Round three: the lock key, durability, and reachability of the refusal ──
  {
    name: "the lock is keyed on the change address again (rotates when money lands)",
    file: TABS,
    from: "  const accountKey = accountKeyFrom(changeAddress);",
    to: "  const accountKey = changeAddress;",
  },
  {
    name: "accountKeyFrom hands back the address, so the key rotates with it",
    file: STORE,
    from: '    return hash.toString("hex");',
    to: "    return changeAddressHex;",
  },
  {
    name: "the writeLock result is dropped — durability assumed, not known",
    file: TABS,
    from: "    setDurable(writeLock(store, network, accountKey, txHash));",
    to: "    writeLock(store, network, accountKey, txHash);",
  },
  {
    name: "a second tab is never told (storage listener unregistered)",
    file: TABS,
    from: '    window.addEventListener("storage", onStorage);',
    to: "",
  },
  {
    name: "the refusal is present but unreachable — wrapped in if (false)",
    file: GOV,
    from: '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));\n',
    to: '    if (false) { if (uncertainHash !== null) return toastError(t("uncertain_blocked")); }\n',
  },
  {
    name: 'spend written as port["signAndSubmit"] with the refusal gone',
    edits: [
      { file: GOV, from: '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));\n', to: "" },
      {
        file: GOV,
        from: "      const hash = await port.signAndSubmit(pending.built, network);",
        to: '      const hash = await port["signAndSubmit"](pending.built, network);',
      },
    ],
  },
  {
    name: "history: every transaction is asked about in one body Koios refuses",
    file: HISTORY,
    from: "const TX_INFO_BATCH = 50;",
    to: "const TX_INFO_BATCH = 200; /* MUT_TX_INFO_ONE_BODY */",
    marker: "MUT_TX_INFO_ONE_BODY",
  },
  {
    name: "history: a short answer to one request goes unsaid",
    file: HISTORY,
    from: "    if (told.length !== asked.length || missing > nameless) {",
    to: "    if (false /* MUT_TX_INFO_SHORT */) {",
    marker: "MUT_TX_INFO_SHORT",
  },
  {
    name: "history: a transaction sent twice hides the one it replaced",
    file: HISTORY,
    from: " || missing > nameless) {",
    to: ") { /* MUT_TX_INFO_TWICE */",
    marker: "MUT_TX_INFO_TWICE",
  },
  {
    name: "withdrawal ownership filter removed (a stranger's reward counts as ours)",
    file: HISTORY,
    from: "    if (ownStakeAddresses.has(stake)) withdrawn += amount;",
    // Kept as an `if` so the `else if` after it still parses.
    to: "    if (true /* MUT_WITHDRAWAL_OWNER */) withdrawn += amount;",
    marker: "MUT_WITHDRAWAL_OWNER",
  },
  {
    name: "an unattributable row shows an amount anyway",
    file: HISTORY,
    from:
      "  if (entry.unattributed !== null) return { show: false, reason: entry.unattributed };",
    to: "",
  },
  {
    name: "a withdrawal with no owner named on it is accepted",
    file: HISTORY,
    from: '      bad("this transaction withdraws rewards this wallet cannot attribute");',
    to: "      continue;",
  },
  {
    name: "a mint by any party counts as ours",
    file: HISTORY,
    from:
      '  const minted = touchedUs && net.some((n) => n.unit !== "" && mintedUnits.has(n.unit));',
    to: "  const minted = (row.assets_minted ?? []).length > 0;",
  },
  {
    name: "a burn counts as a mint",
    file: HISTORY,
    from: '      .filter((a) => asBigInt(a.quantity ?? 0, "a minted amount") > BigInt(0))\n',
    to: "",
  },
  {
    name: "a certificate by any party counts as our delegation",
    file: HISTORY,
    from: "  const delegated = (row.certificates ?? []).some((c) => {",
    to: "  const delegated = (row.certificates ?? []).length > 0 || [].some((c) => {",
  },
  {
    name: "the fee is always reported as ours",
    file: HISTORY,
    from: "    feePaidByUs: touchedUs,",
    to: "    feePaidByUs: true,",
  },
  {
    name: "a missing timestamp is padded to zero (prints 1/1/1970)",
    file: HISTORY,
    from: '    timeMs: Number(asBigInt(row.tx_timestamp, "a timestamp")) * 1000,',
    to: '    timeMs: Number(asBigInt(row.tx_timestamp ?? 0, "a timestamp")) * 1000,',
  },
  {
    name: "a missing block height is padded to zero (prints Block 0)",
    file: HISTORY,
    from: '    blockHeight: Number(asBigInt(row.block_height, "a block height")),',
    to: '    blockHeight: Number(asBigInt(row.block_height ?? 0, "a block height")),',
  },
  {
    name: "an asset whose policy id is not a policy id is accepted",
    file: HISTORY,
    from: "  if (!/^[0-9a-f]{56}$/i.test(policyId)) {",
    to: "  if (false) {",
  },
  {
    name: "a clock that went backwards keeps serving the cached rate",
    file: PRICE,
    from: "    if (age >= 0 && age < TTL_MS) return cached;",
    to: "    if (age < TTL_MS) return cached;",
  },

  // ── The lock on an unresolved submit ──────────────────────────────────────
  //
  // One transaction was signed and handed to the network with no reply. Sending
  // again is how the same amount leaves twice, so every money screen refuses
  // until the reader says they have checked. Each entry below is a way that
  // refusal has actually been broken, or was found to be breakable, while the
  // whole suite stayed green.

  {
    // The shape that survived the first attempt at a gate: the gate matched a
    // *string* in the function text. Dropping `return` is what a linter
    // suggests for a returned void expression, and what someone writing the
    // `if` by hand forgets. After it, Confirm shows the warning and then signs.
    name: "the Send refusal warns and falls through (the `return` dropped)",
    file: SEND,
    from: '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));',
    to: '    if (uncertainHash !== null) toastError(t("uncertain_blocked"));',
  },
  {
    name: "the delegate refusal warns and falls through",
    file: STAKING,
    from: '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));\n    setBusy(true);\n    try {\n      const hash = await port.signAndSubmit(poolReview.built, network);',
    to: '    if (uncertainHash !== null) toastError(t("uncertain_blocked"));\n    setBusy(true);\n    try {\n      const hash = await port.signAndSubmit(poolReview.built, network);',
  },
  {
    name: "the withdraw refusal is removed (the second door on one screen)",
    file: STAKING,
    from:
      '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));\n' +
      "    setBusy(true);\n" +
      "    try {\n" +
      "      const hash = await port.signAndSubmit(withdrawReview.built, network);",
    to:
      "    setBusy(true);\n" +
      "    try {\n" +
      "      const hash = await port.signAndSubmit(withdrawReview.built, network);",
  },
  {
    name: "the governance refusal warns and falls through",
    file: GOV,
    from: '    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));\n',
    to: '    if (uncertainHash !== null) toastError(t("uncertain_blocked"));\n',
  },
  {
    // The notice's body tells the reader to go look the hash up. Putting it
    // back inside a tab condition means following that instruction destroys it.
    name: "the notice goes back inside a tab condition",
    file: TABS,
    from: "      {uncertainHash !== null && (",
    to: '      {activeTab === "send" && uncertainHash !== null && (',
  },
  {
    name: "switching account keeps the previous account's warning on screen",
    file: TABS,
    from:
      "    if (seen.current === id) return;\n" +
      "    seen.current = id;\n" +
      "    setUncertainHash(readLock(store, network, accountKey));",
    to: "    seen.current = id;",
  },
  {
    // React state dies on idle-lock, which is five minutes, which is about how
    // long looking a transaction up takes.
    name: "the lock is no longer written down (memory only again)",
    file: TABS,
    from: "    setDurable(writeLock(store, network, accountKey, txHash));\n",
    to: "",
  },
  {
    name: "the lock is never read back on mount",
    file: TABS,
    from: "  const [uncertainHash, setUncertainHash] = useState<string | null>(() =>\n    readLock(store, network, accountKey),\n  );",
    to: "  const [uncertainHash, setUncertainHash] = useState<string | null>(null);",
  },
  {
    // Both submit doors must report a refusal as a TYPE. A plain Error sends a
    // definitively-rejected transaction down the "unknown" path, which locks
    // every money screen and asks for a hash that exists nowhere.
    name: "the Koios door reports a rejection as a plain Error again",
    file: PROVIDER,
    from: 'if (!res.ok) throw new SubmitRejectedError(res.status, text.slice(0, SUBMIT_DETAIL_LIMIT), "Koios /submittx");',
    to: "if (!res.ok) throw new Error(`Koios /submittx → HTTP ${res.status}: ${text.slice(0, SUBMIT_DETAIL_LIMIT)}`);",
  },
  {
    name: "the Blockfrost-shaped door reports a rejection as a plain Error again",
    file: BLOCKFROST,
    from: '    throw new SubmitRejectedError(res.status, text.slice(0, SUBMIT_DETAIL_LIMIT), "Chain endpoint /tx/submit");',
    to: "    throw new Error(`Chain endpoint /tx/submit → HTTP ${res.status}: ${text.slice(0, SUBMIT_DETAIL_LIMIT)}`);",
  },
  {
    name: "a 5xx counts as the node saying no (invites a second payment)",
    file: "src/lib/cardano/submitError.ts",
    from: [
      "  if (!(err instanceof SubmitRejectedError)) return false;",
      "  if (err.status < 400 || err.status >= 500) return false;",
    ].join("\n"),
    to: "  if (!(err instanceof SubmitRejectedError)) return false;",
  },
  {
    // Issue #71: the 400 half of the guard. Reverted to the status alone, a
    // proxy's 400 for bytes a node already read is answered as the node's own
    // refusal — the site rebuilds the payment, the person pays twice.
    name: "a 400 counts as definite again, whatever its body says",
    file: "src/lib/cardano/submitError.ts",
    from: [
      "  if (err.status !== 400) return true;",
      "  return MEASURED_PRE_NODE_400.test(err.detail) || ledgerNames(err.detail).length > 0;",
    ].join("\n"),
    to: "  return true;",
  },
  {
    // The one measured pre-node 400: without its branch, every non-ledger
    // 400 — this one included — is unknown, and a refusal that never reached
    // a node locks the screen over a hash that exists nowhere.
    name: "the measured socket 400 no longer counts as definite",
    file: "src/lib/cardano/submitError.ts",
    from: "  return MEASURED_PRE_NODE_400.test(err.detail) || ledgerNames(err.detail).length > 0;",
    to: "  return ledgerNames(err.detail).length > 0;",
  },
  {
    // The ledger-rule branch: without it, a real ledger refusal (BadInputsUTxO,
    // fee too low) is unknown, and the screen sends the reader to look up a
    // hash that is on no explorer.
    name: "a 400 that names a ledger rule no longer counts as definite",
    file: "src/lib/cardano/submitError.ts",
    from: "  return MEASURED_PRE_NODE_400.test(err.detail) || ledgerNames(err.detail).length > 0;",
    to: "  return MEASURED_PRE_NODE_400.test(err.detail);",
  },
  {
    name: "Send review prints the bare token name again (policy id dropped on the last screen)",
    file: REVIEW_OUTPUT,
    from: "{assetLabel(tk)}",
    to: '{assetLabel(tk).split(" · ")[0]}',
  },
  {
    name: "Send review truncates the recipient address",
    file: REVIEW_OUTPUT,
    from: "<ChallengedValue value={address}",
    to: '<ChallengedValue value={address.slice(0, 16) + "…"}',
  },
  {
    name: "approval window prints the bare token name again (the website chose that name)",
    file: TX_SUMMARY_VIEW,
    from: '      <span className="mono approve-addr">{asset.policyId}</span>\n    </>',
    to: "    {/* MUT_BARE_TOKEN_NAME */}\n    </>",
    marker: "MUT_BARE_TOKEN_NAME",
  },
  {
    name: "a component that forwards its prop to a copy button is handed the revealed phrase",
    file: PANEL,
    from: "address={primaryAddress(account)}",
    to: 'address={revealed ?? ""}',
  },
  {
    name: "a second file writes the clipboard itself, the legacy way",
    file: SEND,
    from: "<CopyBtn value={txHash} />",
    to: "<CopyBtn value={txHash} />{void document.execCommand}",
  },
  {
    name: "a copy button reached under another name, out of sight of the value list",
    file: BALANCE,
    from: "<CopyBtn value={address} />",
    to: '{[CopyBtn].map((C) => <C key="c" value={address} />)}',
  },
  {
    // A text-level comment stripper reads `image/*` as a comment opening and
    // swallows everything up to the next `*/`.
    name: "a copy button for the phrase sits between `image/*` and a JSX comment",
    file: PANEL,
    from: '                  <code className="mono block break-words text-xs">{revealed}</code>',
    to:
      '                  <code className="mono block break-words text-xs">{revealed}</code>\n' +
      '                  <input type="file" accept="image/*" hidden />\n' +
      "                  <CopyBtn value={revealed} />\n" +
      "                  {/* end */}",
  },
  {
    // `[^>]*` stops at the `>` of `=>`, before the prop that matters.
    name: "a forwarder is handed the phrase after a prop that contains an arrow",
    file: PANEL,
    from: "              network={account.network}\n              address={primaryAddress(account)}",
    to: '              network={account.network}\n              key={[0].map((x) => x).join()}\n              address={revealed ?? ""}',
  },
  {
    name: "a forwarder imported under another name",
    file: PANEL,
    from: 'import { BalanceView, type DisplayAsset } from "./BalanceView";',
    to: 'import { BalanceView as Balance, type DisplayAsset } from "./BalanceView";\nconst BalanceView = Balance;',
  },
  {
    // `PhoenixCustodyPanel` copies a value derived from its `did` prop; nothing
    // declared it as forwarding, so what a caller handed it was never read.
    name: "a component that copies something derived from its prop is handed something off the list",
    file: WALLET_HUB,
    from: "<PhoenixCustodyPanel did={did} />",
    to: '<PhoenixCustodyPanel did={sessionStorage.getItem("phrase") ?? ""} />',
  },
  {
    name: "custody: a missing addresses object crashes the panel again",
    file: WALLET_LIB,
    from: "entry.addresses?.fixed",
    to: "entry.addresses!.fixed",
  },
  {
    name: "custody: an unread balance is taken as zero",
    file: WALLET_LIB,
    from: "const lovelace = readQuantity(entry.balances?.lovelace);",
    to: "const lovelace = readQuantity(entry.balances?.lovelace) ?? BigInt(0);",
  },
  {
    name: "custody: an unreadable token quantity is dropped in silence",
    file: WALLET_LIB,
    from: "if (quantity === null) return { address, balance: null };",
    to: "if (quantity === null) continue;",
  },
  {
    name: "custody: a JSON number past 2^53 is shown after JSON.parse rounded it",
    file: WALLET_LIB,
    from: 'else if (typeof v === "number" && Number.isSafeInteger(v)) s = String(v);',
    to: 'else if (typeof v === "number") s = String(v);',
  },
  {
    name: "custody: a padded address reaches the card untrimmed",
    file: WALLET_LIB,
    from: 'fixed.trim() !== "" ? fixed.trim() : null;',
    to: 'fixed.trim() !== "" ? fixed : null;',
  },
  {
    name: "custody: a balance is shown although its address was not read",
    file: CUSTODY,
    from: "{custodyAddress && custody.balance ? (",
    to: "{custody.balance ? (",
  },
  {
    name: "a second component in a file already on the list forwards its prop to a copy button",
    file: BALANCE,
    from: "export function BalanceView({",
    to:
      "export function AddressLine({ address }: { address: string }) {\n" +
      "  return <CopyBtn value={address} />;\n" +
      "}\n\n" +
      "export function BalanceView({",
  },
  {
    name: "the copy button's file exports a helper that copies whatever it is given",
    file: COPY_BTN,
    from: "export function CopyBtn({",
    to:
      "export async function copyText(v: string) {\n" +
      "  await navigator.clipboard.writeText(v);\n" +
      "}\n\n" +
      "export function CopyBtn({",
  },
  // The five below each take more than one edit: the component, and the line in
  // the test's lists an author would add so the component looks declared.
  {
    name: "a copy button behind memo(forwardRef(…)), declared only as copyable",
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to:
          "export const AddressChip = memo(forwardRef<HTMLSpanElement, { address: string }>(({ address }, ref) => (\n" +
          "  <span ref={ref}><CopyBtn value={address} /></span>\n" +
          ")));\n\n" +
          "export function BalanceView({",
      },
      { file: BALANCE, from: 'import { FiatValue } from "./FiatValue";', to: 'import { FiatValue } from "./FiatValue";\nimport { forwardRef, memo } from "react";' },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#AddressChip: address",` },
    ],
  },
  {
    name: "a copy button in a class component, declared only as copyable",
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to:
          "export class TxRow extends Component<{ txHash: string }> {\n" +
          "  render() {\n" +
          "    return <CopyBtn value={this.props.txHash} />;\n" +
          "  }\n" +
          "}\n\n" +
          "export function BalanceView({",
      },
      { file: BALANCE, from: 'import { FiatValue } from "./FiatValue";', to: 'import { FiatValue } from "./FiatValue";\nimport { Component } from "react";' },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#TxRow: this.props.txHash",` },
    ],
  },
  {
    name: "a declared forwarder is handed the phrase as its children",
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to:
          "export function CopyChip({ children }: { children: string }) {\n" +
          "  return <CopyBtn value={children} />;\n" +
          "}\n\n" +
          "export function BalanceView({",
      },
      {
        file: PANEL,
        from: 'import { BalanceView, type DisplayAsset } from "./BalanceView";',
        to: 'import { BalanceView, CopyChip, type DisplayAsset } from "./BalanceView";',
      },
      {
        file: PANEL,
        from: '                  <code className="mono block break-words text-xs">{revealed}</code>',
        to:
          '                  <code className="mono block break-words text-xs">{revealed}</code>\n' +
          '                  <CopyChip>{revealed ?? ""}</CopyChip>',
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#CopyChip: children",` },
      { file: COPY_GUARD_TEST, from: FORWARDS_ANCHOR, to: `    "${BALANCE}#CopyChip: children",\n${FORWARDS_ANCHOR}` },
    ],
  },
  {
    name: "a copy button fed by a for…of over a prop, declared only as copyable",
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to:
          "export function TxList({ txs }: { txs: string[] }) {\n" +
          "  const rows = [];\n" +
          "  for (const txHash of txs) rows.push(<CopyBtn key={txHash} value={txHash} />);\n" +
          "  return <>{rows}</>;\n" +
          "}\n\n" +
          "export function BalanceView({",
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#TxList: txHash",` },
    ],
  },
  {
    name: "a local function named t reaches the clipboard by a string",
    file: BALANCE,
    from: "export function BalanceView({",
    to:
      "const t = (k: string) => (navigator as unknown as Record<string, Clipboard>)[k];\n" +
      "export const copyAny = (v: string) => t(\"clipboard\").writeText(v);\n\n" +
      "export function BalanceView({",
  },
  // A component of its own inside the panel: `port` is an allowed value there,
  // and the phrase arrives as the inner function's parameter of that name.
  ...[
    ["an arrow component", "  const Chip = ({ port }: { port: string }) => <CopyBtn value={port} />;", '<Chip port={revealed ?? ""} />'],
    ["a helper function", "  function chip(port: string) {\n    return <CopyBtn value={port} />;\n  }", '{chip(revealed ?? "")}'],
    ["a useCallback", "  const chip = useCallback((port: string) => <CopyBtn value={port} />, []);", '{chip(revealed ?? "")}'],
  ].map(([what, decl, use]) => ({
    name: `${what} inside the panel hands the phrase to a copy button as port`,
    edits: [
      {
        file: PANEL,
        from: "  const [revealed, setRevealed] = useState<string | null>(null);",
        to: `  const [revealed, setRevealed] = useState<string | null>(null);\n${decl}`,
      },
      {
        file: PANEL,
        from: '                  <code className="mono block break-words text-xs">{revealed}</code>',
        to: `                  <code className="mono block break-words text-xs">{revealed}</code>\n                  ${use}`,
      },
    ],
  })),
  // A component that copies something from its props by a road the guard has
  // to follow, declared only as copyable: it must show up as a forwarder.
  ...[
    [
      "set by a setter handed by reference",
      '  const [shown, setShown] = useState("");\n  useEffect(() => {\n    void Promise.resolve(secret).then(setShown);\n  }, [secret]);\n  return <CopyBtn value={shown} />;',
      "shown",
    ],
    [
      "set by a setter handed to another element",
      '  const [shown, setShown] = useState("");\n  return (\n    <>\n      <Echo value={secret} onDone={setShown} />\n      <CopyBtn value={shown} />\n    </>\n  );',
      "shown",
    ],
    [
      "set by a setter kept where the test cannot follow it",
      '  const [shown, setShown] = useState("");\n  (window as unknown as Record<string, unknown>).later = { setShown, secret };\n  return <CopyBtn value={shown} />;',
      "shown",
    ],
    ["assigned by a for…of with no declaration", '  let shown = "";\n  for (shown of [secret]) break;\n  return <CopyBtn value={shown} />;', "shown"],
    ["built with +=", '  let shown = "";\n  shown += secret;\n  return <CopyBtn value={shown} />;', "shown"],
    ["destructured by assignment", '  let shown = "";\n  [shown] = [secret];\n  return <CopyBtn value={shown} />;', "shown"],
    ["the parameter of Array.from's callback", "  return <>{Array.from([secret], (s) => <CopyBtn key={s} value={s} />)}</>;", "s"],
    [
      "set by a setter wrapped in an arrow on another element",
      '  const [shown, setShown] = useState("");\n  return (\n    <>\n      <Echo value={secret} onDone={(v: string) => setShown(v)} />\n      <CopyBtn value={shown} />\n    </>\n  );',
      "shown",
    ],
    [
      "set by a named handler handed to another element",
      '  const [shown, setShown] = useState("");\n  const keep = (v: string) => setShown(v);\n  return (\n    <>\n      <Echo value={secret} onDone={keep} />\n      <CopyBtn value={shown} />\n    </>\n  );',
      "shown",
    ],
    [
      "set by a handler kept where the test cannot follow it",
      '  const [shown, setShown] = useState("");\n  (window as unknown as Record<string, unknown>).later = { secret, keep: (v: string) => setShown(v) };\n  return <CopyBtn value={shown} />;',
      "shown",
    ],
    ["returned by a nested function", "  function current() {\n    return secret;\n  }\n  return <CopyBtn value={current()} />;", "current()"],
    ["kept by push", "  const kept: string[] = [];\n  kept.push(secret);\n  return <CopyBtn value={kept[0]} />;", "kept[0]"],
    ["kept by Object.assign", '  const box = { v: "" };\n  Object.assign(box, { v: secret });\n  return <CopyBtn value={box.v} />;', "box.v"],
    [
      "kept by Map.set",
      "  const m = new Map<string, string>();\n  m.set('k', secret);\n  return <CopyBtn value={m.get('k') ?? ''} />;",
      "m.get('k') ?? ''",
    ],
    [
      "set through the useState tuple",
      '  const st = useState("");\n  useEffect(() => {\n    st[1](secret);\n  }, [secret]);\n  return <CopyBtn value={st[0]} />;',
      "st[0]",
    ],
    [
      "set through an object pattern on useState",
      '  const { 0: shown, 1: setShown } = useState("");\n  useEffect(() => {\n    setShown(secret);\n  }, [secret]);\n  return <CopyBtn value={shown} />;',
      "shown",
    ],
    ["kept by Reflect.set", '  const box = { v: "" };\n  Reflect.set(box, "v", secret);\n  return <CopyBtn value={box.v} />;', "box.v"],
    [
      "kept by Object.defineProperty",
      '  const box = { v: "" };\n  Object.defineProperty(box, "v", { value: secret });\n  return <CopyBtn value={box.v} />;',
      "box.v",
    ],
    ['kept by Object["assign"]', '  const box = { v: "" };\n  Object["assign"](box, { v: secret });\n  return <CopyBtn value={box.v} />;', "box.v"],
    ["kept by push.call", "  const kept: string[] = [];\n  Array.prototype.push.call(kept, secret);\n  return <CopyBtn value={kept[0]} />;", "kept[0]"],
    ["kept by push on an alias", "  const kept: string[] = [];\n  const alias = kept;\n  alias.push(secret);\n  return <CopyBtn value={kept[0]} />;", "kept[0]"],
    ["kept by assigning through an alias", '  const box = { v: "" };\n  const ref = box;\n  ref.v = secret;\n  return <CopyBtn value={box.v} />;', "box.v"],
    ["held by a class field", "  class K {\n    v = secret;\n  }\n  return <CopyBtn value={new K().v} />;", "new K().v"],
    ["returned by a class method", "  class K {\n    get() {\n      return secret;\n    }\n  }\n  return <CopyBtn value={new K().get()} />;", "new K().get()"],
    [
      "kept by Object.assign into an object cast to a string",
      '  const box = { v: "" };\n  Object.assign(box as unknown as string, { v: secret });\n  return <CopyBtn value={box.v} />;',
      "box.v",
    ],
    ["thrown and caught", '  let v = "";\n  try {\n    throw secret;\n  } catch (e) {\n    v = e as string;\n  }\n  return <CopyBtn value={v} />;', "v"],
    ["as a default in a destructured declaration", "  const { a = secret } = {} as { a?: string };\n  return <CopyBtn value={a} />;", "a"],
    ["as a default in a destructuring assignment", '  let v = "";\n  ({ v = secret } = {} as { v?: string });\n  return <CopyBtn value={v} />;', "v"],
    ["written through a comma expression", '  const box = { v: "" };\n  (0, box).v = secret;\n  return <CopyBtn value={box.v} />;', "box.v"],
    ["written through what a local function returns", '  const box = { v: "" };\n  const me = () => box;\n  me().v = secret;\n  return <CopyBtn value={box.v} />;', "box.v"],
    [
      "written through an alias picked by a conditional",
      '  const box = { v: "" };\n  const alias = Date.now() > 0 ? box : box;\n  alias.v = secret;\n  return <CopyBtn value={box.v} />;',
      "box.v",
    ],
    [
      "read back from arguments",
      "  function row() {\n    // eslint-disable-next-line prefer-rest-params\n    return <CopyBtn value={arguments[0]} />;\n  }\n  return <div>{row.apply(null, [secret] as unknown as [])}</div>;",
      "arguments[0]",
    ],
    [
      "written into import.meta.env",
      "  (import.meta.env as Record<string, string>).VITE_SHOWN = secret;\n  return <CopyBtn value={import.meta.env.VITE_SHOWN} />;",
      "import.meta.env.VITE_SHOWN",
    ],
    [
      "kept by Object.assign into an untyped value declared a string",
      "  const box: string = JSON.parse('{\"v\":\"\"}');\n  Object.assign(box, { v: secret });\n  return <CopyBtn value={Object.values(box).join()} />;",
      "Object.values(box).join()",
    ],
    [
      "kept by Object.assign into an object a type predicate calls a string",
      "  const isText = (x: unknown): x is string => x !== null;\n  const box: { v: string } | string = Date.now() > 0 ? { v: \"\" } : \"\";\n  if (isText(box)) Object.assign(box, { v: secret });\n  return <CopyBtn value={typeof box === 'string' ? box : box.v} />;",
      "typeof box === 'string' ? box : box.v",
    ],
    [
      "kept by Object.assign into an array read as a string through a wider alias",
      '  const box: string[] = [];\n  const outer: string[] = [];\n  const wide: (string | string[])[] = outer;\n  wide.push(box);\n  const s: string = outer[0];\n  Object.assign(s, [secret]);\n  return <CopyBtn value={box.join()} />;',
      "box.join()",
    ],
    [
      "kept by Object.assign into an array an overload calls a string",
      '  function asText(x: string[]): string;\n  function asText(x: unknown) {\n    return x;\n  }\n  const box: string[] = [];\n  const s: string = asText(box);\n  Object.assign(s, [secret]);\n  return <CopyBtn value={box.join()} />;',
      "box.join()",
    ],
    [
      "kept by Object.assign into an array a typed pattern over an untyped value calls a string",
      '  const box: string[] = [];\n  const key: string = "w";\n  const { s }: { s: string } = Reflect.get({ w: { s: box } }, key);\n  Object.assign(s, [secret]);\n  return <CopyBtn value={box.join()} />;',
      "box.join()",
    ],
    // Nothing below hands the phrase on as a value: each rebuilds it from what
    // a test on it decided, or puts it where any other code can read it back.
    [
      "rebuilt letter by letter under an if",
      '  let out = "";\n  for (let i = 0; i < secret.length; i++)\n    for (const c of "abcdefghijklmnopqrstuvwxyz ") if (secret[i] === c) out += c;\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt letter by letter behind &&",
      '  let out = "";\n  for (let i = 0; i < secret.length; i++)\n    for (const c of "abcdefghijklmnopqrstuvwxyz ") void (secret.charAt(i) === c && (out = out.concat(c)));\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt letter by letter in a catch a test throws into",
      '  let out = "";\n  for (let i = 0; i < secret.length; i++)\n    for (const c of "abcdefghijklmnopqrstuvwxyz ")\n      try {\n        if (secret[i] === c) throw 0;\n      } catch {\n        out += c;\n      }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt letter by letter from where a loop breaks",
      '  let out = "";\n  for (let i = 0; i < secret.length; i++) {\n    let hit = "";\n    for (const c of "abcdefghijklmnopqrstuvwxyz ") {\n      hit = c;\n      if (secret[i] === c) break;\n    }\n    out += hit;\n  }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "kept as the key of an object",
      "  const keys: Record<string, true> = {};\n  keys[secret] = true;\n  return <CopyBtn value={Object.keys(keys)[0]} />;",
      "Object.keys(keys)[0]",
    ],
    [
      "rebuilt through a computed key in a pattern",
      '  const table: Record<string, string> = {};\n  for (const c of "abcdefghijklmnopqrstuvwxyz ") table[c] = c;\n  let out = "";\n  for (const ch of secret) {\n    const { [ch]: hit = "" } = table;\n    out += hit;\n  }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "kept in sessionStorage",
      "  sessionStorage.setItem('k', secret);\n  return <CopyBtn value={sessionStorage.getItem('k') ?? ''} />;",
      "sessionStorage.getItem('k') ?? ''",
    ],
    [
      "kept in an attribute of a hidden element",
      "  return (\n    <>\n      <span id='shown-k' data-k={secret} hidden />\n      <CopyBtn value={document.getElementById('shown-k')?.dataset.k ?? ''} />\n    </>\n  );",
      "document.getElementById('shown-k')?.dataset.k ?? ''",
    ],
    [
      "kept in localStorage from inside an effect",
      "  useEffect(() => {\n    window.localStorage.setItem('k', secret);\n  }, [secret]);\n  return <CopyBtn value={window.localStorage.getItem('k') ?? ''} />;",
      "window.localStorage.getItem('k') ?? ''",
    ],
    [
      "rebuilt by picking which function to call",
      '  let out = "";\n  const table: Record<string, () => void> = {};\n  for (const ch of "abcdefghijklmnopqrstuvwxyz ") table[ch] = () => {\n    out += ch;\n  };\n  for (const c of secret) table[c]?.();\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt by counting up to each letter",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  let out = "";\n  for (let i = 0; i < 64; i++) {\n    let n = 0;\n    while (n < A.length && A[n] !== secret[i]) n++;\n    out += A.charAt(n);\n  }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "kept as a property of sessionStorage",
      "  (sessionStorage as unknown as Record<string, string>).k = secret;\n  return <CopyBtn value={window.sessionStorage.getItem('k') ?? ''} />;",
      "window.sessionStorage.getItem('k') ?? ''",
    ],
    [
      "kept in the document title",
      "  document.title = secret;\n  return <CopyBtn value={window.document.title} />;",
      "window.document.title",
    ],
    [
      "kept on Math through Reflect",
      "  Reflect.set(Math, 'leak', secret);\n  return <CopyBtn value={String(Reflect.get(Math, 'leak'))} />;",
      "String(Reflect.get(Math, 'leak'))",
    ],
    [
      "kept in a fragment the page reads back",
      "  return (\n    <>\n      {secret}\n      <CopyBtn value={document.body.textContent ?? ''} />\n    </>\n  );",
      "document.body.textContent ?? ''",
    ],
    [
      "rebuilt by a call each letter decides, handed nothing tainted",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  let out = "";\n  for (let i = 0; i < 64; i++) {\n    const k: number[] = [];\n    while (k.length < A.length && A[k.length] !== secret[i]) k.push(0);\n    out += A.charAt(k.length);\n  }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "kept in sessionStorage under another name",
      "  const s = window.sessionStorage;\n  s.setItem('k', secret);\n  return <CopyBtn value={window.sessionStorage.getItem('k') ?? ''} />;",
      "window.sessionStorage.getItem('k') ?? ''",
    ],
    [
      "kept on a global function through Reflect",
      "  Reflect.set(parseInt, 'leak', secret);\n  return <CopyBtn value={String(Reflect.get(parseInt, 'leak'))} />;",
      "String(Reflect.get(parseInt, 'leak'))",
    ],
  ].map(([what, body, value]) => ({
    name: `a copy button fed from a prop ${what}, declared only as copyable`,
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to: `export function Shown({ secret }: { secret: string }) {\n${body}\n}\n\nexport function BalanceView({`,
      },
      {
        file: BALANCE,
        from: 'import { FiatValue } from "./FiatValue";',
        to: 'import { FiatValue } from "./FiatValue";\nimport { useEffect, useState } from "react";',
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#Shown: ${value}",` },
    ],
    // `Echo` is left undeclared on purpose: the guard reads this source and
    // cannot see what another element does with the setter, and `Shown` is
    // never rendered, so the missing name never runs.
    ...(body.includes("<Echo ") ? { undeclared: ["Echo"] } : {}),
  })),
  // A parameter the component defaults or writes holds its own functions, not
  // the caller's: picking one by the phrase rebuilds the phrase.
  ...[
    ["a second parameter with a default", "{ secret }: { secret: string }, table: Record<string, () => void> = {}"],
    [
      "a prop with a default",
      "{ secret, table = {} }: { secret: string; table?: Record<string, () => void> }",
    ],
  ].map(([what, params]) => ({
    name: `a copy button fed from a prop rebuilt by picking which function in ${what} to call, declared only as copyable`,
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to: `export function Shown(${params}) {\n  let out = "";\n  for (const ch of "abcdefghijklmnopqrstuvwxyz ") table[ch] = () => {\n    out += ch;\n  };\n  for (const c of secret) table[c]?.();\n  return <CopyBtn value={out} />;\n}\n\nexport function BalanceView({`,
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#Shown: out",` },
    ],
  })),
  {
    name: "a copy button reading back the page through a module-level alias of document, declared only as copyable",
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to: "const doc = globalThis.document;\n\nexport function Shown({ secret }: { secret: string }) {\n  return (\n    <>\n      <span>{secret}</span>\n      <CopyBtn value={doc.body.textContent ?? ''} />\n    </>\n  );\n}\n\nexport function BalanceView({",
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#Shown: doc.body.textContent ?? ''",` },
    ],
  },
  // What code outside the component keeps, or what decides that a line inside
  // it runs: a helper, a store reached through a helper, a context, a throw, an
  // optional chain, a default. Declaring the copied value alone is not enough.
  ...[
    [
      "kept by a module helper",
      'let box = "";\nfunction keep(v: string) {\n  box = v;\n}\nfunction give() {\n  return box;\n}',
      "Shown",
      "  keep(secret);\n  return <CopyBtn value={give()} />;",
      "give()",
    ],
    [
      "kept in sessionStorage reached through a module helper",
      "const ss = () => sessionStorage;",
      "Shown",
      // Single quotes: the value is pasted into a double-quoted string in the test.
      "  ss().setItem('k', secret);\n  return <CopyBtn value={ss().getItem('k')} />;",
      "ss().getItem('k')",
    ],
    [
      "handed on through a context",
      'const Ctx = createContext("");\nfunction Inner() {\n  const v = useContext(Ctx);\n  return <CopyBtn value={v} />;\n}',
      "Inner",
      "  return (\n    <Ctx.Provider value={secret}>\n      <Inner />\n    </Ctx.Provider>\n  );",
      "v",
    ],
    [
      "rebuilt by which letters a built-in lets through without throwing",
      "",
      "Shown",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  let out = "";\n  for (let i = 0; i < 64; i++)\n    for (const c of A) {\n      try {\n        "".repeat(secret[i] === c ? 1 : -1);\n        out += c;\n      } catch {}\n    }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt by which letters a module helper lets through without throwing",
      'const A = "abcdefghijklmnopqrstuvwxyz ";\nconst must = (b: boolean) => {\n  if (!b) throw 0;\n};',
      "Shown",
      '  let out = "";\n  for (let i = 0; i < 64; i++)\n    for (const c of A) {\n      try {\n        must(secret[i] === c);\n        out += c;\n      } catch {}\n    }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt by which letters a local helper lets through without throwing",
      "",
      "Shown",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  const must = (b: boolean) => {\n    if (!b) throw 0;\n  };\n  let out = "";\n  for (let i = 0; i < 64; i++)\n    for (const c of A) {\n      try {\n        must(secret[i] === c);\n        out += c;\n      } catch {}\n    }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt by which optional chains go on",
      "",
      "Shown",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  let out = "";\n  for (let i = 0; i < 64; i++)\n    for (const c of A) (secret[i] === c ? "" : undefined)?.charAt((out += c, 0));\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt by which parameter defaults run",
      "",
      "Shown",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  let out = "";\n  for (let i = 0; i < 64; i++)\n    for (const c of A) {\n      const g = (x: string | undefined = (out += c)) => x;\n      g(secret[i] === c ? undefined : "");\n    }\n  return <CopyBtn value={out} />;',
      "out",
    ],
    [
      "rebuilt by which destructuring defaults run",
      "",
      "Shown",
      '  const A = "abcdefghijklmnopqrstuvwxyz ";\n  let out = "";\n  for (let i = 0; i < 64; i++)\n    for (const c of A) {\n      const { z = (out += c) }: { z?: string } = secret[i] === c ? {} : { z: "" };\n      void z;\n    }\n  return <CopyBtn value={out} />;',
      "out",
    ],
  ].map(([what, prelude, at, body, value]) => ({
    name: `a copy button fed from a prop ${what}, declared only as copyable`,
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to: `${prelude}\n\nexport function Shown({ secret }: { secret: string }) {\n${body}\n}\n\nexport function BalanceView({`,
      },
      {
        file: BALANCE,
        from: 'import { FiatValue } from "./FiatValue";',
        to: 'import { FiatValue } from "./FiatValue";\nimport { createContext, useContext } from "react";',
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#${at}: ${value}",` },
    ],
  })),
  // In a file with no copy button yet, so nothing else it already holds goes
  // missing when the import is not followed.
  {
    name: "a copy button imported as CopyBtn.js and fed from a prop, declared only as copyable",
    edits: [
      {
        file: TESTNET_BADGE,
        from: 'import type { PhoenixNetwork } from "@/lib/cardano";',
        to:
          'import type { PhoenixNetwork } from "@/lib/cardano";\n' +
          'import { CopyBtn } from "@/components/CopyBtn.js";\n\n' +
          "export function Shown({ secret }: { secret: string }) {\n" +
          "  return <CopyBtn value={secret} />;\n" +
          "}",
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${TESTNET_BADGE}#Shown: secret",` },
    ],
  },
  // A held import.meta exported, so the write to it sits in a file whose own
  // uses of the holder the check never sees.
  {
    name: "a copy button fed from import.meta.env written through an exported holder, declared only as copyable",
    edits: [
      {
        file: TESTNET_BADGE,
        from: 'import type { PhoenixNetwork } from "@/lib/cardano";',
        to:
          'import type { PhoenixNetwork } from "@/lib/cardano";\n\n' +
          "export const held = import.meta as unknown as { env: Record<string, string> };",
      },
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to:
          "export function Shown({ secret }: { secret: string }) {\n" +
          "  held.env.VITE_SHOWN = secret;\n" +
          '  return <CopyBtn value={import.meta.env.VITE_SHOWN ?? ""} />;\n' +
          "}\n\nexport function BalanceView({",
      },
      {
        file: BALANCE,
        from: 'import { FiatValue } from "./FiatValue";',
        to: 'import { FiatValue } from "./FiatValue";\nimport { held } from "./TestnetBadge";',
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#Shown: import.meta.env.VITE_SHOWN ?? \\"\\"",` },
    ],
  },
  // Needs no line in the list at all: the button arrives under a name the
  // value list never reads, from a path no import spells out.
  {
    name: "a copy button loaded by import() from a path built at run time",
    edits: [
      {
        file: TESTNET_BADGE,
        from: 'import type { PhoenixNetwork } from "@/lib/cardano";',
        to:
          'import type { PhoenixNetwork } from "@/lib/cardano";\n' +
          'import { lazy } from "react";\n\n' +
          'const part = "CopyBtn";\n' +
          "const Lazy = lazy(() => import(`../${part}.tsx`).then((m) => ({ default: m[part] })));\n\n" +
          "export function Shown({ secret }: { secret: string }) {\n" +
          "  return <Lazy value={secret} />;\n" +
          "}",
      },
    ],
  },
  // The state hook under another name: its setter is one the value list never
  // follows, so the state reads as a constant.
  {
    name: "a copy button fed from a prop through a renamed useState, declared only as copyable",
    edits: [
      {
        file: BALANCE,
        from: "export function BalanceView({",
        to:
          "export function Shown({ secret }: { secret: string }) {\n" +
          '  const [shown, setShown] = useLater("");\n' +
          "  useEffect(() => {\n    setShown(secret);\n  }, [secret]);\n" +
          "  return <CopyBtn value={shown} />;\n}\n\nexport function BalanceView({",
      },
      {
        file: BALANCE,
        from: 'import { FiatValue } from "./FiatValue";',
        to: 'import { FiatValue } from "./FiatValue";\nimport { useEffect, useState as useLater } from "react";',
      },
      { file: COPY_GUARD_TEST, from: COPYABLE_ANCHOR, to: `${COPYABLE_ANCHOR}\n    "${BALANCE}#Shown: shown",` },
    ],
  },
  // Needs no line in the list: `import.meta.glob` loads the button by a
  // pattern, and here the pattern does not even spell the file's name.
  {
    name: "a copy button loaded by import.meta.glob",
    edits: [
      {
        file: TESTNET_BADGE,
        from: 'import type { PhoenixNetwork } from "@/lib/cardano";',
        to:
          'import type { PhoenixNetwork } from "@/lib/cardano";\n\n' +
          "type Mods = Record<string, Record<string, (p: { value: string }) => JSX.Element>>;\n" +
          'const mods = (import.meta as unknown as { glob: (p: string, o: { eager: true }) => Mods }).glob("../C*.tsx", { eager: true });\n' +
          "const Btn = Object.values(Object.values(mods)[0])[0];\n\n" +
          "export function Shown({ secret }: { secret: string }) {\n" +
          "  return <Btn value={secret} />;\n" +
          "}",
      },
    ],
  },
  {
    name: "a copy button loaded by import.meta.glob through a variable cast to look like env",
    edits: [
      {
        file: TESTNET_BADGE,
        from: 'import type { PhoenixNetwork } from "@/lib/cardano";',
        to:
          'import type { PhoenixNetwork } from "@/lib/cardano";\n\n' +
          "type Mods = Record<string, Record<string, (p: { value: string }) => JSX.Element>>;\n" +
          "const meta = import.meta as unknown as { env?: unknown };\n\n" +
          "// MUT_COPY_GLOB_VIA_META: called inside the component, not at module load —\n" +
          "// vite rewrites only a literal `import.meta.glob`, so this call has no glob to\n" +
          "// run and would throw at load in every test that imports the badge.\n" +
          "export function Shown({ secret }: { secret: string }) {\n" +
          '  const mods = (meta as unknown as { glob: (p: string, o: { eager: true }) => Mods }).glob("../C*.tsx", { eager: true });\n' +
          "  const Btn = Object.values(Object.values(mods)[0])[0];\n" +
          "  return <Btn value={secret} />;\n" +
          "}",
      },
    ],
    marker: "MUT_COPY_GLOB_VIA_META",
  },
  {
    name: "a locale file that parses to null passes as a namespace with no keys",
    file: LOCALES_GATE,
    from: 'if (json === null || typeof json !== "object" || Array.isArray(json)) {',
    to: "if (false) {",
  },
  // ── The extension talking to real dApps: who answers which request, what a
  // read returns, and which error code a refusal carries. Every one of these
  // was a dead end for a site before it was fixed. ──
  {
    name: "an answer from another window settles the request (port check gone)",
    file: PENDING,
    from: "if (!w || w.port !== port) return false;",
    to: "if (!w) return false;",
  },
  {
    name: "request ids are a counter again, guessable and restarting per worker",
    file: PENDING,
    from: "newId: () => string = randomId",
    to: "newId: () => string = ((n) => () => String(++n))(0)",
  },
  {
    name: "a colliding id is not re-drawn, two requests share one",
    file: PENDING,
    from: "      while (waiting.has(id)) id = newId();\n",
    to: "",
  },
  {
    name: "closing a window settles every window's requests",
    file: PENDING,
    from: "        if (w.port !== port) continue;\n",
    to: "",
  },
  {
    name: "closing the old window unregisters the new one",
    file: PENDING,
    from: "windows.get(origin) === port",
    to: "windows.has(origin)",
  },
  {
    name: "own reward withdrawal: stake key justified but never signed",
    file: SIGN_FOREIGN,
    from: "\n        add(account.stakeKeyHashHex);",
    to: "",
  },
  {
    name: "a zero-ADA UTxO from the indexer is encoded instead of refused",
    file: UTXO_CBOR,
    from: "(!allowZero && n === BigInt(0))",
    to: "false",
  },
  {
    name: "getUtxos answers an empty list instead of the inputs signing reads",
    file: APPROVE,
    from: "return { ok: true, value: encodeInputsAsUtxosHex(list) };",
    to: "return { ok: true, value: [] as string[] }; /* MUT_GETUTXOS_EMPTY */",
    marker: "MUT_GETUTXOS_EMPTY",
  },
  {
    name: "getUtxos answers the full list when `amount` cannot be covered, instead of null",
    file: APPROVE,
    from: "if (!picked) return { ok: true, value: null };",
    to: "if (!picked) return { ok: true, value: encodeInputsAsUtxosHex(list) }; /* MUT_GETUTXOS_AMOUNT */",
    marker: "MUT_GETUTXOS_AMOUNT",
  },
  {
    name: "getUtxos `paginate` past the end answers an empty page, not PaginateError",
    file: APPROVE,
    from: 'if ("maxSize" in paged) return { ok: false, error: paginateError(paged.maxSize) };',
    to: 'if ("maxSize" in paged) return { ok: true, value: [] as string[] }; /* MUT_PAGINATE */',
    marker: "MUT_PAGINATE",
  },
  {
    name: "getBalance answers zero instead of the summed inputs",
    file: APPROVE,
    from: "value: encodeBalanceHex(await wp.getInputs())",
    to: 'value: "00"',
  },
  {
    name: "the window opens account 0 whatever account the person last used",
    file: APPROVE,
    from: "w.accountIndex ?? 0",
    to: "0",
  },
  {
    name: "signData parked on a screen whose approve button never enables",
    file: APPROVE,
    from: 'if (req.method === "signData") {',
    to: "if (false) {",
  },
  {
    name: "Reject on submitTx answers 2, which TxSendError reads as Failure",
    file: APPROVE,
    from: '? sendRefused(t("cip30_declined"))',
    to: '? /* MUT_SUBMIT_REJECT */ declined(t("cip30_declined"))',
    marker: "MUT_SUBMIT_REJECT",
  },
  {
    name: "Send on submitTx signs instead of broadcasting",
    file: APPROVE,
    from: 'req.method === "submitTx" ? broadcast() : sign()',
    to: "sign()",
  },
  {
    name: "the address count is a hard-coded English word again",
    file: APPROVE,
    from: '{t("cip30_address_count", { n: allAddresses(account).length })}',
    to: "{allAddresses(account).length} addresses",
  },
  {
    name: "Reject on the connect screen answers UserDeclined (2) instead of APIError.Refused (-3)",
    file: APPROVE,
    from: '<button onClick={() => answer({ ok: false, error: refused(t("cip30_declined")) })}>',
    to: '<button onClick={() => answer({ ok: false, error: declined(t("cip30_declined")) })}>',
  },
  {
    name: "a signing step that fails answers UserDeclined instead of ProofGeneration",
    file: APPROVE,
    from: "error: proofFailed(key ? t(key, { defaultValue: key }) : e instanceof Error ? e.message : String(e)),",
    to: "error: declined(key ? t(key, { defaultValue: key }) : e instanceof Error ? e.message : String(e)),",
  },
  {
    name: "a request arriving after the idle lock is served by whatever account the ref holds",
    file: APPROVE,
    from: "      if (acct !== account) {",
    to: "      if (false) {",
  },
  {
    name: "the idle lock leaves the port open",
    file: APPROVE,
    from: "      p.disconnect();",
    to: "      void p;",
  },
  {
    name: "the idle lock leaves the account in the ref that requests read",
    file: APPROVE,
    from: "      accountRef.current = null;",
    to: "      void 0; /* MUT_APPROVE_LOCK_REF */",
    marker: "MUT_APPROVE_LOCK_REF",
  },
  // ── signTx, both layers: each rule the screen applies, and the same rule
  // again in the function that holds the key. Each mutant plants its own
  // marker, and the runner reads the result only once the marker is in the
  // file. The drip-pot claim tests put back exactly one of these on a claim
  // that otherwise signs, and match the gate's own code or sentence. ──
  {
    name: "signer: a tx declaring its own script fails (is_valid = false) is signed",
    file: SIGN_FOREIGN,
    from: "if (Array.isArray(whole) && whole.length >= 3 && whole[2] === false) {",
    to: "if (false /* MUT_SF_INVALID */) {",
    marker: "MUT_SF_INVALID",
  },
  // The signer's own certificate gate is the first of two: `summariseTx`, which
  // the signer runs before any key is used, refuses with the same code. Lifting
  // only this one is an equivalent mutant (the screen's gate still refuses, and
  // has its own entry below), so a certificate is signed only with both gone.
  {
    name: "signer: a certificate from a website is signed",
    marker: "MUT_SF_CERT",
    edits: [
      {
        file: SIGN_FOREIGN,
        from: "if (certs !== undefined && setOf(certs).length > 0) throw",
        to: "if (certs !== undefined && false /* MUT_SF_CERT */) throw",
      },
      {
        file: TX_SUMMARY,
        from: 'if (n !== 0) bad("this transaction carries a certificate',
        to: 'if (false) bad("this transaction carries a certificate',
      },
    ],
  },
  // ── Tokens a website's transaction creates: listed per unit, each one
  // holding the signature until the person ticks that unit. foreignMint.test.ts
  // pins the summary and the signer, TxSummaryView.test.tsx the boxes. ──
  {
    name: "mint-confirm: the signer signs a created token nobody confirmed",
    file: SIGN_FOREIGN,
    from: "if (unconfirmedMints.length > 0) throw",
    to: "if (false /* MUT_MINT_SIGNER */) throw",
    marker: "MUT_MINT_SIGNER",
  },
  {
    name: "mint-confirm: a created token does not hold the Sign button",
    file: TX_SUMMARY,
    from: "    ...summary.foreignMintList.map((m) => mintConfirmKey(m.unit)),\n",
    to: "    /* MUT_MINT_SCREEN */\n",
    marker: "MUT_MINT_SCREEN",
  },
  {
    name: "mint-confirm: the created tokens are never shown",
    file: TX_SUMMARY_VIEW,
    from: "{summary.foreignMintList.length > 0 && (",
    to: "{/* MUT_MINT_VIEW */ false && summary.foreignMintList.length > 0 && (",
    marker: "MUT_MINT_VIEW",
  },
  {
    name: "mint-confirm: one confirmation per policy instead of per unit",
    file: TX_SUMMARY,
    from: "export const mintConfirmKey = (unit: string): string => `mint:${unit}`;",
    to: "export const mintConfirmKey = (unit: string): string => `mint:${unit.slice(0, 56)}`; /* MUT_MINT_POLICY */",
    marker: "MUT_MINT_POLICY",
  },
  {
    name: "mint-confirm: a token's confirmation shares its key with a withdrawal's",
    file: TX_SUMMARY,
    from: "export const mintConfirmKey = (unit: string): string => `mint:${unit}`;",
    to: "export const mintConfirmKey = (unit: string): string => unit; /* MUT_MINT_SHARED_KEY */",
    marker: "MUT_MINT_SHARED_KEY",
  },
  {
    name: "mint-confirm: a mint redeemer is placed by body order, not ledger order",
    file: TX_SUMMARY,
    from: '.map((k) => Buffer.from(k as Uint8Array).toString("hex")).sort()',
    to: '.map((k) => Buffer.from(k as Uint8Array).toString("hex")) /* MUT_MINT_ORDER */',
    marker: "MUT_MINT_ORDER",
  },
  {
    name: "mint-confirm: a mint of zero is described",
    file: TX_SUMMARY,
    from: "if (qty === BigInt(0)) bad(",
    to: "if (false /* MUT_MINT_ZERO */) bad(",
    marker: "MUT_MINT_ZERO",
  },
  // ── #80 follow-ups: a created token whose policy has no redeemer in a body
  // that commits to script data says the page can attach one; an empty asset
  // name is labelled in the created and burn lists (TxSummaryView.test.tsx);
  // a mint field that is not a map is refused as undescribable
  // (foreignMint.test.ts). ──
  {
    name: "mint-followups: no 'may attach' note for a token without a mint redeemer",
    file: TX_SUMMARY_VIEW,
    from: "{!m.script && summary.scriptDataCommitted && (",
    to: "{/* MUT_MINT_ATTACH_NOTE */ false && !m.script && summary.scriptDataCommitted && (",
    marker: "MUT_MINT_ATTACH_NOTE",
  },
  {
    name: "mint-followups: the 'may attach' note ignores whether the body commits to script data",
    file: TX_SUMMARY_VIEW,
    from: "{!m.script && summary.scriptDataCommitted && (",
    to: "{/* MUT_MINT_ATTACH_ALWAYS */ !m.script && (",
    marker: "MUT_MINT_ATTACH_ALWAYS",
  },
  {
    name: "mint-followups: an empty asset name renders as no name at all",
    file: TX_SUMMARY_VIEW,
    from: 'asset.assetNameHex === "" ? t("cip30_asset_no_name")',
    to: 'false /* MUT_NO_NAME_LABEL */ ? t("cip30_asset_no_name")',
    marker: "MUT_NO_NAME_LABEL",
  },
  {
    name: "mint-followups: the burn list drops the no-name label",
    file: TX_SUMMARY_VIEW,
    from: "                <AssetAmount asset={b} amount={b.amount} />",
    to: "                {`${b.amount.toString()} ${assetNameOnly(b.assetNameHex) /* MUT_BURN_NO_NAME */} · ${b.policyId}`}",
    marker: "MUT_BURN_NO_NAME",
  },
  {
    name: "mint-followups: the signer refuses a non-map mint field as not a transaction",
    file: SIGN_FOREIGN,
    from: "  let summary: TxSummary;\n  try {\n",
    to: '  if (b.get(9) !== undefined && !(b.get(9) instanceof Map)) throw new LocalSignError("sign_foreign_not_a_tx"); /* MUT_MINT_NOT_MAP_CODE */\n  let summary: TxSummary;\n  try {\n',
    marker: "MUT_MINT_NOT_MAP_CODE",
  },
  {
    name: "mint-followups: the decoder reads a non-map mint field without refusing it",
    file: TX_SUMMARY,
    from: 'if (!(raw instanceof Map)) bad("this transaction mints in a shape this wallet cannot read");',
    to: 'if (false /* MUT_MINT_NOT_MAP_READ */) bad("this transaction mints in a shape this wallet cannot read");',
    marker: "MUT_MINT_NOT_MAP_READ",
  },
  {
    name: "signer: a body for another network is signed",
    file: SIGN_FOREIGN,
    from: "if (declaredNetwork !== undefined && Number(declaredNetwork) !== ledgerNetworkId) {",
    to: "if (false /* MUT_SF_NET */) {",
    marker: "MUT_SF_NET",
  },
  {
    name: "signer: collateral this wallet does not hold is passed over instead of refused",
    file: SIGN_FOREIGN,
    from: 'if (what === "collateral") throw',
    to: 'if (false /* MUT_SF_COLL */) throw',
    marker: "MUT_SF_COLL",
  },
  // ── The CBOR dup-key walker's identity, reverted to raw bytes per branch.
  // Each revert reopens a class of hidden-field attack the decoder would
  // collapse (integer re-encoding, text definite/indefinite, integer-valued
  // float). The dup-key suite pins each one. ──
  {
    name: "cbor-dup: an integer key's identity is its raw bytes again (0x04 != 0x1804)",
    file: CBOR_DUP,
    from: "    return arg === null ? rawHex(bytes, start, end) : `${major}:${arg}`;",
    to: "    return (void arg, rawHex(bytes, start, end)); /* MUT_CBOR_DUP_INT_RAW */",
    marker: "MUT_CBOR_DUP_INT_RAW",
  },
  {
    name: "cbor-dup: a text key's identity is its raw bytes again (definite != indefinite)",
    file: CBOR_DUP,
    from: "    return `3:${textContentHex(bytes, start)}`;",
    to: "    return (void textContentHex(bytes, start), rawHex(bytes, start, end)); /* MUT_CBOR_DUP_TEXT_RAW */",
    marker: "MUT_CBOR_DUP_TEXT_RAW",
  },
  {
    name: "cbor-dup: a float key's identity is its raw bytes again (float 4.0 != int 4)",
    file: CBOR_DUP,
    from: "    return Number.isFinite(v) && Number.isInteger(v) ? intIdentityFromValue(v) : `7f:${v}`;",
    to: "    return (void intIdentityFromValue(v), rawHex(bytes, start, end)); /* MUT_CBOR_DUP_FLOAT_RAW */",
    marker: "MUT_CBOR_DUP_FLOAT_RAW",
  },
  {
    name: "screen: a tx declaring its own script fails is described",
    file: TX_SUMMARY,
    from: "if (decoded.length >= 3 && decoded[2] === false) {",
    to: "if (false /* MUT_TS_INVALID */) {",
    marker: "MUT_TS_INVALID",
  },
  {
    name: "screen: a certificate is described as if nothing were handed over",
    file: TX_SUMMARY,
    from: 'if (n !== 0) bad("this transaction carries a certificate',
    to: 'if (false /* MUT_TS_CERT */) bad("this transaction carries a certificate',
    marker: "MUT_TS_CERT",
  },
  {
    name: "screen: a body for another network is described",
    file: TX_SUMMARY,
    from: "if (declaredNetwork !== undefined && Number(declaredNetwork) !== networkId) {",
    to: "if (false /* MUT_TS_NET */) {",
    marker: "MUT_TS_NET",
  },
  {
    name: "screen: collateral this wallet cannot value is skipped instead of refused",
    file: TX_SUMMARY,
    from: "    if (!held) {\n      bad(\"this transaction puts up collateral",
    to: "    if (!held) continue; /* MUT_TS_COLL */\n    if (false) {\n      bad(\"this transaction puts up collateral",
    marker: "MUT_TS_COLL",
  },
  {
    name: "screen: the collateral at risk is computed but never shown",
    file: TX_SUMMARY_VIEW,
    from: "{summary.collateral && (",
    to: "{/* MUT_VIEW_COLL */ false && summary.collateral && (",
    marker: "MUT_VIEW_COLL",
  },
  {
    name: "screen: the burn is computed but never shown",
    file: TX_SUMMARY_VIEW,
    from: "{summary.burns.length > 0 && (",
    to: "{/* MUT_VIEW_BURN */ false && summary.burns.length > 0 && (",
    marker: "MUT_VIEW_BURN",
  },
  {
    name: "getCollateral puts up more than the 5 ADA cap when a site asks",
    file: APPROVE,
    from: "if (want.lovelace > COLLATERAL_CAP_LOVELACE) return",
    to: "if (false /* MUT_COLL_CAP */) return",
    marker: "MUT_COLL_CAP",
  },
  {
    name: "signTx ignores partialSign = false and returns a partial witness set",
    file: APPROVE,
    from: "const partial = phase.req.params[1] === true;",
    to: "const partial = true; /* MUT_PARTIAL */",
    marker: "MUT_PARTIAL",
  },
  // ── Review round on the CIP-30 claim: what counts as change, what a coin
  // offered as collateral may hold, and what the screen claims about money. ──
  {
    // The screen grows its own copy of the rule — the old one, "a datum means
    // it left" — and drifts from the readers, which keep a datum at a key
    // address. The parity cases in ownUtxo.test.ts exist to catch exactly this.
    name: "screen: change is decided by a second copy of the rule that skips every datum",
    file: TX_SUMMARY,
    from: "const mine = ownAddress && walletOwnsOutput({ addressHex, datum, referenceScript: false });",
    to: "const mine = ownAddress && !datum; /* MUT_TS_OWN_DATUM */",
    marker: "MUT_TS_OWN_DATUM",
  },
  {
    name: "screen: change under a datum is counted but no longer listed with its datum flag",
    file: TX_SUMMARY,
    from: "      if (datum) {\n        toSelfWithDatum.push({",
    to: "      if (false /* MUT_TS_SELF_DATUM_LIST */) {\n        toSelfWithDatum.push({",
    marker: "MUT_TS_SELF_DATUM_LIST",
  },
  {
    name: "approval window: the change-under-a-datum section is not rendered",
    file: TX_SUMMARY_VIEW,
    from: "{summary.toSelfWithDatum.length > 0 && (",
    to: "{false /* MUT_VIEW_SELF_DATUM */ && (",
    marker: "MUT_VIEW_SELF_DATUM",
  },
  // ── The one rule for own UTxOs, and every reader that must use it ──
  {
    name: "own-utxo rule: a UTxO carrying a reference script is the wallet's to spend",
    file: OWN_UTXO,
    from: "  if (o.referenceScript) return false;",
    to: "  if (false /* MUT_OWN_REFSCRIPT */) return false;",
    marker: "MUT_OWN_REFSCRIPT",
  },
  {
    name: "own-utxo rule: a datum at a script address is the wallet's to spend",
    file: OWN_UTXO,
    from: "  if (o.datum && !paymentCredentialIsKey(o.addressHex)) return false;",
    to: "  if (false /* MUT_OWN_SCRIPT_DATUM */) return false;",
    marker: "MUT_OWN_SCRIPT_DATUM",
  },
  {
    name: "own-utxo rule: an inline datum that is not hex is read as a datum",
    file: OWN_UTXO,
    from: '    if (typeof inline !== "string" || !HEX_RE.test(inline)) {',
    to: "    if (false /* MUT_READ_DATUM_SHAPE */) {",
    marker: "MUT_READ_DATUM_SHAPE",
  },
  {
    name: "own-utxo rule: a datum hash that is not 32 bytes of hex is read as a datum",
    file: OWN_UTXO,
    from: '    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/i.test(hash)) {',
    to: "    if (false /* MUT_READ_HASH_SHAPE */) {",
    marker: "MUT_READ_HASH_SHAPE",
  },
  {
    name: "Koios reader: drifts back to skipping every inline datum",
    file: PROVIDER,
    from: "    const chainDatum = readChainDatum(inlineHex, r.datum_hash, where);",
    to:
      "    if (r.inline_datum != null) continue; /* MUT_KOIOS_OLD_SKIP */\n" +
      "    const chainDatum = readChainDatum(inlineHex, r.datum_hash, where);",
    marker: "MUT_KOIOS_OLD_SKIP",
  },
  {
    name: "Koios reader: an inline datum not shaped { bytes } is read as no datum",
    file: PROVIDER,
    from: '      if (typeof d !== "object" || typeof d.bytes !== "string") {',
    to: "      if (false /* MUT_KOIOS_DATUM_SHAPE */) {",
    marker: "MUT_KOIOS_DATUM_SHAPE",
  },
  {
    name: "koios base: a partial answer with no readable range is taken as whole",
    file: PROVIDER,
    from: "  } else if (res.status === 206) {",
    to: "  } else if (false /* MUT_KOIOS_HIDDEN_RANGE */) {",
    marker: "MUT_KOIOS_HIDDEN_RANGE",
  },
  {
    name: "koios base: a path that parses to another host is read as this site",
    file: "src/lib/cardano/chainSource.ts",
    from: "    if (u.origin !== site) throw",
    to: "    if (false /* MUT_KOIOS_OTHER_HOST */) throw",
    marker: "MUT_KOIOS_OTHER_HOST",
  },
  {
    name: "koios base: a root ending in a bare question mark is accepted",
    file: "src/lib/cardano/chainSource.ts",
    from: "  if (/[?#]/.test(src.base)) throw",
    to: "  if (u.search || u.hash /* MUT_KOIOS_EMPTY_QUERY */) throw",
    marker: "MUT_KOIOS_EMPTY_QUERY",
  },
  {
    name: "koios base: the extension builds against a root it will refuse to read",
    file: "extension/vite.config.ts",
    from: "    if (koiosRoot) resolveKoiosRoot(koiosRoot, null);",
    to: "    void resolveKoiosRoot; /* MUT_KOIOS_BUILD_UNCHECKED */",
    marker: "MUT_KOIOS_BUILD_UNCHECKED",
  },
  {
    name: "Blockfrost reader: drifts back to skipping every datum",
    file: BLOCKFROST,
    from: "      const chainDatum = readChainDatum(r.inline_datum, r.data_hash, `${r.tx_hash}#${r.output_index}`);",
    to:
      "      if (r.inline_datum != null || r.data_hash != null) continue; /* MUT_BF_OLD_SKIP */\n" +
      "      const chainDatum = readChainDatum(r.inline_datum, r.data_hash, `${r.tx_hash}#${r.output_index}`);",
    marker: "MUT_BF_OLD_SKIP",
  },
  {
    name: "CIP-30 reader: drifts back to skipping every datum",
    file: TX,
    from: "  return decodeOwnUtxosWhere(utxosHex, (f) => walletOwnsOutput(f));",
    to: "  return decodeOwnUtxosWhere(utxosHex, (f) => !f.datum /* MUT_CIP30_OLD_SKIP */ && walletOwnsOutput(f));",
    marker: "MUT_CIP30_OLD_SKIP",
  },
  {
    name: "getUtxos: an input under a datum is described to the dApp without it",
    file: UTXO_CBOR,
    from: '    if (d === undefined) return Encoder.encode([ref, [addr, value]]).toString("hex");',
    to: '    if (true /* MUT_CBOR_DATUM */) return Encoder.encode([ref, [addr, value]]).toString("hex");',
    marker: "MUT_CBOR_DATUM",
  },
  {
    name: "getUtxos: an inline datum that is not hex is encoded anyway",
    file: UTXO_CBOR,
    from: '    if (d.kind === "inline" && HEX_RE.test(d.cborHex) && d.cborHex.length > 0) {',
    to: '    if (d.kind === "inline" /* MUT_CBOR_INLINE_SHAPE */) {',
    marker: "MUT_CBOR_INLINE_SHAPE",
  },
  {
    name: "getUtxos: a datum hash that is not 32 bytes is encoded anyway",
    file: UTXO_CBOR,
    from: '    } else if (d.kind === "hash" && /^[0-9a-f]{64}$/i.test(d.hashHex)) {',
    to: '    } else if (d.kind === "hash" /* MUT_CBOR_HASH_SHAPE */) {',
    marker: "MUT_CBOR_HASH_SHAPE",
  },
  {
    name: "screen: a collateral return carrying a datum is described",
    file: TX_SUMMARY,
    from: "if (r.datum) bad(\"this transaction's collateral return carries a datum",
    to: "if (false /* MUT_TS_COLL_RET_DATUM */) bad(\"this transaction's collateral return carries a datum",
    marker: "MUT_TS_COLL_RET_DATUM",
  },
  {
    // The coin filter alone is redundant now (`consider` checks the total), so
    // the mutant removes both: what it measures is "a single coin over the cap
    // is offered", not "one of two equal checks was dropped".
    name: "getCollateral offers a single coin larger than the 5 ADA cap",
    edits: [
      {
        file: UTXO_SELECT,
        from: ".filter((i) => (i.tokens ?? []).length === 0 && lovelaceOf(i) <= COLLATERAL_CAP_LOVELACE)",
        to: ".filter((i) => (i.tokens ?? []).length === 0)",
      },
      {
        file: UTXO_SELECT,
        from: "if (sum < target || sum > COLLATERAL_CAP_LOVELACE) return;",
        to: "if (sum < target || (coins.length > 1 && sum > COLLATERAL_CAP_LOVELACE /* MUT_COLL_COIN_CAP */)) return;",
      },
    ],
    marker: "MUT_COLL_COIN_CAP",
  },
  {
    name: "getCollateral combines coins whose sum is over the 5 ADA cap",
    file: UTXO_SELECT,
    from: "if (sum < target || sum > COLLATERAL_CAP_LOVELACE) return;",
    to: "if (sum < target || (coins.length === 1 && sum > COLLATERAL_CAP_LOVELACE /* MUT_COLL_SUM_CAP */)) return;",
    marker: "MUT_COLL_SUM_CAP",
  },
  {
    name: "getCollateral never tries two coins (the greedy miss: 4 / 2.5 / 2.5 for 4.5 ADA)",
    file: UTXO_SELECT,
    from: "      consider([pool[a]!, pool[b]!]);",
    to: "      void 0; /* MUT_COLL_PAIRS */",
    marker: "MUT_COLL_PAIRS",
  },
  {
    name: "getCollateral takes a single coin over a set with a smaller total",
    file: UTXO_SELECT,
    from: "if (single) consider([single]);",
    to: "if (single) return [single]; /* MUT_COLL_SINGLE_FIRST */",
    marker: "MUT_COLL_SINGLE_FIRST",
  },
  {
    name: "getCollateral searches the smallest sub-target coins, which dust can fill",
    file: UTXO_SELECT,
    from: "below.slice(below.length - COLLATERAL_SEARCH_POOL)",
    to: "below.slice(0, COLLATERAL_SEARCH_POOL) /* MUT_COLL_POOL_SMALLEST */",
    marker: "MUT_COLL_POOL_SMALLEST",
  },
  {
    name: "screen: a withdrawal from someone else's reward account reads as 'your staking rewards'",
    file: TX_SUMMARY_VIEW,
    from: "{summary.withdrawals - summary.foreignWithdrawals > 0 && (",
    to: "{summary.withdrawals /* MUT_VIEW_OWN_WD */ > 0 && (",
    marker: "MUT_VIEW_OWN_WD",
  },
  {
    name: "signData shows right-to-left text as text",
    file: SIGN_DATA,
    from: "if (RIGHT_TO_LEFT.test(text)) return null;",
    to: "if (false /* MUT_SD_RTL */) return null;",
    marker: "MUT_SD_RTL",
  },
  {
    name: "signData's right-to-left check goes back to the seven scripts the old list named",
    file: RIGHT_TO_LEFT_FILE,
    from: "const RIGHT_TO_LEFT = /[\\u0590-\\u08ff\\ufb1d-\\ufdff\\ufe70-\\ufeff\\u{10800}-\\u{10fff}\\u{1e800}-\\u{1efff}]/u;",
    to: "const RIGHT_TO_LEFT = /* MUT_SD_RTL_SEVEN */ /[\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}\\p{Script=Samaritan}\\p{Script=Mandaic}]/u;",
    marker: "MUT_SD_RTL_SEVEN",
  },
  {
    name: "signData shows format characters (Cf) as text",
    file: SIGN_DATA,
    from: "const NOT_DRAWN_AS_ITSELF = /[\\p{Cf}\\p{Zl}",
    to: "const NOT_DRAWN_AS_ITSELF = /* MUT_SD_CF */ /[\\p{Zl}",
    marker: "MUT_SD_CF",
  },
  {
    name: "signData shows the line and paragraph separators (Zl, Zp) as text",
    file: SIGN_DATA,
    // The marker sits outside the regex: inside a character class, `/* … */`
    // is a list of characters, and the class would refuse every letter.
    from: "const NOT_DRAWN_AS_ITSELF = /[\\p{Cf}\\p{Zl}\\p{Zp}\\p{Co}",
    to: "const NOT_DRAWN_AS_ITSELF = /* MUT_SD_ZLZP */ /[\\p{Cf}\\p{Co}",
    marker: "MUT_SD_ZLZP",
  },
  {
    name: "signData shows private-use code points (Co) as text",
    file: SIGN_DATA,
    from: "\\p{Co}\\p{Cn}]/u;",
    to: "\\p{Cn}]/u; /* MUT_SD_CO */",
    marker: "MUT_SD_CO",
  },
  {
    name: "signData shows unassigned code points (Cn) as text",
    file: SIGN_DATA,
    from: "\\p{Co}\\p{Cn}]/u;",
    to: "\\p{Co}]/u; /* MUT_SD_CN */",
    marker: "MUT_SD_CN",
  },
  {
    name: "Sign reads the wallet again instead of signing from the view the summary used",
    file: APPROVE,
    from: "const witnessSetHex = signForeignTx(cbor, account, phase.view, partial, phase.confirmed ?? new Set());",
    to: "const witnessSetHex = signForeignTx(cbor, account, walletViewFrom(await localPort(account).getInputs(), await localPort(account).getOwnedAddressesHex()) /* MUT_SIGN_REREAD */, partial, phase.confirmed ?? new Set());",
    marker: "MUT_SIGN_REREAD",
  },
  {
    name: "the signer no longer applies the screen's refusals (field 22, foreign collateral return, …)",
    file: SIGN_FOREIGN,
    // An empty summary, so the withdrawal rule below it still has a list to read.
    from: "    summary = summariseTx(txCborHex, view.ownAddressesHex, view.held, ledgerNetworkId, view.heldWithScript);",
    to: "    summary = { ownRewardKeyHashes: [] } as unknown as TxSummary; /* MUT_SIGN_SHARED_RULES */",
    marker: "MUT_SIGN_SHARED_RULES",
  },
  {
    name: "a body naming the same input twice is counted twice",
    file: TX_SUMMARY,
    from: 'if (seenInputs.has(ref)) bad("this transaction names the same input twice");',
    to: 'if (false /* MUT_TS_DUP_INPUT */) bad("this transaction names the same input twice");',
    marker: "MUT_TS_DUP_INPUT",
  },
  {
    name: "the worker lets any extension page's port attach as a site's wallet window",
    file: WORKER,
    from: "  if (!fromWalletWindow(port)) return;",
    to: "  if (false /* MUT_WORKER_SENDER */) return;",
    marker: "MUT_WORKER_SENDER",
  },
  {
    name: "the worker accepts any sender URL that merely starts with approve.html",
    file: WORKER,
    from: "return url === full || url.startsWith(`${full}?`) || url.startsWith(`${full}#`);",
    to: "return url.startsWith(full) /* MUT_WORKER_PREFIX */;",
    marker: "MUT_WORKER_PREFIX",
  },
  // ── Review round three: the collateral cap on the signing path, the stake
  // witness agreement, the script-beside-foreign-inputs warning, a late summary,
  // a window without an id, signData text rules and screen, the no-amount
  // collateral rule, and each recipient's tokens and datum flag. ──
  {
    name: "approval window: a summary read for a request the person has left still lands (no cancel flag)",
    file: APPROVE,
    from: "        if (!cancelled) setPhase((cur) => (stillOnScreen(cur) ? { ...cur, summary, view } : cur));",
    to: "        /* MUT_APPROVE_CANCELLED */ setPhase((cur) => (stillOnScreen(cur) ? { ...cur, summary, view } : cur));",
    marker: "MUT_APPROVE_CANCELLED",
  },
  {
    name: "approval window: decidingFor accepts any decide screen, not only the one for this request",
    file: APPROVE,
    from: "  return cur.at === \"decide\" && cur.req === req;",
    to: "  return cur.at === \"decide\" /* MUT_APPROVE_REQ_GUARD */;",
    marker: "MUT_APPROVE_REQ_GUARD",
  },
  {
    name: "worker: a window opened without an id is waited on forever",
    file: WORKER,
    from: "    if (typeof created?.id !== \"number\") {",
    to: "    if (false /* MUT_WORKER_WINDOW_ID */) {",
    marker: "MUT_WORKER_WINDOW_ID",
  },
  {
    name: "signData shows DEL and the C1 controls (U+007F-U+009F) as text",
    file: SIGN_DATA,
    from: "  if (/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f]/.test(text)) return null;",
    to: "  if (/[\\u0000-\\u0008\\u000b-\\u001f]/.test(text) /* MUT_SIGNDATA_C1 */) return null;",
    marker: "MUT_SIGNDATA_C1",
  },
  {
    name: "signData shows default-ignorable code points as text",
    file: SIGN_DATA,
    from: "  if (DRAWN_AS_NOTHING.test(text.replace(EMOJI_PRESENTATION, \"$1\"))) return null;",
    to: "  /* MUT_SIGNDATA_IGNORABLE */",
    marker: "MUT_SIGNDATA_IGNORABLE",
  },
  {
    name: "signData refuses a heart with its emoji presentation selector",
    file: SIGN_DATA,
    from: "  if (DRAWN_AS_NOTHING.test(text.replace(EMOJI_PRESENTATION, \"$1\"))) return null;",
    to: "  if (DRAWN_AS_NOTHING.test(text) /* MUT_SIGNDATA_EMOJI_VS */) return null;",
    marker: "MUT_SIGNDATA_EMOJI_VS",
  },
  {
    name: "signData shows text with three or more blank lines in a row",
    file: SIGN_DATA,
    from: "  if (BLANK_LINES.test(shape)) return null;",
    to: "  /* MUT_SIGNDATA_BLANK_LINES */",
    marker: "MUT_SIGNDATA_BLANK_LINES",
  },
  {
    name: "signData shows text that ends after several line breaks",
    file: SIGN_DATA,
    from: "  if (edges.some((w) => w.length > MAX_EDGE_WHITESPACE || w.split(\"\\n\").length > 2)) return null;",
    to: "  if (edges.some((w) => w.length > MAX_EDGE_WHITESPACE) /* MUT_SIGNDATA_EDGE_WS */) return null;",
    marker: "MUT_SIGNDATA_EDGE_WS",
  },
  {
    name: "signData counts only spaces and tabs as blank between line breaks",
    file: SIGN_DATA,
    from: "const BLANK_LINES = new RegExp(String.raw`\\n${INKLESS}*\\n${INKLESS}*\\n${INKLESS}*\\n`, \"u\");",
    to: "const BLANK_LINES = /* MUT_SIGNDATA_BLANK_SPACE_TAB */ /\\n[ \\t]*\\n[ \\t]*\\n[ \\t]*\\n/;",
    marker: "MUT_SIGNDATA_BLANK_SPACE_TAB",
  },
  {
    name: "signData's edge rule goes back to \\s, which has no Braille blank",
    edits: [
      {
        file: SIGN_DATA,
        from: "const LEADING_BLANK = new RegExp(String.raw`^(?:${INKLESS}|\\n)+`, \"u\");",
        to: "const LEADING_BLANK = /* MUT_SIGNDATA_EDGE_BACKSLASH_S */ /^\\s+/;",
      },
      {
        file: SIGN_DATA,
        from: "const TRAILING_BLANK = new RegExp(String.raw`(?:${INKLESS}|\\n)+$`, \"u\");",
        to: "const TRAILING_BLANK = /\\s+$/;",
      },
    ],
    marker: "MUT_SIGNDATA_EDGE_BACKSLASH_S",
  },
  {
    name: "signData's blank set drops the Braille blank U+2800",
    file: SIGN_DATA,
    from: "const INKLESS = String.raw`(?:(?!\\n)[\\p{White_Space}\\u2800\\u115f\\u1160\\u3164\\uffa0])`;",
    to: "const INKLESS = String.raw`(?:(?!\\n)[\\p{White_Space}\\u115f\\u1160\\u3164\\uffa0])` /* MUT_SIGNDATA_NO_BRAILLE */;",
    marker: "MUT_SIGNDATA_NO_BRAILLE",
  },
  {
    name: "signData's blank set is only space and tab again",
    file: SIGN_DATA,
    from: "const INKLESS = String.raw`(?:(?!\\n)[\\p{White_Space}\\u2800\\u115f\\u1160\\u3164\\uffa0])`;",
    to: "const INKLESS = String.raw`(?:[ \\t])` /* MUT_SIGNDATA_INKLESS_SPACE_TAB */;",
    marker: "MUT_SIGNDATA_INKLESS_SPACE_TAB",
  },
  {
    name: "signData counts a combining mark on blank space as ink again",
    file: SIGN_DATA,
    from: '      out += onBlank ? " " : c;',
    to: "      out += c; /* MUT_SIGNDATA_STRAY_MARK_INK */",
    marker: "MUT_SIGNDATA_STRAY_MARK_INK",
  },
  {
    name: "signData no longer measures how blank a long line is",
    file: SIGN_DATA,
    from: "  if (mostlyBlank(shape)) return null;",
    to: "  /* MUT_SIGNDATA_NO_DENSITY */",
    marker: "MUT_SIGNDATA_NO_DENSITY",
  },
  {
    name: "signData's density limit lets a line through at 49 blanks in 64",
    file: SIGN_DATA,
    from: "    if (cols >= window && blank * 4 > cols * 3) return true;",
    to: "    if (cols >= window && blank * 4 > cols * 3 + 4) return true; /* MUT_SIGNDATA_DENSITY_OFF_BY_ONE */",
    marker: "MUT_SIGNDATA_DENSITY_OFF_BY_ONE",
  },
  {
    name: "signData no longer measures density on one line",
    file: SIGN_DATA,
    from: "  if (lines.some((line) => blankWindow(line, DENSITY_WINDOW))) return true;",
    to: "  /* MUT_SIGNDATA_NO_LINE_WINDOW */",
    marker: "MUT_SIGNDATA_NO_LINE_WINDOW",
  },
  {
    name: "signData no longer measures density across lines",
    file: SIGN_DATA,
    from: '  return blankWindow(lines.join(""), TEXT_DENSITY_WINDOW);',
    to: '  return false && blankWindow(lines.join(""), TEXT_DENSITY_WINDOW); /* MUT_SIGNDATA_NO_TEXT_WINDOW */',
    marker: "MUT_SIGNDATA_NO_TEXT_WINDOW",
  },
  {
    name: "signData counts the ideographic space as one column of blank",
    file: SIGN_DATA,
    from: '    out += WIDE_INKLESS.test(c) ? "  " : c;',
    to: '    out += WIDE_INKLESS.test(c) ? c : c; /* MUT_SIGNDATA_WIDE_BLANK_ONE */',
    marker: "MUT_SIGNDATA_WIDE_BLANK_ONE",
  },
  {
    name: "signData counts a wide inked character as one column",
    file: SIGN_DATA,
    from: "const columns = (c: string): number => (WIDE_INK.test(c) ? 2 : 1);",
    to: "const columns = (c: string): number => (WIDE_INK.test(c) ? 1 : 1); /* MUT_SIGNDATA_WIDE_INK_ONE */",
    marker: "MUT_SIGNDATA_WIDE_INK_ONE",
  },
  {
    name: "signData shows a long blank run in the middle of a line as text",
    file: SIGN_DATA,
    from: "  if (LONG_INKLESS_RUN.test(shape)) return null;",
    to: "  /* MUT_SIGNDATA_MID_RUN */",
    marker: "MUT_SIGNDATA_MID_RUN",
  },
  {
    name: "signData lets 17 blank characters in a row through",
    file: SIGN_DATA,
    from: "const LONG_INKLESS_RUN = new RegExp(String.raw`${INKLESS}{${MAX_EDGE_WHITESPACE + 1}}`, \"u\");",
    to: "const LONG_INKLESS_RUN = new RegExp(String.raw`${INKLESS}{${MAX_EDGE_WHITESPACE + 2}}`, \"u\") /* MUT_SIGNDATA_MID_RUN_BOUND */;",
    marker: "MUT_SIGNDATA_MID_RUN_BOUND",
  },
  {
    name: "signData shows stacked combining marks as text",
    file: SIGN_DATA,
    from: "  if (STACKED_MARKS.test(text)) return null;",
    to: "  /* MUT_SIGNDATA_STACKED_MARKS */",
    marker: "MUT_SIGNDATA_STACKED_MARKS",
  },
  {
    name: "signData lets four combining marks in a row through",
    file: SIGN_DATA,
    from: "const STACKED_MARKS = /\\p{M}{4}/u;",
    to: "const STACKED_MARKS = /\\p{M}{5}/u /* MUT_SIGNDATA_MARKS_BOUND */;",
    marker: "MUT_SIGNDATA_MARKS_BOUND",
  },
  {
    name: "signData shows a grapheme cluster of any length as text",
    file: SIGN_DATA,
    from: "    if ([...segment].length > MAX_CLUSTER_CODE_POINTS) return null;",
    to: "    if ([...segment].length > MAX_CLUSTER_CODE_POINTS) continue /* MUT_SIGNDATA_CLUSTER */;",
    marker: "MUT_SIGNDATA_CLUSTER",
  },
  {
    name: "signData lets a 17-code-point grapheme cluster through",
    file: SIGN_DATA,
    from: "const MAX_CLUSTER_CODE_POINTS = 16;",
    to: "const MAX_CLUSTER_CODE_POINTS = 17 /* MUT_SIGNDATA_CLUSTER_BOUND */;",
    marker: "MUT_SIGNDATA_CLUSTER_BOUND",
  },
  {
    name: "signData shows text unchecked when the engine has no Intl.Segmenter",
    file: SIGN_DATA,
    from: "  if (typeof Intl === \"undefined\" || typeof Intl.Segmenter !== \"function\") return null;",
    to: "  if (typeof Intl === \"undefined\" || typeof Intl.Segmenter !== \"function\") return text /* MUT_SIGNDATA_NO_SEGMENTER */;",
    marker: "MUT_SIGNDATA_NO_SEGMENTER",
  },
  {
    name: "signData screen calls every key the stake key",
    file: DATA_SIGN_VIEW,
    from: "        {plan.kind === \"stake\" ? t(\"cip30_sign_data_key_stake\") : t(\"cip30_sign_data_key_payment\")}",
    to: "        {/* MUT_DATASIGN_KIND */ t(\"cip30_sign_data_key_stake\")}",
    marker: "MUT_DATASIGN_KIND",
  },
  {
    name: "signData screen labels a hex-only message as a text message",
    file: DATA_SIGN_VIEW,
    from: "        <p className=\"approve-note\">{t(\"cip30_sign_data_message_hex\")}</p>",
    to: "        <p className=\"approve-note\">{t(\"cip30_sign_data_message\") /* MUT_DATASIGN_HEX_LABEL */}</p>",
    marker: "MUT_DATASIGN_HEX_LABEL",
  },
  {
    name: "signData screen prints a wrong line count",
    file: DATA_SIGN_VIEW,
    from: "        {t(\"cip30_sign_data_size\", { bytes: size.bytes, lines: size.lines })}",
    to: "        {t(\"cip30_sign_data_size\", { bytes: size.bytes, lines: 1 /* MUT_DATASIGN_SIZE */ })}",
    marker: "MUT_DATASIGN_SIZE",
  },
  {
    name: "signData screen puts the message text in the scrolling box",
    file: DATA_SIGN_VIEW,
    from: "          <pre className=\"mono approve-sign-data\" data-testid=\"sign-data-text\">",
    to: "          <pre className=\"mono approve-sign-data approve-sign-data-scroll /* MUT_DATASIGN_TEXT_CUT */\" data-testid=\"sign-data-text\">",
    marker: "MUT_DATASIGN_TEXT_CUT",
  },
  {
    name: "signData message text box is cut to a height again in popup.css",
    file: POPUP_CSS,
    from: ".approve-sign-data { white-space: pre-wrap; word-break: break-all; overflow-wrap: anywhere; margin: 0; }",
    to: ".approve-sign-data { white-space: pre-wrap; word-break: break-all; overflow-wrap: anywhere; margin: 0; max-height: 160px; overflow-y: auto; /* MUT_POPUP_SIGN_DATA_CUT */ }",
    marker: "MUT_POPUP_SIGN_DATA_CUT",
  },
  {
    name: "signData text box lets a no-break-space run push the letters out of the box again",
    file: POPUP_CSS,
    from: ".approve-sign-data { white-space: pre-wrap; word-break: break-all; overflow-wrap: anywhere; margin: 0; }",
    to: ".approve-sign-data { white-space: pre-wrap; word-break: break-all; margin: 0; /* MUT_POPUP_SIGN_DATA_NO_WRAP_ANYWHERE */ }",
    marker: "MUT_POPUP_SIGN_DATA_NO_WRAP_ANYWHERE",
  },
  {
    name: "collateral that can lose more than 5 ADA is described and signed",
    file: TX_SUMMARY,
    from: "  if (risk > COLLATERAL_CAP_LOVELACE) {",
    to: "  if (false /* MUT_TS_COLL_OVER_CAP */) {",
    marker: "MUT_TS_COLL_OVER_CAP",
  },
  {
    name: "collateral holding tokens the return does not give back is described and signed",
    file: TX_SUMMARY,
    from: "    if ((retAssets.get(unit) ?? BigInt(0)) < qty) {",
    to: "    if (false /* MUT_TS_COLL_TOKENS */) {",
    marker: "MUT_TS_COLL_TOKENS",
  },
  {
    name: "the signer refuses the collateral cap under a generic key, not the screen's",
    file: SIGN_FOREIGN,
    from: "throw new LocalSignError(e.key ?? \"sign_foreign_undescribable\", e.message);",
    to: "throw new LocalSignError(\"sign_foreign_undescribable\" /* MUT_SIGN_KEEP_KEY */, e.message);",
    marker: "MUT_SIGN_KEEP_KEY",
  },
  {
    name: "the signer adds the stake witness when the account key and the summary disagree",
    file: SIGN_FOREIGN,
    from: "      if (accountKey !== counted.has(stakeHash)) {",
    to: "      if (false /* MUT_SIGN_STAKE_MISMATCH */) {",
    marker: "MUT_SIGN_STAKE_MISMATCH",
  },
  {
    name: "summary does not count inputs that are not this wallet's",
    file: TX_SUMMARY,
    from: "  const foreignInputs = inputList.length - mineCount;",
    to: "  const foreignInputs = 0 * (inputList.length - mineCount); /* MUT_TS_FOREIGN_INPUTS */",
    marker: "MUT_TS_FOREIGN_INPUTS",
  },
  {
    name: "summary counts inputs that are not this wallet's only when a Plutus script visibly runs",
    file: TX_SUMMARY,
    from: "  const foreignInputs = inputList.length - mineCount;",
    to: "  const foreignInputs = (b.has(11) || b.has(13) || (decoded[1] instanceof Map && (decoded[1] as Map<unknown, unknown>).has(5))) ? inputList.length - mineCount : 0; /* MUT_TS_FOREIGN_PLUTUS_ONLY */",
    marker: "MUT_TS_FOREIGN_PLUTUS_ONLY",
  },
  {
    name: "screen: the foreign-inputs warning is never shown",
    file: TX_SUMMARY_VIEW,
    from: "      {summary.foreignInputs > 0 && (",
    to: "      {false /* MUT_VIEW_FOREIGN_INPUTS */ && (",
    marker: "MUT_VIEW_FOREIGN_INPUTS",
  },
  {
    name: "getCollateral() with no amount asks for exactly 5 ADA again",
    file: APPROVE,
    from: "        let target: bigint | undefined;\n",
    to: "        let target: bigint | undefined = COLLATERAL_CAP_LOVELACE; /* MUT_COLL_NOAMOUNT */\n",
    marker: "MUT_COLL_NOAMOUNT",
  },
  {
    name: "getCollateral() with no amount offers less than 1 ADA",
    file: UTXO_SELECT,
    from: "found.sum >= COLLATERAL_FLOOR_LOVELACE ?",
    to: "true /* MUT_COLL_FLOOR */ ?",
    marker: "MUT_COLL_FLOOR",
  },
  {
    name: "getCollateral() with no amount takes the smallest set, not the largest",
    file: UTXO_SELECT,
    from: "      if (sum < best.sum) return;",
    to: "      if (sum > best.sum) return; /* MUT_COLL_LARGEST */",
    marker: "MUT_COLL_LARGEST",
  },
  {
    name: "screen: a recipient's tokens are not printed on its line",
    file: TX_SUMMARY_VIEW,
    from: "the number is the decision. */}\n                <b>{formatAda(r.lovelace)} ADA</b>\n                {r.assets.map((a) => (",
    to: "the number is the decision. */}\n                <b>{formatAda(r.lovelace)} ADA</b>\n                {r.assets.filter(() => false /* MUT_VIEW_RECIPIENT_ASSETS */).map((a) => (",
    marker: "MUT_VIEW_RECIPIENT_ASSETS",
  },
  {
    name: "screen: a recipient's datum flag is not printed",
    file: TX_SUMMARY_VIEW,
    from: "{r.datum && <span className=\"approve-note\">{t(\"cip30_output_datum\")}</span>}",
    to: "{false /* MUT_VIEW_RECIPIENT_DATUM */ && <span className=\"approve-note\">{t(\"cip30_output_datum\")}</span>}",
    marker: "MUT_VIEW_RECIPIENT_DATUM",
  },
  // ── The grader of this file. Each rule in classifyRun deleted on its own:
  // a rule no test needs is a rule a refactor drops without a sound. The
  // runner has already imported the unmutated grader, so these runs are
  // graded by the real one. ──
  ...[
    ["a failed suite", '["Failed Suites \\\\d+", "Unhandled Errors?"]', '["MUT_CLASSIFY_SUITES", "Unhandled Errors?"]'],
    ["an unhandled error", '["Failed Suites \\\\d+", "Unhandled Errors?"]', '["Failed Suites \\\\d+", "MUT_CLASSIFY_UNHANDLED"]'],
    ["the header anchor of the section rule of", 'new RegExp("^[ \\\\t]*⎯+ (?:"', 'new RegExp("(?:" /* MUT_CLASSIFY_SECTION_ANYWHERE */'],
    ["a transform failure", "SECTION_HEADER.test(text) || TRANSFORM_FAILED.test(text)", "SECTION_HEADER.test(text) || /MUT_CLASSIFY_TRANSFORM/.test(text)"],
    ["the FAIL-header anchor of the transform rule of", 'const TRANSFORM_FAILED = new RegExp(AFTER_FAIL + "Error: Transform failed)", "m");', 'const TRANSFORM_FAILED = /Transform failed/; /* MUT_CLASSIFY_TRANSFORM_ANYWHERE */'],
    ["the FAIL-header anchor of", 'const AFTER_FAIL = "^[ \\\\t]*FAIL[ \\\\t][^\\\\n]*\\\\n[ \\\\t]*(?:";', 'const AFTER_FAIL = "^\\\\s*(?:" /* MUT_CLASSIFY_ANCHOR */;'],
    ["the type-checked switch of", "  if ((compiled ? COMPILER_MISSES : TYPO_CLASS).test(text)) return \"broken\";", "  if (TYPO_CLASS.test(text) /* MUT_CLASSIFY_IGNORE_COMPILED */) return \"broken\";"],
    ["`is not defined` after a type-check among", 'const COMPILER_MISSES = new RegExp(AFTER_FAIL + ["ReferenceError: .* is not defined", "SyntaxError: "]', 'const COMPILER_MISSES = new RegExp(AFTER_FAIL + ["MUT_CLASSIFY_COMPILED_REF", "SyntaxError: "]'],
    ["a SyntaxError among", '      "SyntaxError: ",', '      "MUT_CLASSIFY_SYNTAX",'],
    ["`is not a function` among", '      "TypeError: .* is not a function",', '      "MUT_CLASSIFY_NOT_FUNCTION",'],
    ["`before initialization` among", "      \"ReferenceError: Cannot access '.*' before initialization\",", '      "MUT_CLASSIFY_BEFORE_INIT",'],
    ["`is not a constructor` among", '      "TypeError: .* is not a constructor",', '      "MUT_CLASSIFY_NOT_CONSTRUCTOR",'],
    ["`is not iterable` among", '      "TypeError: .* is not iterable",', '      "MUT_CLASSIFY_NOT_ITERABLE",'],
  ].map(([what, from, to]) => ({
    name: `classify-run: ${what} the broken rules is no longer read`,
    file: CLASSIFY_RUN,
    from,
    to,
    marker: /MUT_CLASSIFY_[A-Z_]+/.exec(to)[0],
  })),
  // ── The withdraw door: since Conway the node refuses a reward withdrawal from
  // an account with no vote delegation, and a button that only appears with
  // rewards in hand left new users looking for a feature that seemed missing ──
  {
    name: "the withdraw button hides again while there is nothing to take",
    file: STAKING,
    from: '  return (\n    <div className="space-y-1">',
    to: '  if (!hasRewards) return null;\n  return (\n    <div className="space-y-1">',
  },
  {
    name: "the DRep rule is not read, so withdraw is offered to an account the node refuses",
    file: STAKING,
    from: "  const needsDRep = hasRewards && state.delegatedDRep === null;",
    to: "  const needsDRep = false;",
  },
  {
    name: "an indexer row without delegated_drep reads as 'no DRep'",
    file: STAKING_LIB,
    from: "  if (r.delegated_drep === undefined) {",
    to: "  if (false) {",
  },
  {
    name: "the one-step fix delegates to No Confidence instead of Abstain",
    file: STAKING,
    from: '        target: { kind: "abstain" },',
    to: '        target: { kind: "noConfidence" },',
  },
  {
    name: "after Abstain is sent, nobody re-reads the account and withdraw never opens",
    file: STAKING,
    from: "    if (!voteLookUp || !rewardAddressBech32) return;",
    to: "    if (true) return;",
  },
  {
    name: "the Abstain confirm signs while a submit is uncertain",
    file: STAKING,
    from: '    if (!abstainReview) return;\n    // A third way to sign on this screen, so it carries the same refusal.\n    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));',
    to: "    if (!abstainReview) return;",
  },
  {
    name: "the Abstain button ignores the uncertain-submit lock",
    file: STAKING,
    from: "          disabled={locked}\n          onClick={onAbstain}",
    to: "          disabled={false}\n          onClick={onAbstain}",
  },
  {
    name: "Delegate is pressable while the account is still loading (phantom 2 ADA registration)",
    file: STAKING,
    from: "disabled={busy || uncertainHash !== null || accountState === null}",
    to: "disabled={busy || uncertainHash !== null || loadError}",
  },
  {
    name: "the vote-delegation waiting line hides behind a failed account read",
    file: STAKING,
    from: '        {voteInFlight && voteWatch.kind === "pending" && (',
    to: '        {voteInFlight && voteWatch.kind === "pending" && !loadError && (',
  },
  {
    name: "a vote delegation never turns 'not seen' after ten minutes",
    file: FEEDBACK,
    from: '  if (age > DELEGATION_UNSEEN_MS) return { kind: "unseen" };\n',
    to: "",
  },
  {
    name: "the vote-delegation watch outlives the transaction's TTL by the pool margin",
    file: FEEDBACK,
    from: "export const VOTE_DELEGATION_WATCH_LIMIT_MS = VOTE_DELEGATION_TTL_SLOTS * 1000;",
    to: "export const VOTE_DELEGATION_WATCH_LIMIT_MS = DELEGATION_WATCH_LIMIT_MS;",
  },
  {
    name: "the Governance tab is not handed the shared in-flight vote delegation",
    file: TABS,
    from: "          {...moneyProps}\n          sentVoteDelegation={sentVoteDelegation}",
    to: "          {...moneyProps}\n          sentVoteDelegation={undefined}",
  },
  {
    name: "the Governance tab ignores the parent's record and keeps a flag of its own",
    file: GOV,
    from: "  const sentVote = sentVoteDelegation !== undefined ? sentVoteDelegation : ownSentVote;",
    to: "  const sentVote = ownSentVote;",
  },
  // ── Round eight: "landed" read from the transaction itself, and an account
  // read that does not outlive a network switch ──
  {
    name: "the sent vote-delegation transaction is never taken as found (X → X stays 'unseen')",
    file: FEEDBACK,
    from: "    .then((seen) => (alive && seen ? confirmOnChain(sent) : false))",
    to: "    .then((seen) => (alive && false ? confirmOnChain(sent) : false))",
  },
  {
    name: "a transaction the indexer does not have in a block reads as found",
    file: HISTORY,
    from: "  if (n === null) return false;",
    to: "  if (n === null) return true;",
  },
  {
    name: "the old network's account read survives a network switch (Delegate on the wrong chain)",
    file: STAKING,
    from: "      setAccountState(null);\n      setLoadError(false);",
    to: "      setLoadError(false);",
  },
  // ── Round nine (MUT56R3-*): a hash hit must be confirmed by the account
  // read, a late read must not cross a network switch, and the in-flight
  // record must come back after a lock ──
  {
    name: "MUT56R3-SEEN: a hash found in a block clears the record without the account re-read",
    file: FEEDBACK,
    from: "    .then((seen) => (alive && seen ? confirmOnChain(sent) : false))",
    to: "    .then((seen) => (alive && seen ? true /* MUT56R3-SEEN */ : false))",
  },
  {
    name: "MUT56R3-NET: the post-signature account read lands on the network it was not read on",
    file: STAKING,
    from: "      if (networkRef.current !== readOn) return; // switched while reading: not this screen's answer\n",
    to: "      /* MUT56R3-NET */\n",
  },
  {
    name: "MUT56R3-LOAD: the stored in-flight vote delegation is not loaded on mount",
    file: TABS,
    from: "  const [voteSlot, setVoteSlot] = useState<VoteSlot>(() =>\n    voteSlotFrom(readSentVote(store, network, accountKey, Date.now())),\n  );",
    to: "  const [voteSlot, setVoteSlot] = useState<VoteSlot>(() => ({ live: null, expired: null }) /* MUT56R3-LOAD */);",
  },
  // ── Round ten (MUT56R4-*): the account must show the TARGET sent; a read
  // without the DRep field is a failure; a hash in capitals is still the
  // same transaction; a reopened tab looks the hash up at once ──
  {
    name: "MUT56R4-TARGET: a found hash is confirmed by any vote delegation, not the one sent",
    file: FEEDBACK,
    from: "  if (sent.target !== undefined) return sameVoteTarget(onChain, sent.target);\n",
    to: "  if (sent.target !== undefined) return true; /* MUT56R4-TARGET */\n",
  },
  {
    name: "MUT56R4-ABSENT: a vote-delegation row without delegated_drep is padded to 'no DRep'",
    file: GOV_LIB,
    from:
      "  if (row.delegated_drep === undefined) {\n" +
      '    throw new Error("Indexer response has no delegated_drep field");\n' +
      "  }\n",
    to:
      "  if (row.delegated_drep === undefined) {\n" +
      '    return { found: true, status: row.status, delegatedDRep: null }; /* MUT56R4-ABSENT */\n' +
      "  }\n",
  },
  {
    name: "MUT56R4-CASE: the tx look-up compares the hash case-sensitively",
    file: HISTORY,
    from: "answered.toLowerCase() !== asked)",
    to: "answered !== txHash /* MUT56R4-CASE */)",
  },
  {
    name: "MUT56R4-FIRST: the Governance tab waits a full interval before its first hash look-up",
    file: GOV,
    from: "    // was closed is found as the tab opens.\n    lookUpNow();\n",
    to: "    // was closed is found as the tab opens.\n    /* MUT56R4-FIRST */\n",
  },
  // ── Issue #57 (MUT57-*): a reward withdrawal just sent is held, above the
  // tab switch, until the balance drops below it or its TTL has passed ──
  {
    name: "MUT57-HOLD: the withdraw door offers the button again while a sent withdrawal is held",
    file: STAKING,
    from: "  if (withdrawHeld) {\n",
    to: "  if (false /* MUT57-HOLD */) {\n",
  },
  {
    name: "MUT57-LIFT: the Staking tab is not handed the parent's withdrawal record",
    file: TABS,
    from: "          sentWithdrawal={sentWithdrawal}\n",
    to: "          sentWithdrawal={null /* MUT57-LIFT */}\n",
  },
  {
    name: "MUT57-DROP: a later read showing another balance than the amount withdrawn does not open the door",
    file: FEEDBACK,
    from:
      "  if (\n    readSeq !== null &&\n    readSeq > sent.readSeq &&\n    rewardsAvailable !== undefined &&\n" +
      '    rewardsAvailable !== sent.amount\n  )\n    return "open";\n',
    to: "  /* MUT57-DROP */\n",
  },
  {
    name: "MUT57-READAT: a read started before (or as) the withdrawal was sent releases the hold",
    file: FEEDBACK,
    from: "    readSeq > sent.readSeq &&\n",
    to: "    /* MUT57-READAT */\n",
  },
  {
    name: "MUT57-NEQ: only a LOWER balance releases the hold, so new rewards after it landed keep the door shut",
    file: FEEDBACK,
    from: "    rewardsAvailable !== sent.amount\n",
    to: "    rewardsAvailable < sent.amount /* MUT57-NEQ */\n",
  },
  {
    name: "MUT57-ACCOUNT: a withdrawal sent from another account is held on this one",
    file: FEEDBACK,
    from:
      '  if (sent === null || sent.account !== account || sent.network !== network) return "none";\n' +
      "  if (nowMono - sent.sentMono >= WITHDRAWAL_WATCH_LIMIT_MS)",
    to:
      '  if (sent === null /* MUT57-ACCOUNT */ || sent.network !== network) return "none";\n' +
      "  if (nowMono - sent.sentMono >= WITHDRAWAL_WATCH_LIMIT_MS)",
  },
  {
    name: "MUT57-NETWORK: a withdrawal sent on another network is held on this one",
    file: FEEDBACK,
    from:
      '  if (sent === null || sent.account !== account || sent.network !== network) return "none";\n' +
      "  if (nowMono - sent.sentMono >= WITHDRAWAL_WATCH_LIMIT_MS)",
    to:
      '  if (sent === null || sent.account !== account /* MUT57-NETWORK */) return "none";\n' +
      "  if (nowMono - sent.sentMono >= WITHDRAWAL_WATCH_LIMIT_MS)",
  },
  {
    name: "MUT57-READ-ORDER: an account read that answers late lays an older balance over a newer one",
    file: STAKING,
    from: "    if (read.seq < appliedReadSeqRef.current) return false;\n",
    to: "    if (false /* MUT57-READ-ORDER */) return false;\n",
    marker: "MUT57-READ-ORDER",
  },
  {
    name: "MUT57-REREAD-FAILED: a failed re-read while a withdrawal is held is not said",
    file: STAKING,
    from: '        {rereadFailed && (waiting || withdrawal === "held" || voteInFlight || staleReadShowsVote) && (\n',
    to: "        {rereadFailed && (waiting || voteInFlight || staleReadShowsVote) /* MUT57-REREAD-FAILED */ && (\n",
  },
  {
    name: "MUT57-TTL: a held withdrawal outlives the transaction's validity window",
    file: FEEDBACK,
    from: '  if (nowMono - sent.sentMono >= WITHDRAWAL_WATCH_LIMIT_MS) return "released";\n',
    to: "  /* MUT57-TTL */\n",
  },
  {
    name: "MUT57-REREAD: nobody re-reads the account while a withdrawal is held",
    file: STAKING,
    from: "  const rereading = waiting || withdrawalWatched;\n",
    to: "  const rereading = waiting; /* MUT57-REREAD */\n",
  },
  {
    name: "MUT57-SETTLE: a released withdrawal record is never handed back to the parent",
    file: STAKING,
    from: '    if (withdrawal === "released" && sentWithdrawal !== null) onWithdrawalSettled(sentWithdrawal.txHash);\n',
    to: "    /* MUT57-SETTLE */\n",
  },
  // ── Review of #57 (MUT57-*): the record outlives a read showing the balance
  // gone, the transaction is looked up by hash, reads are ordered by count ──
  {
    name: "MUT57-KEEP: a read showing the balance gone drops the record, so a lagging read of the old amount lights the door again",
    file: STAKING,
    from: '    if (withdrawal === "released" && sentWithdrawal !== null) onWithdrawalSettled(sentWithdrawal.txHash);\n',
    to:
      '    if ((withdrawal === "released" || withdrawal === "open") /* MUT57-KEEP */ && sentWithdrawal !== null)\n' +
      "      onWithdrawalSettled(sentWithdrawal.txHash);\n",
  },
  {
    name: "MUT57-UNSEEN: a withdrawal not in a block long past the threshold holds the door for the whole validity window",
    file: FEEDBACK,
    from: '  if (answer !== null && !answer.seen && answer.askedAt - sent.sentMono > DELEGATION_UNSEEN_MS) return "unseen";\n',
    to: "  /* MUT57-UNSEEN */\n",
  },
  {
    name: "MUT57-UNSEEN-LINE: the door is offered again without saying the withdrawal was not seen",
    file: STAKING,
    from: '        {withdrawal === "unseen" && (\n',
    to: "        {false /* MUT57-UNSEEN-LINE */ && (\n",
  },
  {
    name: "MUT57-UNSEEN-FAILED: a failed look-up by hash counts as 'not in a block'",
    file: STAKING,
    from: "        () => {},\n      );\n    };\n    lookUp();\n",
    to:
      "        () => {\n" +
      "          if (!cancelled) setWithdrawalTx((cur) => withdrawalTxAnswered(cur, sent.txHash, false, askedAt)); /* MUT57-UNSEEN-FAILED */\n" +
      "        },\n      );\n    };\n    lookUp();\n",
  },
  {
    name: "MUT57-UNSEEN-ASKED: a 'not in a block' asked before the threshold still says 'not seen' after it",
    file: FEEDBACK,
    from: "answer.askedAt - sent.sentMono > DELEGATION_UNSEEN_MS",
    to: "nowMono - sent.sentMono > DELEGATION_UNSEEN_MS /* MUT57-UNSEEN-ASKED */",
  },
  {
    name: "MUT57-SEEN: a transaction found in a block can still be called 'not seen'",
    file: FEEDBACK,
    from: "  if (answer !== null && !answer.seen && ",
    to: "  if (answer !== null && /* MUT57-SEEN */ ",
  },
  {
    name: "MUT57-SEEN-LATCH: a later 'not in a block' from a lagging instance undoes 'found in a block'",
    file: FEEDBACK,
    from: "  if (cur !== null && cur.txHash === txHash && cur.seen) return cur;\n",
    to: "  /* MUT57-SEEN-LATCH */\n",
  },
  {
    name: "MUT57-SEQ: account reads are ordered by the wall clock, so a clock stepped back drops every later read",
    file: STAKING,
    from: "  const startRead = (): AccountRead => ({ seq: ++accountReadSeqCounter, at: Date.now() });\n",
    to: "  const startRead = (): AccountRead => ({ seq: Date.now() /* MUT57-SEQ */, at: Date.now() });\n",
  },
  // ── Issue #72 (MUT72-*): the held-withdrawal door waits on the wall clock
  // no longer — "a read after the send" is counted, the window is counted on
  // the monotonic clock, Confirm re-checks `held`, and `open` ticks its own
  // clock so the record can reach `released` on an open panel ──
  {
    name: "MUT72-SEQ: a read counted before (or as) the withdrawal was sent releases the hold",
    file: FEEDBACK,
    from: "    readSeq > sent.readSeq &&\n",
    to: "    readSeq >= 0 /* MUT72-SEQ */ &&\n",
  },
  {
    name: "MUT72-MONO: the validity window is counted on the wall clock, so a step back after the send holds the door for the length of the step",
    file: FEEDBACK,
    from: '  if (nowMono - sent.sentMono >= WITHDRAWAL_WATCH_LIMIT_MS) return "released";\n',
    to: '  if (nowMono - sent.sentAt >= WITHDRAWAL_WATCH_LIMIT_MS) return "released"; /* MUT72-MONO */\n',
  },
  {
    name: "MUT72-CONFIRM: Confirm on the review screen sends a second withdrawal behind a door that went back to held",
    file: STAKING,
    from:
      '    if (withdrawal === "held") {\n' +
      "      setWithdrawReview(null);\n" +
      "      setChecked(false);\n" +
      '      return toastError(t("withdraw_sent_waiting"));\n' +
      "    }\n",
    to: "    /* MUT72-CONFIRM */\n",
  },
  {
    name: "MUT72-OPEN-TICK: nothing ticks the clock in `open`, so the record never reaches `released` on an open panel",
    file: STAKING,
    from: '    if (withdrawal !== "open") return;\n',
    to: "    if (true /* MUT72-OPEN-TICK */) return;\n",
  },
  // ── The confirm gate re-arms inside the commit, so a tick right after a review
  // appears is not undone, and still re-arms when the destination changes ──
  {
    name: "MUT-GATE-PASSIVE: the gate re-arms after paint and undoes a tick made right after the review appeared",
    edits: [
      {
        file: CONFIRM_GATE,
        from: 'import { useLayoutEffect, useState } from "react";',
        to: 'import { useEffect, useState } from "react"; /* MUT-GATE-PASSIVE */',
      },
      { file: CONFIRM_GATE, from: "  useLayoutEffect(() => {\n", to: "  useEffect(() => {\n" },
    ],
  },
  {
    name: "MUT-GATE-NOREARM: a tick given for one destination carries over to another",
    file: CONFIRM_GATE,
    from: "    onChange(false);\n    // onChange is a stable",
    to: "    /* MUT-GATE-NOREARM */\n    // onChange is a stable",
  },
  // ── Issue #58 (MUT58-*): a read showing the sent choice ends the record; an
  // open Abstain review refuses once another choice is in flight; a failed
  // re-read is said; an expiry on another day carries its date ──
  {
    name: "MUT58-LANDEDSTAKING: the Staking tab's read showing the sent choice leaves the record in place",
    file: STAKING,
    from: "    if (voteLandedByRead && sentVoteDelegation !== null) onVoteDelegationLanded(sentVoteDelegation.txHash);\n",
    to: "    /* MUT58-LANDEDSTAKING */\n",
  },
  {
    name: "MUT58-LANDEDGOV: the Governance tab's read showing the sent choice leaves the record in place",
    file: GOV,
    from: "    if (voteLandedByRead && sentVoteDelegation !== null) onVoteDelegationLanded(sentVoteDelegation.txHash);\n",
    to: "    /* MUT58-LANDEDGOV */\n",
  },
  {
    name: "MUT58-ANYDREP: the Staking tab ends the record on any DRep read, not the one sent",
    file: STAKING,
    from: "    accountReadAt > sentVoteDelegation.sentAt &&\n    voteDelegationLanded(sentVoteDelegation, accountState.delegatedDRep, accountReadAt);\n",
    to: "    accountReadAt > sentVoteDelegation.sentAt &&\n    accountState.delegatedDRep !== null; /* MUT58-ANYDREP */\n",
  },
  {
    name: "MUT58-ABSTAINPENDING: an open Abstain review signs over a choice already in flight",
    file: STAKING,
    from: "    if (voteDelegationPending(sentVoteDelegation, rewardAddressBech32, network, Date.now())) {\n",
    to: "    if (false /* MUT58-ABSTAINPENDING */) {\n",
  },
  {
    name: "MUT58-REREADPOOL: a failed pool-delegation re-read is swallowed",
    file: STAKING,
    from: "        .catch(() => {\n          if (!cancelled) setRereadFailed(true);\n        });\n    }, PENDING_POLL_MS);",
    to: "        .catch(() => {} /* MUT58-REREADPOOL */);\n    }, PENDING_POLL_MS);",
  },
  {
    name: "MUT58-REREADVOTE: a failed vote-delegation re-read is swallowed",
    file: STAKING,
    from: "        .catch(() => {\n          if (!cancelled) setRereadFailed(true);\n        });\n      lookUpNow();",
    to: "        .catch(() => {} /* MUT58-REREADVOTE */);\n      lookUpNow();",
  },
  {
    name: "MUT58-DATE: a time on another day is printed without its date",
    file: FEEDBACK,
    from: "  if (sameDay) return time;\n",
    to: "  if (sameDay || true /* MUT58-DATE */) return time;\n",
  },
  {
    name: "MUT58-GOVINFLIGHT: a Governance delegation review signs over a choice that arrived after it opened",
    file: GOV,
    from: "      pending.voteInFlightAtReview !== undefined &&\n",
    to: "      false /* MUT58-GOVINFLIGHT */ &&\n",
  },
  {
    name: "MUT58-GOVPENDING: a choice that arrived during a Governance review blocks signing after its window has closed",
    file: GOV,
    from: "      voteDelegationPending(sentVote, rewardBech32 || null, network, Date.now())\n",
    to: "      true /* MUT58-GOVPENDING */\n",
    marker: "MUT58-GOVPENDING",
  },
  // Since #74 the flag itself is cleared when the last watched record goes
  // (MUT74-REREAD-CLEAR), so this gate is the only thing hiding the line while
  // a record is still watched but nothing waiting is on screen (a send-back
  // looked up with a DRep on the account) — the case its test now builds.
  {
    name: "MUT58-REREADGATE: the 're-read failed' line outlives the waiting it was about",
    file: STAKING,
    from: '        {rereadFailed && (waiting || withdrawal === "held" || voteInFlight || staleReadShowsVote) && (\n',
    to: "        {rereadFailed && true /* MUT58-REREADGATE */ && (\n",
    marker: "MUT58-REREADGATE",
  },
  // PR #62 review: a read only speaks for a record sent before it started; a
  // record newer than the held read gets one fresh read.
  {
    name: "MUT58-STALESTAKING: the Staking tab ends a record on a read started before it was sent",
    file: STAKING,
    from: "    accountReadAt > sentVoteDelegation.sentAt &&\n",
    to: "    /* MUT58-STALESTAKING */\n",
    marker: "MUT58-STALESTAKING",
  },
  {
    name: "MUT58-STALEGOV: the Governance tab ends a record on a DRep read started before it was sent",
    file: GOV,
    from: "    currentReadAt > sentVoteDelegation.sentAt &&\n",
    to: "    /* MUT58-STALEGOV */\n",
    marker: "MUT58-STALEGOV",
  },
  {
    name: "MUT58-FRESHSTAKING: the Staking tab does not re-read when a record newer than its read arrives",
    file: STAKING,
    from: "    if (!staleReadShowsVote || !rewardAddressBech32) return;\n",
    to: "    if (true /* MUT58-FRESHSTAKING */) return;\n",
    marker: "MUT58-FRESHSTAKING",
  },
  {
    name: "MUT58-FRESHGOV: the Governance tab does not re-read when a record newer than its read arrives",
    file: GOV,
    from: "    if (staleReadShowsVote) return reloadCurrent();\n",
    to: "    if (false /* MUT58-FRESHGOV */) return reloadCurrent();\n",
    marker: "MUT58-FRESHGOV",
  },
  // Clear signing: every action a website adds that is not this wallet's is
  // named, and a foreign withdrawal blocks signing until confirmed by entry.
  {
    name: "MUTCS-WD-LIST: a foreign withdrawal is counted but not listed",
    file: TX_SUMMARY,
    from: "        foreignWithdrawalList.push({",
    to: "        if (false /* MUTCS-WD-LIST */) foreignWithdrawalList.push({",
    marker: "MUTCS-WD-LIST",
  },
  {
    name: "MUTCS-INPUT-LIST: a foreign input is counted but not named",
    file: TX_SUMMARY,
    from: "      foreignInputList.push({ txId: txIdHex, index: ix, redeemer: false });",
    to: "      /* MUTCS-INPUT-LIST */",
    marker: "MUTCS-INPUT-LIST",
  },
  {
    name: "MUTCS-ORDER: a reward redeemer is placed by raw byte order, not ledger order",
    file: TX_SUMMARY,
    from: "[...rewardAccountsHex].sort(compareRewardAccounts)",
    to: "[...rewardAccountsHex].sort() /* MUTCS-ORDER */",
    marker: "MUTCS-ORDER",
  },
  {
    name: "MUTCS-WD-REDEEMER: a reward redeemer does not mark its withdrawal",
    file: TX_SUMMARY,
    from: "const hit = foreignWithdrawalList.find((f) => f.rewardAccountHex === acct);\n      if (hit) hit.redeemer = true;",
    to: "const hit = foreignWithdrawalList.find((f) => f.rewardAccountHex === acct);\n      void hit; /* MUTCS-WD-REDEEMER */",
    marker: "MUTCS-WD-REDEEMER",
  },
  {
    name: "MUTCS-PTR-NONE: a cert/vote/propose redeemer pointing at nothing is accepted",
    file: TX_SUMMARY,
    from: "bad(`a script in this transaction runs for a ${r.purpose} this transaction does not have`);",
    to: "void 0; /* MUTCS-PTR-NONE */",
    marker: "MUTCS-PTR-NONE",
  },
  {
    name: "MUTCS-HEADER: a reward account with an unknown header is read as foreign instead of refused",
    file: TX_SUMMARY,
    from: "if (raw.length !== 29 || (raw[0] >> 4 !== 0xe && raw[0] >> 4 !== 0xf)) {",
    to: "if (raw.length !== 29 /* MUTCS-HEADER */) {",
    marker: "MUTCS-HEADER",
  },
  {
    name: "MUTCS-VOTE: a governance vote is refused without its own reason",
    file: TX_SUMMARY,
    from: "    if (key === 19) {",
    to: "    if (false /* MUTCS-VOTE */) {",
    marker: "MUTCS-VOTE",
  },
  {
    name: "MUTCS-PROPOSAL: a governance proposal is refused without its own reason",
    file: TX_SUMMARY,
    from: "    if (key === 20) {",
    to: "    if (false /* MUTCS-PROPOSAL */) {",
    marker: "MUTCS-PROPOSAL",
  },
  {
    name: "MUTCS-HELPER: the confirmation check calls every foreign withdrawal confirmed",
    file: TX_SUMMARY,
    from: ".filter((k) => !confirmed.has(k));",
    to: ".filter((k) => !confirmed.has(k) && false /* MUTCS-HELPER */);",
    marker: "MUTCS-HELPER",
  },
  {
    name: "MUTCS-SIGN-GATE: the signer signs a foreign withdrawal nobody confirmed",
    file: SIGN_FOREIGN,
    from: "if (unconfirmed.length > 0) throw new LocalSignError(",
    to: "if (false /* MUTCS-SIGN-GATE */) throw new LocalSignError(",
    marker: "MUTCS-SIGN-GATE",
  },
  {
    name: "MUTCS-UI-LOCK: the Sign button ignores unconfirmed foreign withdrawals",
    file: APPROVE,
    from: "disabled={busy || signLocked ||",
    to: "disabled={busy || false /* MUTCS-UI-LOCK */ ||",
    marker: "MUTCS-UI-LOCK",
  },
  {
    name: "MUTCS-UI-PASS: the window does not hand the ticked confirmations to the signer",
    file: APPROVE,
    from: "signForeignTx(cbor, account, phase.view, partial, phase.confirmed ?? new Set())",
    to: "signForeignTx(cbor, account, phase.view, partial /* MUTCS-UI-PASS */)",
    marker: "MUTCS-UI-PASS",
  },
  {
    name: "MUTCS-VIEW-LIST: the screen does not list foreign withdrawals",
    file: TX_SUMMARY_VIEW,
    from: "{summary.foreignWithdrawalList.length > 0 && (",
    to: "{false /* MUTCS-VIEW-LIST */ && (",
    marker: "MUTCS-VIEW-LIST",
  },
  {
    name: "MUTCS-VIEW-LOCK: the screen drops the 'signing is locked' note",
    file: TX_SUMMARY_VIEW,
    from: "{locks && awaiting.length > 0 && (",
    to: "{false /* MUTCS-VIEW-LOCK */ && (",
    marker: "MUTCS-VIEW-LOCK",
  },
  {
    name: "MUTCS-VIEW-SUBMIT: a screen that signs nothing still says signing is locked",
    file: TX_SUMMARY_VIEW,
    from: "{locks && awaiting.length > 0 && (",
    to: "{/* MUTCS-VIEW-SUBMIT */ awaiting.length > 0 && (",
    marker: "MUTCS-VIEW-SUBMIT",
  },
  {
    name: "MUTCS-VIEW-UNKNOWN: an input with no redeemer is called key-locked though the body commits to script data",
    file: TX_SUMMARY_VIEW,
    from: "                    : summary.scriptDataCommitted\n",
    to: "                    : false /* MUTCS-VIEW-UNKNOWN */\n",
    marker: "MUTCS-VIEW-UNKNOWN",
  },
  {
    name: "MUTCS-APPROVE-LOCKS: the approval window tells the summary it signs, for submitTx too",
    file: APPROVE,
    from: "            locks={req.method === \"signTx\"}\n",
    to: "            locks={true /* MUTCS-APPROVE-LOCKS */}\n",
    marker: "MUTCS-APPROVE-LOCKS",
  },
  {
    name: "MUTCS-APPROVE-UNTICK: unticking a foreign withdrawal leaves it confirmed",
    file: APPROVE,
    from: "        else next.delete(key);\n",
    to: "        else void 0 /* MUTCS-APPROVE-UNTICK */;\n",
    marker: "MUTCS-APPROVE-UNTICK",
  },
  {
    name: "MUTCS-SDH: the summary never reports a script_data_hash in the body",
    file: TX_SUMMARY,
    from: "    scriptDataCommitted: b.has(11),\n",
    to: "    scriptDataCommitted: false /* MUTCS-SDH */,\n",
    marker: "MUTCS-SDH",
  },
  {
    name: "MUTCS-INPUT-ORDER: inputs sorted by output index as text, so #10 comes before #2",
    file: TX_SUMMARY,
    from: "  return Number(ia) - Number(ib);\n",
    to: "  return ia < ib ? -1 : ia > ib ? 1 : 0; /* MUTCS-INPUT-ORDER */\n",
    marker: "MUTCS-INPUT-ORDER",
  },
  {
    name: "MUTCS-HASH-ORDER: reward accounts of the same kind sorted by hash in reverse",
    file: TX_SUMMARY,
    from: "  return ra < rb ? -1 : ra > rb ? 1 : 0;\n",
    to: "  return ra > rb ? -1 : ra < rb ? 1 : 0; /* MUTCS-HASH-ORDER */\n",
    marker: "MUTCS-HASH-ORDER",
  },
  {
    name: "MUTCS-MINT-BOUND: a mint redeemer pointing past the last policy is accepted",
    file: TX_SUMMARY,
    from: 'if (policyId === undefined) bad("a script in this transaction points at a mint',
    to: 'if (false /* MUTCS-MINT-BOUND */) bad("a script in this transaction points at a mint',
    marker: "MUTCS-MINT-BOUND",
  },
  {
    name: "MUTCS-TXID-LEN: an input with a transaction id of any length is read",
    file: TX_SUMMARY,
    from: "if (!/^[0-9a-f]{64}$/.test(txIdHex) ||",
    to: "if (!/^[0-9a-f]+$/.test(txIdHex) /* MUTCS-TXID-LEN */ ||",
    marker: "MUTCS-TXID-LEN",
  },
  {
    name: "MUTCS-NETWORK: a reward account on an unknown network is named under a guessed prefix",
    file: TX_SUMMARY,
    from: "      if ((raw[0] & 0x0f) > 1) {\n",
    to: "      if (false /* MUTCS-NETWORK */) {\n",
    marker: "MUTCS-NETWORK",
  },
  // Issue #60: Conway set encodings. Each one puts back a way the readers
  // treated tag 258 before the fix, or opens the helper's refusal.
  {
    name: "MUT60-SCREEN-INPUTS: the screen reads inputs only as a plain array, refusing tag 258",
    file: TX_SUMMARY,
    from: '  const inputList = setOr(b.get(0), "this transaction has no inputs this wallet can read");\n',
    to: '  const inputList = (Array.isArray(b.get(0)) ? b.get(0) : bad("this transaction has no inputs this wallet can read")) as unknown[]; /* MUT60-SCREEN-INPUTS */\n',
    marker: "MUT60-SCREEN-INPUTS",
  },
  {
    name: "MUT60-SIGNER-INPUTS: the signer reads inputs only as a plain array, refusing tag 258",
    file: SIGN_FOREIGN,
    from: "  for (const i of setOf(b.get(0))) {\n",
    to: "  for (const i of (Array.isArray(b.get(0)) ? b.get(0) : setOf(new Map())) as unknown[] /* MUT60-SIGNER-INPUTS */) {\n",
    marker: "MUT60-SIGNER-INPUTS",
  },
  {
    name: "MUT60-SIGNERS: the signer skips a required_signers field that is not a plain array",
    file: SIGN_FOREIGN,
    from: "    for (const s of setOf(signers)) {\n",
    to: "    for (const s of (Array.isArray(signers) ? signers : []) as unknown[] /* MUT60-SIGNERS */) {\n",
    marker: "MUT60-SIGNERS",
  },
  {
    name: "MUT60-SIGNER-LEN: a required signer of any length is accepted",
    file: TX_SUMMARY,
    from: "      if (!(k instanceof Uint8Array) || k.length !== 28) {\n",
    to: "      if (!(k instanceof Uint8Array) /* MUT60-SIGNER-LEN */) {\n",
    marker: "MUT60-SIGNER-LEN",
  },
  {
    name: "MUT60-HELPER-UNWRAP: the helper no longer unwraps tag 258",
    file: CBOR_SET,
    from: "v instanceof CborTag && v.tag === CBOR_SET_TAG && Array.isArray(v.value)",
    to: "v instanceof CborTag && v.tag === -1 /* MUT60-HELPER-UNWRAP */ && Array.isArray(v.value)",
    marker: "MUT60-HELPER-UNWRAP",
  },
  {
    name: "MUT60-UNKNOWN-TAG: a tag other than 258 around an array is read as a set",
    file: CBOR_SET,
    from: "v instanceof CborTag && v.tag === CBOR_SET_TAG && Array.isArray(v.value)",
    to: "v instanceof CborTag && true /* MUT60-UNKNOWN-TAG */ && Array.isArray(v.value)",
    marker: "MUT60-UNKNOWN-TAG",
  },
  {
    name: "MUT60-TAG-NONARRAY: tag 258 around anything is spread as a set",
    file: CBOR_SET,
    from: "v instanceof CborTag && v.tag === CBOR_SET_TAG && Array.isArray(v.value)) list = v.value;",
    to: "v instanceof CborTag && v.tag === CBOR_SET_TAG /* MUT60-TAG-NONARRAY */) list = [...(v.value as Iterable<unknown>)];",
    marker: "MUT60-TAG-NONARRAY",
  },
  {
    name: "MUT60-UNIQUE: the same element twice in a set is accepted",
    file: CBOR_SET,
    from: "      if (seen.has(key)) throw",
    to: "      if (false /* MUT60-UNIQUE */) throw",
    marker: "MUT60-UNIQUE",
  },
  // Issue #59, points 10 and 11: what a site is told about a rejection, and
  // the keys at the idle deadline while a send is out.
  {
    name: "MUT59-SITE-STATUS: every 4xx forwards the provider's reply body to the site",
    file: SUBMIT_ERROR,
    from: "  if (err.status !== 400) return PROVIDER_REFUSED_REASON;\n",
    to: "  if (false /* MUT59-SITE-STATUS */) return PROVIDER_REFUSED_REASON;\n",
    marker: "MUT59-SITE-STATUS",
  },
  {
    name: "MUT59-SITE-LABEL: a 400 reaches the site with the endpoint label that names the provider",
    file: SUBMIT_ERROR,
    from: "  return `HTTP 400: ${names.join(\" \")}`;\n",
    to: "  return err.message; /* MUT59-SITE-LABEL */\n",
    marker: "MUT59-SITE-LABEL",
  },
  {
    name: "MUT-SUBMIT-LEDGER: any 400 body reaches the site, the provider's socket error included",
    file: SUBMIT_ERROR,
    from: "  if (names.length === 0) return PROVIDER_REFUSED_REASON;\n",
    to: "  if (false /* MUT-SUBMIT-LEDGER */) return PROVIDER_REFUSED_REASON;\n",
    marker: "MUT-SUBMIT-LEDGER",
  },
  {
    name: "MUT-SUBMIT-NAMES: a 400 naming a ledger rule reaches the site whole, provider addresses and paths included",
    file: SUBMIT_ERROR,
    from: "  return `HTTP 400: ${names.join(\" \")}`;\n",
    to: "  return `HTTP 400: ${err.detail}`; /* MUT-SUBMIT-NAMES */\n",
    marker: "MUT-SUBMIT-NAMES",
  },
  {
    name: "MUT-SUBMIT-ERA: the era name alone counts as a ledger reason",
    file: SUBMIT_ERROR,
    from: "(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway)(?!(?:Spending|Minting|Certifying|Rewarding|Voting|Proposing)\\b)(?![A-Za-z]*Era|[A-Za-z]*Value\\b)[A-Z][A-Za-z]+|",
    to: "(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway)(?!MUTSUBMITERA)[A-Za-z]*|",
    marker: "MUTSUBMITERA",
  },
  {
    name: "MUT-SUBMIT-ERATAG: an era type tag (ConwayEra, ShelleyBasedEra…) counts as a ledger reason",
    file: SUBMIT_ERROR,
    from: "(?![A-Za-z]*Era|[A-Za-z]*Value\\b)[A-Z][A-Za-z]+|",
    to: "(?![A-Za-z]*Value\\b|MUTSUBMITERATAG)[A-Z][A-Za-z]+|",
    marker: "MUTSUBMITERATAG",
  },
  {
    name: "MUT-SUBMIT-ERAWORD: an era tag inside the word (ShelleyToBabbageEraBabbage) counts as a ledger reason",
    file: SUBMIT_ERROR,
    from: "(?![A-Za-z]*Era|[A-Za-z]*Value\\b)[A-Z][A-Za-z]+|",
    to: "(?!Era|BasedEra|MUTSUBMITERAWORD)(?![A-Za-z]*Value\\b)[A-Z][A-Za-z]+|",
    marker: "MUTSUBMITERAWORD",
  },
  {
    name: "MUT-SUBMIT-VALUE: an era's value type (MaryValue) counts as a ledger reason",
    file: SUBMIT_ERROR,
    from: "(?![A-Za-z]*Era|[A-Za-z]*Value\\b)[A-Z][A-Za-z]+|",
    to: "(?![A-Za-z]*Era|MUTSUBMITVALUE)[A-Z][A-Za-z]+|",
    marker: "MUTSUBMITVALUE",
  },
  {
    name: "MUT-SUBMIT-RULESUFFIX: names carrying the ledger rule in capitals (…UTXOW, …DELEG) are dropped",
    file: SUBMIT_ERROR,
    from: "|[A-Z][A-Za-z]*[a-z](?:UTXOW|",
    to: "|MUTSUBMITRULESUFFIX[a-z](?:UTXOW|",
    marker: "MUTSUBMITRULESUFFIX",
  },
  {
    name: "MUT-SUBMIT-SCRIPT: a failing script's names (ValidationTagMismatch, PlutusFailure) are dropped",
    file: SUBMIT_ERROR,
    from: "TxValidationError|ValidationTagMismatch|PlutusFailure)",
    to: "TxValidationError|MUTSUBMITSCRIPT)",
    marker: "MUTSUBMITSCRIPT",
  },
  {
    name: "MUT-SUBMIT-HOST: a name glued to the rest of a host name or a word (ConwayRelay01_internal, TxValidationErrorInCardanoMode) still counts",
    file: SUBMIT_ERROR,
    from: "|PlutusFailure)(?![\\w./@=-]|:\\w)/g;\n",
    to: "|PlutusFailure)/g; // MUT-SUBMIT-HOST\n",
    marker: "MUT-SUBMIT-HOST",
  },
  {
    name: "MUT-SUBMIT-PORT: a host followed by `:port`, `@` or `=` still counts",
    file: SUBMIT_ERROR,
    from: "|PlutusFailure)(?![\\w./@=-]|:\\w)/g;\n",
    to: "|PlutusFailure)(?![\\w./-]|MUTSUBMITPORT)/g;\n",
    marker: "MUTSUBMITPORT",
  },
  {
    name: "MUT-SUBMIT-COLONWORD: a host followed by `:` and a word (ConwayRelayHost:cexplorer) still counts",
    file: SUBMIT_ERROR,
    from: "|PlutusFailure)(?![\\w./@=-]|:\\w)/g;\n",
    to: "|PlutusFailure)(?![\\w./@=-]|:\\d|MUTSUBMITCOLONWORD)/g;\n",
    marker: "MUTSUBMITCOLONWORD",
  },
  {
    name: "MUT-SUBMIT-PATH: a name at the end of a path (/var/run/ShelleyHostSecret) still counts",
    file: SUBMIT_ERROR,
    from: "/(?<![\\w./@:=\\\\&?-])(?:(?:Shelley",
    to: "/(?!MUTSUBMITPATH)(?:(?:Shelley",
    marker: "MUTSUBMITPATH",
  },
  {
    name: "MUT-SUBMIT-LEAD: a host after `:`, `@` or `=` (host:ConwayRelay, user@ConwayHost) still counts",
    file: SUBMIT_ERROR,
    from: "/(?<![\\w./@:=\\\\&?-])(?:(?:Shelley",
    to: "/(?<![\\w./\\\\&?-])(?!MUTSUBMITLEAD)(?:(?:Shelley",
    marker: "MUTSUBMITLEAD",
  },
  {
    name: "MUT-SUBMIT-ESCAPE: a host after `\\`, `&` or `?` (C:\\relays\\ConwayRelay, ?a=1&ConwayRelayHost) still counts",
    file: SUBMIT_ERROR,
    from: "/(?<![\\w./@:=\\\\&?-])(?:(?:Shelley",
    to: "/(?<![\\w./@:=-])(?!MUTSUBMITESCAPE)(?:(?:Shelley",
    marker: "MUTSUBMITESCAPE",
  },
  // No MUT-SUBMIT-INNERDIGIT: letting digits into the inner capture only
  // makes the captured word longer, and no longer word is a NESTING_WRAPPER,
  // an UNPREFIXED_RULE or a name LEDGER_REASON accepts on its own, so no input
  // can tell that mutant apart. `ConwayUtxowFailure (ConwayRelay01)` stays
  // home through the closed sets; its case is kept.
  {
    name: "MUT-SUBMIT-INNERCOLON: a `host:database` pair inside an earned ConwayUtxowFailure wrapper (ConwayUtxowFailure (PgPrimary:cexplorer)) reaches the site",
    file: SUBMIT_ERROR,
    from: " \\((?=([A-Z][A-Za-z]*)(?![\\w./@=-]|:\\w))/g;\n",
    to: " \\((?=([A-Z][A-Za-z]*)(?![\\w./@=-]|:\\d|MUTSUBMITINNERCOLON))/g;\n",
    marker: "MUTSUBMITINNERCOLON",
  },
  // Issue #75, point 2: the letters-only counterpart of the two guards above.
  // A provider word inside a lone `ApplyTxError (` wrapper, and the wrapper a
  // body earned that must still open.
  {
    name: "MUT75-APPLYTX-GATE: a lone ApplyTxError opens its wrapper, so ApplyTxError (UtxoFailure (NoCollateralInputs)) reaches the site with its inner names",
    file: SUBMIT_ERROR,
    from: "      if (m[1] === \"ApplyTxError\" && !APPLY_TX_ERROR_AHEAD.test(detail.slice(0, m.index))) continue;\n",
    to: "      if (false /* MUT75APPLYTXGATE */ && !APPLY_TX_ERROR_AHEAD.test(detail.slice(0, m.index))) continue;\n",
    marker: "MUT75APPLYTXGATE",
  },
  {
    name: "MUT75-APPLYTX-EARNED: an ApplyTxError that follows ShelleyTxValidationError does not open its wrapper either",
    file: SUBMIT_ERROR,
    from: "      if (m[1] === \"ApplyTxError\" && !APPLY_TX_ERROR_AHEAD.test(detail.slice(0, m.index))) continue;\n",
    to: "      if (m[1] === \"ApplyTxError\") continue; /* MUT75APPLYTXEARNED */\n",
    marker: "MUT75APPLYTXEARNED",
  },
  {
    name: "MUT-SUBMIT-APPLYTXAHEAD: a ShelleyTxValidationError anywhere ahead in the body, with other text between, opens a lone ApplyTxError",
    file: SUBMIT_ERROR,
    from: "      if (m[1] === \"ApplyTxError\" && !APPLY_TX_ERROR_AHEAD.test(detail.slice(0, m.index))) continue;\n",
    to: "      if (m[1] === \"ApplyTxError\" && !/ShelleyTxValidationError/.test(detail.slice(0, m.index) /* MUTSUBMITAPPLYTXAHEAD */)) continue;\n",
    marker: "MUTSUBMITAPPLYTXAHEAD",
  },
  {
    name: "MUT-SUBMIT-ERACLOSED: any letters after ShelleyBasedEra (ShelleyBasedEraKoios) open a lone ApplyTxError",
    file: SUBMIT_ERROR,
    from: "ShelleyTxValidationError ShelleyBasedEra(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway) \\($/;",
    to: "ShelleyTxValidationError ShelleyBasedEra[A-Za-z]+ \\($/; /* MUTSUBMITERACLOSED */",
    marker: "MUTSUBMITERACLOSED",
  },
  // Issue #79, point 1: the lookbehind ahead of ShelleyTxValidationError was
  // the one half of the gate above no test held — with it removed the whole
  // suite stayed green, and a path the provider carried
  // (`/var/ShelleyTxValidationError …`) opened the wrapper.
  {
    name: "MUT-SUBMIT-APPLYTXPREFIX: a prefix glued before ShelleyTxValidationError (/var/ShelleyTxValidationError…) opens a lone ApplyTxError",
    file: SUBMIT_ERROR,
    from: "/(?<![\\w./@:=\\\\&?-])ShelleyTxValidationError ShelleyBasedEra(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway) \\($/;",
    to: "/ShelleyTxValidationError ShelleyBasedEra(?:Shelley|Allegra|Mary|Alonzo|Babbage|Conway) \\($/; /* MUTSUBMITAPPLYTXPREFIX */",
    marker: "MUTSUBMITAPPLYTXPREFIX",
  },
  {
    name: "MUT-SUBMIT-BRIDGECLOSED: any XInYUtxoPredFailure-shaped word (SecretInHostUtxoPredFailure) counts as a wrapper",
    file: SUBMIT_ERROR,
    from: "|AlonzoInBabbageUtxoPredFailure|AlonzoInBabbageUtxowPredFailure|ShelleyInAlonzoUtxowPredFailure)$/;",
    to: "|[A-Z][a-z]+In[A-Z][a-z]+(?:Utxow|Utxos|Utxo)PredFailure)$/; /* MUTSUBMITBRIDGECLOSED */",
    marker: "MUTSUBMITBRIDGECLOSED",
  },
  {
    name: "MUT-SUBMIT-INNERKNOWN: a letters-only provider word inside an era-prefixed wrapper (ConwayUtxowFailure (KoiosPrimaryReplica)) reaches the site",
    file: SUBMIT_ERROR,
    from: "      if (!(NESTING_WRAPPER.test(inner) || UNPREFIXED_RULE.test(inner) || accepted.get(innerAt) === inner)) continue;\n",
    to: "      if (false /* MUTSUBMITINNERKNOWN */) continue;\n",
    marker: "MUTSUBMITINNERKNOWN",
  },
  {
    name: "MUT-SUBMIT-PURPOSE: a redeemer's purpose tag (ConwaySpending) counts as a ledger reason",
    file: SUBMIT_ERROR,
    from: "(?!(?:Spending|Minting|Certifying|Rewarding|Voting|Proposing)\\b)",
    to: "(?!MUTSUBMITPURPOSE)",
    marker: "MUTSUBMITPURPOSE",
  },
  {
    name: "MUT-SUBMIT-INNER: failures with no era prefix and no rule suffix (InsufficientCollateral, WrongNetwork) are dropped",
    file: SUBMIT_ERROR,
    from: "    if (accepted.get(m.index) === m[1] && NESTING_WRAPPER.test(m[1])) {\n",
    to: "    if (false /* MUT-SUBMIT-INNER */) {\n",
    marker: "MUT-SUBMIT-INNER",
  },
  {
    name: "MUT-SUBMIT-CHAIN: a ledger wrapper's name opens its argument even when nothing accepted it",
    file: SUBMIT_ERROR,
    from: "    if (accepted.get(m.index) === m[1] && NESTING_WRAPPER.test(m[1])) {\n",
    to: "    if (NESTING_WRAPPER.test(m[1]) /* MUT-SUBMIT-CHAIN */) {\n",
    marker: "MUT-SUBMIT-CHAIN",
  },
  {
    name: "MUT-SUBMIT-WRAPPER: any accepted `…Failure (` opens its argument (ConwayRelayFailure (Koios …))",
    file: SUBMIT_ERROR,
    from: "    if (accepted.get(m.index) === m[1] && NESTING_WRAPPER.test(m[1])) {\n",
    to: "    if (accepted.get(m.index) === m[1] /* MUT-SUBMIT-WRAPPER */) {\n",
    marker: "MUT-SUBMIT-WRAPPER",
  },
  {
    name: "MUT-SUBMIT-ORDER: inner names reach the site after the outer ones, not where the node put them",
    file: SUBMIT_ERROR,
    from: "  const found = [...accepted].sort((a, b) => a[0] - b[0]);\n",
    to: "  const found = [...accepted]; // MUT-SUBMIT-ORDER\n",
    marker: "MUT-SUBMIT-ORDER",
  },
  {
    name: "MUT-SUBMIT-ONCE: a name repeated in the body is repeated to the site",
    file: SUBMIT_ERROR,
    from: "  return [...new Set(whole.map(([, name]) => name))];\n",
    to: "  return whole.map(([, name]) => name); // MUT-SUBMIT-ONCE\n",
    marker: "MUT-SUBMIT-ONCE",
  },
  {
    name: "MUT-SUBMIT-CUT: half a name at the cut reaches the site (…ValidationTa)",
    file: SUBMIT_ERROR,
    from: "  const cut = detail.length >= SUBMIT_DETAIL_LIMIT;\n",
    to: "  const cut = false; // MUT-SUBMIT-CUT\n",
    marker: "MUT-SUBMIT-CUT",
  },
  {
    name: "MUT-SUBMIT-CUTALL: a body that was never cut loses the name at its end",
    file: SUBMIT_ERROR,
    from: "  const cut = detail.length >= SUBMIT_DETAIL_LIMIT;\n",
    to: "  const cut = true; // MUT-SUBMIT-CUTALL\n",
    marker: "MUT-SUBMIT-CUTALL",
  },
  {
    name: "MUT59-APPROVE-REASON: the window sends the whole error message to the site again",
    file: APPROVE,
    from: "answer({ ok: false, error: sendFailed(rejectionReasonForSite(e)) }, req);",
    to: "answer({ ok: false, error: sendFailed(e.message || rejectionReasonForSite(e)) }, req); /* MUT59-APPROVE-REASON */",
    marker: "MUT59-APPROVE-REASON",
  },
  {
    name: "MUT59-HELD-WIPE: the idle deadline during a send leaves the keys in memory",
    file: APPROVE,
    from: "      account.wipe();\n",
    to: "      if (!busyRef.current) account.wipe(); /* MUT59-HELD-WIPE */\n",
    marker: "MUT59-HELD-WIPE",
  },
  {
    name: "MUT59-HELD-PORT: the idle deadline during a send closes the port the answer needs",
    file: APPROVE,
    from: "      if (busyRef.current) {\n",
    to: "      if (false /* MUT59-HELD-PORT */) {\n",
    marker: "MUT59-HELD-PORT",
  },
  {
    name: "MUT59-HELD-REF: a re-render during the hold hands the wiped account back to the port listener",
    file: APPROVE,
    from: "  accountRef.current = heldLockRef.current ? null : account;\n",
    to: "  accountRef.current = account; /* MUT59-HELD-REF */\n",
    marker: "MUT59-HELD-REF",
  },
  {
    name: "MUT59-HELD-CUT: the deadline during a send leaves the account with the port listener until the next render",
    file: APPROVE,
    from: "      accountRef.current = null;\n      account.wipe();\n",
    to: "      if (!busyRef.current) accountRef.current = null; /* MUT59-HELD-CUT */\n      account.wipe();\n",
    marker: "MUT59-HELD-CUT",
  },
  {
    name: "MUT59-HELD-FINISH: the window never finishes the lock once the held send settles",
    file: APPROVE,
    from: "    if (busy || !heldLockRef.current) return;\n",
    to: "    if (true /* MUT59-HELD-FINISH */) return;\n",
    marker: "MUT59-HELD-FINISH",
  },
  {
    name: "MUT59-HELD-ONCE: activity during the hold runs the lock again",
    file: APPROVE,
    from: "      if (heldLockRef.current) return;\n",
    to: "      if (false /* MUT59-HELD-ONCE */) return;\n",
    marker: "MUT59-HELD-ONCE",
  },
  // ── Issue #66 (MUT66-*): a failed fresh read on the Staking tab is said and
  // tried again; a choice sent back inside the indexer's lag (X → Y landed,
  // then X) is ended only by its hash, not by a read showing X ──
  {
    name: "MUT66-LOOKUP: the Staking tab never looks up the hash of a send-back record",
    file: STAKING,
    from: "  const voteLookUp = voteWatch.kind !== \"none\";\n",
    to: "  const voteLookUp = voteInFlight || (voteWatch.kind !== \"none\" && sentVoteDelegation?.resend !== true && false) /* MUT66-LOOKUP */;\n",
    marker: "MUT66-LOOKUP",
  },
  {
    name: "MUT66-LAGREAD: the Staking tab stops looking a record up once a fresh read shows a DRep that is not its target",
    file: STAKING,
    from: "  const voteLookUp = voteWatch.kind !== \"none\";\n",
    to: "  const voteLookUp = voteInFlight || (voteWatch.kind !== \"none\" && sentVoteDelegation?.resend === true) /* MUT66-LAGREAD */;\n",
    marker: "MUT66-LAGREAD",
  },
  {
    name: "MUT66-SHOW: a failed fresh read on the Staking tab is not said",
    file: STAKING,
    from: '        {rereadFailed && (waiting || withdrawal === "held" || voteInFlight || staleReadShowsVote) && (\n',
    to: '        {rereadFailed && (waiting || withdrawal === "held" || voteInFlight) /* MUT66-SHOW */ && (\n',
    marker: "MUT66-SHOW",
  },
  {
    name: "MUT66-LANDED: a read showing the target ends a send-back record",
    file: FEEDBACK,
    from: "  if (sent.resend === true && readAt - sent.sentAt < DELEGATION_UNSEEN_MS) return false;\n",
    to: "  /* MUT66-LANDED */\n",
    marker: "MUT66-LANDED",
  },
  {
    name: "MUT66-MARK: a choice sent back is not marked as a send-back",
    file: TABS,
    from: "sameVoteTarget(left, sent.target)) record.resend = true;\n",
    to: "sameVoteTarget(left, sent.target)) void 0 /* MUT66-MARK */;\n",
    marker: "MUT66-MARK",
  },
  {
    name: "MUT66-REMEMBER: the choice a landed record moved away from is not remembered",
    file: TABS,
    from: "        rememberLeftVote(store, live.network, accountKey, live.drepBefore, Date.now());\n",
    to: "        void rememberLeftVote; /* MUT66-REMEMBER */\n",
    marker: "MUT66-REMEMBER",
  },
  {
    name: "MUT66-STORE-WRITE: the send-back mark is not kept on disk",
    file: VOTE_STORE,
    from: "  if (sent.resend === true) record.resend = true;\n",
    to: "  /* MUT66-STORE-WRITE */\n",
    marker: "MUT66-STORE-WRITE",
  },
  {
    name: "MUT66-STORE-READ: a record read from disk (another tab, a reload) loses its send-back mark",
    file: VOTE_STORE,
    from: "    sent.resend = true;\n",
    to: "    /* MUT66-STORE-READ */\n",
    marker: "MUT66-STORE-READ",
  },
  {
    name: "MUT66-STORE-MARK-SHAPE: a send-back mark other than true is read as one",
    file: VOTE_STORE,
    from: "    if (resend !== true) return null;\n",
    to: "    /* MUT66-STORE-MARK-SHAPE */\n",
    marker: "MUT66-STORE-MARK-SHAPE",
  },
  {
    name: "MUT66-LEFT-WINDOW: a move older than one watch window still marks a send-back",
    file: VOTE_STORE,
    from: "    if (Math.abs(now - o.at) >= VOTE_DELEGATION_WATCH_LIMIT_MS) {\n",
    to: "    if (false /* MUT66-LEFT-WINDOW */) {\n",
    marker: "MUT66-LEFT-WINDOW",
  },
  {
    name: "MUT66-LEFT-SHAPE: a malformed memory is read as a choice moved away from",
    file: VOTE_STORE,
    from: "      o.drep.length === 0 ||\n",
    to: "      false /* MUT66-LEFT-SHAPE */ ||\n",
    marker: "MUT66-LEFT-SHAPE",
  },
  // ── Issue #74 (MUT74-*): a record carrying a field this build does not know
  // is kept, not removed on read; a send-back record whose hash look-up is
  // down or answers in an unknown shape is ended by a read past the unseen
  // mark; the Staking tab's re-read-failed flag does not outlive the record it
  // was about ──
  {
    name: "MUT74-UNKNOWN-FIELD: a record carrying a field this build does not know is removed again",
    file: VOTE_STORE,
    from: "  const o = v as Record<string, unknown>;\n  const { account, sentAt, txHash, drepBefore, target, resend } = o;\n",
    to:
      "  const o = v as Record<string, unknown>;\n" +
      '  if (Object.keys(o).some((k) => !["account", "network", "sentAt", "txHash", "drepBefore", "target", "resend"].includes(k))) return null; /* MUT74-UNKNOWN-FIELD */\n' +
      "  const { account, sentAt, txHash, drepBefore, target, resend } = o;\n",
    marker: "MUT74-UNKNOWN-FIELD",
  },
  {
    name: "MUT74-RESEND-FALLBACK: a send-back record is never ended by a read again (the /tx_status-down fallback is gone)",
    file: FEEDBACK,
    from: "  if (sent.resend === true && readAt - sent.sentAt < DELEGATION_UNSEEN_MS) return false;\n",
    to: "  if (sent.resend === true) return false; /* MUT74-RESEND-FALLBACK */\n",
    marker: "MUT74-RESEND-FALLBACK",
  },
  {
    name: "MUT74-STAKE-READAT: the Staking tab judges every read by the record's own send time, so the fallback never fires",
    file: STAKING,
    from:
      "    accountReadAt > sentVoteDelegation.sentAt &&\n" +
      "    voteDelegationLanded(sentVoteDelegation, accountState.delegatedDRep, accountReadAt);",
    to:
      "    accountReadAt > sentVoteDelegation.sentAt &&\n" +
      "    voteDelegationLanded(sentVoteDelegation, accountState.delegatedDRep, sentVoteDelegation.sentAt) /* MUT74-STAKE-READAT */;",
    marker: "MUT74-STAKE-READAT",
  },
  {
    name: "MUT74-GOV-READAT: the Governance tab judges every read by the record's own send time, so the fallback never fires",
    file: GOV,
    from:
      "    currentReadAt > sentVoteDelegation.sentAt &&\n" +
      "    voteDelegationLanded(sentVoteDelegation, current, currentReadAt);",
    to:
      "    currentReadAt > sentVoteDelegation.sentAt &&\n" +
      "    voteDelegationLanded(sentVoteDelegation, current, sentVoteDelegation.sentAt) /* MUT74-GOV-READAT */;",
    marker: "MUT74-GOV-READAT",
  },
  {
    name: "MUT74-REREAD-CLEAR: the Staking tab's re-read-failed flag outlives the record it was about",
    file: STAKING,
    from:
      "  useEffect(() => {\n" +
      "    if (waiting || withdrawalWatched || voteWatch.kind !== \"none\") return;\n" +
      "    setRereadFailed(false);\n" +
      "    // Each term is the watch state the flag-setting reads above key on; the\n" +
      "    // flag itself is the only thing moved.\n" +
      "    // eslint-disable-next-line react-hooks/exhaustive-deps\n" +
      "  }, [waiting, withdrawalWatched, voteWatch.kind]);\n",
    to: "  void setRereadFailed; /* MUT74-REREAD-CLEAR */\n",
    marker: "MUT74-REREAD-CLEAR",
  },
  // ── Issue #59 (MUT59-*): the CIP-30 review's leftovers — the idle lock
  // over a request on screen, translated refusals, the method's own decline on
  // a closed window, one foreign-inputs block, and Plutus data the ledger
  // allows ──
  {
    name: "MUT59-LOCK-CANCEL: the idle lock drops a request on screen without telling the site or the person",
    file: APPROVE,
    from:
      "      if (\n        !busyRef.current &&\n        decidingRef.current &&\n" +
      '        (onScreen.at === "decide" || onScreen.at === "connect")\n      ) {\n',
    to: "      if (false /* MUT59-LOCK-CANCEL */) {\n",
  },
  {
    name: "MUT59-DECLINE: a window closed mid-request answers every method with the generic refusal",
    file: WORKER,
    from:
      '  if (method === "signTx") return declined(info);\n' +
      '  if (method === "submitTx") return sendRefused(info);\n' +
      '  if (method === "signData") return dataSignError(DATA_SIGN_ERROR.UserDeclined, info);\n',
    to: "  /* MUT59-DECLINE */\n",
  },
  {
    name: "MUT59-CLOSED-TEXT: the closed-window sentence goes to the site in fixed English again",
    file: WORKER,
    from: 'siteText("cip30_window_closed")',
    to: '"The wallet window was closed." /* MUT59-CLOSED-TEXT */',
  },
  {
    name: "MUT59-ONE-AT-A-TIME: the second-request refusal goes to the site in fixed English again",
    file: APPROVE,
    from:
      "        if (decidingRef.current) {\n" +
      "          p.postMessage({\n" +
      "            type: \"result\",\n" +
      "            id: req.id,\n" +
      '            result: { ok: false, error: refused(tRef.current("cip30_one_at_a_time")) },\n' +
      "          });\n" +
      "          return;\n" +
      "        }\n" +
      "        decidingRef.current = true;\n" +
      "        setLockCancelled(null);\n" +
      '        setPhase({ at: "decide", req });\n',
    to:
      "        if (decidingRef.current) {\n" +
      "          p.postMessage({\n" +
      "            type: \"result\",\n" +
      "            id: req.id,\n" +
      '            result: { ok: false, error: refused("another request is already on screen" /* MUT59-ONE-AT-A-TIME */) },\n' +
      "          });\n" +
      "          return;\n" +
      "        }\n" +
      "        decidingRef.current = true;\n" +
      "        setLockCancelled(null);\n" +
      '        setPhase({ at: "decide", req });\n',
  },
  {
    name: "MUT59-FOREIGN-BLOCKS: the contract explanation is a second red block, not a grey note",
    file: TX_SUMMARY_VIEW,
    from: '<p className="approve-note" data-testid="foreign-inputs-note">',
    to: '<p className="approve-error" data-testid="foreign-inputs-note">',
  },
  {
    name: "MUT59-PLUTUS-DATA: the walk descends into plutus_data values for keys again",
    file: CBOR_DUP,
    from: '  if (ctx === "plutus-data") return "skip";\n',
    to: '  if (ctx === "plutus-data") return "strict" /* MUT59-PLUTUS-DATA */;\n',
  },
  {
    name: "MUT59-INLINE-DATUM: the walk descends into an output's inline datum for keys again",
    file: CBOR_DUP,
    from: '    return uintAt(bytes, first) === 1 ? "skip" : "strict";\n',
    to: '    return "strict" /* MUT59-INLINE-DATUM */;\n',
  },
  {
    name: "MUT59-REDEEMER-DATA: the walk descends into a redeemer's data for keys again",
    file: CBOR_DUP,
    from: '  if (ctx === "redeemer-item") return index === 2 ? "skip" : "strict";\n',
    to: '  if (ctx === "redeemer-item") return "strict" /* MUT59-REDEEMER-DATA */;\n',
  },
  // #68 point 5: the `site:` line the server rebuilds from the request's Origin.
  {
    name: "attach-site: the site line is left out of the message",
    file: WALLET_LIB,
    from: "      `site: ${origin}\\n` +\n",
    to: "      /* MUT_ATTACH_SITE_LINE */\n",
    marker: "MUT_ATTACH_SITE_LINE",
  },
  {
    name: "attach-site: the origin is signed as given, not normalised",
    file: WALLET_LIB,
    from: "  const site = url.origin;\n",
    to: "  const site = (origin ?? \"\") /* MUT_ATTACH_SITE_RAW */;\n",
    marker: "MUT_ATTACH_SITE_RAW",
  },
  {
    name: "attach-site: plain http is accepted on any host",
    file: WALLET_LIB,
    from: "  const loopbackHttp = url.protocol === \"http:\" && LOOPBACK_HOSTS.has(url.hostname);\n",
    to: "  const loopbackHttp = url.protocol === \"http:\" /* MUT_ATTACH_SITE_HTTP */;\n",
    marker: "MUT_ATTACH_SITE_HTTP",
  },
  {
    name: "attach-site: any scheme with a host is accepted",
    file: WALLET_LIB,
    from: "  if ((url.protocol !== \"https:\" && !loopbackHttp) || !url.host) {\n",
    to: "  if (false /* MUT_ATTACH_SITE_SCHEME */ && ((url.protocol !== \"https:\" && !loopbackHttp) || !url.host)) {\n",
    marker: "MUT_ATTACH_SITE_SCHEME",
  },
  {
    name: "attach-site: a host ending in a dot is signed",
    file: WALLET_LIB,
    from: "  if (url.hostname.endsWith(\".\")) {\n",
    to: "  if (false /* MUT_ATTACH_SITE_TRAILING_DOT */ && url.hostname.endsWith(\".\")) {\n",
    marker: "MUT_ATTACH_SITE_TRAILING_DOT",
  },
  {
    name: "attach-site: signImportProof stops reading the page's origin",
    file: WALLET_LIB,
    from: "  site: string | undefined = pageOrigin(),\n",
    to: "  site: string | undefined = \"https://phoenixkey.me\" /* MUT_ATTACH_SITE_PAGE */,\n",
    marker: "MUT_ATTACH_SITE_PAGE",
  },
  {
    name: "attach-site: a site refusal gets the generic local sentence",
    file: "src/components/wallet/ImportedWalletsPanel.tsx",
    from: ': field === "site" ? "imported_err_site" : "imported_err_local" });',
    to: ': field === "site" ? "imported_err_local" /* MUT_ATTACH_SITE_SENTENCE */ : "imported_err_local" });',
    marker: "MUT_ATTACH_SITE_SENTENCE",
  },
  // #68 point 4: the attach fields checked against the server's forms before
  // the wallet is asked to sign.
  {
    name: "attach-ascii: the DID form goes back to refusing only CR and LF",
    file: WALLET_LIB,
    from: "export const IMPORT_DID_FORM = /^[\\x21-\\x7e]+$/;",
    to: "export const IMPORT_DID_FORM = /^[^\\r\\n]+$/ /* MUT_ATTACH_DID_FORM */;",
    marker: "MUT_ATTACH_DID_FORM",
  },
  {
    name: "attach-ascii: the address is no longer checked",
    file: WALLET_LIB,
    from: "  if (!IMPORT_ADDRESS_FORM.test(address)) {",
    to: "  if (false /* MUT_ATTACH_ADDRESS_SKIP */ && !IMPORT_ADDRESS_FORM.test(address)) {",
    marker: "MUT_ATTACH_ADDRESS_SKIP",
  },
  {
    name: "attach-ascii: the address form accepts upper case",
    file: WALLET_LIB,
    from: "export const IMPORT_ADDRESS_FORM = /^addr(_test1|1)[a-z0-9]+$/;",
    to: "export const IMPORT_ADDRESS_FORM = /^addr(_test1|1)[a-zA-Z0-9]+$/ /* MUT_ATTACH_ADDRESS_CASE */;",
    marker: "MUT_ATTACH_ADDRESS_CASE",
  },
  {
    name: "attach-ascii: the nonce is no longer checked",
    file: WALLET_LIB,
    from: "  if (!IMPORT_NONCE_FORM.test(nonce)) {",
    to: "  if (false /* MUT_ATTACH_NONCE_SKIP */ && !IMPORT_NONCE_FORM.test(nonce)) {",
    marker: "MUT_ATTACH_NONCE_SKIP",
  },
  {
    name: "attach-ascii: a DID refusal shows the generic sentence",
    file: IMPORTED_PANEL,
    from: 'field === "did" ? "imported_err_did"',
    to: 'field === "none" /* MUT_ATTACH_DID_SENTENCE */ ? "imported_err_did"',
    marker: "MUT_ATTACH_DID_SENTENCE",
  },
  {
    name: "attach-ascii: an address or nonce refusal blames the wallet",
    file: IMPORTED_PANEL,
    from: ': "imported_err_local" });',
    to: ': "imported_err_address" /* MUT_ATTACH_LOCAL_SENTENCE */ });',
    marker: "MUT_ATTACH_LOCAL_SENTENCE",
  },
  {
    name: "chain-base: a build-time key with no base quietly reads the default again",
    file: CHAIN_ENV,
    from: "  if (!base) {\n",
    to: "  if (!base) { return null; /* MUT_CHAIN_BASE_NULL */\n",
    marker: "MUT_CHAIN_BASE_NULL",
  },
  {
    name: "chain-base: a build-time key with no base is sent to the vendor's host again",
    file: CHAIN_ENV,
    from: "  if (!base) {\n",
    to:
      '  if (!base) { if (network === 0) return { kind: "blockfrost", base: "https://cardano-preprod.blockfrost.io/api/v0", ' +
      "...(projectId ? { projectId } : {}) }; /* MUT_CHAIN_BASE_VENDOR */\n",
    marker: "MUT_CHAIN_BASE_VENDOR",
  },
  {
    name: "chain-base: the refusal names Vite's variable to a Next build",
    file: CHAIN_ENV,
    from: '? "VITE_" : "NEXT_PUBLIC_"',
    to: '? "VITE_" : "VITE_" /* MUT_CHAIN_BASE_PREFIX */',
    marker: "MUT_CHAIN_BASE_PREFIX",
  },
  {
    name: "chain-base: the extension build no longer refuses before it bundles",
    file: EXT_VITE,
    from: 'extraChainOrigins({ ...loadEnv(mode, here, "VITE_"), ...process.env });',
    to: 'void loadEnv; /* MUT_CHAIN_BASE_BUILDSTART */',
    marker: "MUT_CHAIN_BASE_BUILDSTART",
  },
  {
    name: "chain-base: a refused build leaves the previous build's receipt for the package gate",
    file: EXT_VITE,
    from: 'rmSync(resolve(repo, "dist-extension", ORIGINS_RECEIPT), { force: true });',
    to: 'void rmSync; /* MUT_CHAIN_BASE_RECEIPT */',
    marker: "MUT_CHAIN_BASE_RECEIPT",
  },
  {
    name: "mainnet-gate: Send asks for a signature on mainnet with the switch off",
    file: SEND,
    from: "  if (mainnetSpendingBlocked(network)) return <MainnetBlocked />;",
    to: "  if (false && mainnetSpendingBlocked(network)) return <MainnetBlocked />; /* MUT_MAINNET_GATE_SEND */",
    marker: "MUT_MAINNET_GATE_SEND",
  },
  {
    name: "mainnet-gate: Staking asks for a signature on mainnet with the switch off",
    file: STAKING,
    from: "  if (mainnetSpendingBlocked(props.network)) return <MainnetBlocked />;",
    to: "  if (false && mainnetSpendingBlocked(props.network)) return <MainnetBlocked />; /* MUT_MAINNET_GATE_STAKING */",
    marker: "MUT_MAINNET_GATE_STAKING",
  },
  {
    name: "mainnet-gate: Governance asks for a signature on mainnet with the switch off",
    file: GOV,
    from: "  if (mainnetSpendingBlocked(props.network)) return <MainnetBlocked />;",
    to: "  if (false && mainnetSpendingBlocked(props.network)) return <MainnetBlocked />; /* MUT_MAINNET_GATE_GOV */",
    marker: "MUT_MAINNET_GATE_GOV",
  },
  {
    name: "mainnet-gate: nothing is ever blocked",
    file: MAINNET_GATE,
    from: "  return network === 1 && !mainnetSpending;",
    to: "  return network === 1 && !mainnetSpending && false; /* MUT_MAINNET_GATE_NEVER */",
    marker: "MUT_MAINNET_GATE_NEVER",
  },
  {
    name: "mainnet-gate: the host switch is ignored, mainnet always blocked",
    file: MAINNET_GATE,
    from: "  return network === 1 && !mainnetSpending;",
    to: "  return network === 1 && (true || !mainnetSpending); /* MUT_MAINNET_GATE_IGNORES_SWITCH */",
    marker: "MUT_MAINNET_GATE_IGNORES_SWITCH",
  },
  {
    name: "mainnet-gate: a truthy string from plain JavaScript turns spending on",
    file: MAINNET_GATE,
    from: "  mainnetSpending = enabled === true;",
    to: "  mainnetSpending = Boolean(enabled); /* MUT_MAINNET_GATE_TRUTHY */",
    marker: "MUT_MAINNET_GATE_TRUTHY",
  },
  {
    name: "mainnet-gate: the block lands on Preprod instead of mainnet",
    file: MAINNET_GATE,
    from: "  return network === 1 && !mainnetSpending;",
    to: "  return network === 0 && !mainnetSpending; /* MUT_MAINNET_GATE_WRONG_NETWORK */",
    marker: "MUT_MAINNET_GATE_WRONG_NETWORK",
  },
  {
    name: "mainnet-gate: Preview is blocked along with mainnet",
    file: MAINNET_GATE,
    from: "  return network === 1 && !mainnetSpending;",
    to: "  return network !== 0 && !mainnetSpending; /* MUT_MAINNET_GATE_PREVIEW */",
    marker: "MUT_MAINNET_GATE_PREVIEW",
  },
  {
    name: "mainnet-gate: Send still mounts its panel, and so asks the wallet, behind the blocked sentence",
    file: SEND,
    from: "  if (mainnetSpendingBlocked(network)) return <MainnetBlocked />;",
    to: "  if (mainnetSpendingBlocked(network)) return <><MainnetBlocked /><div hidden><SendPanelInner port={port} network={network} changeAddress={changeAddress} uncertainHash={uncertainHash} onUncertain={onUncertain} /></div></>; /* MUT_MAINNET_GATE_MOUNTS_SEND */",
    marker: "MUT_MAINNET_GATE_MOUNTS_SEND",
  },
  {
    name: "mainnet-gate: Staking still mounts its panel, and so asks the wallet, behind the blocked sentence",
    file: STAKING,
    from: "  if (mainnetSpendingBlocked(props.network)) return <MainnetBlocked />;",
    to: "  if (mainnetSpendingBlocked(props.network)) return <><MainnetBlocked /><div hidden><StakingPanelInner {...props} /></div></>; /* MUT_MAINNET_GATE_MOUNTS_STAKING */",
    marker: "MUT_MAINNET_GATE_MOUNTS_STAKING",
  },
  {
    name: "mainnet-gate: Governance still mounts its panel, and so asks the wallet, behind the blocked sentence",
    file: GOV,
    from: "  if (mainnetSpendingBlocked(props.network)) return <MainnetBlocked />;",
    to: "  if (mainnetSpendingBlocked(props.network)) return <><MainnetBlocked /><div hidden><GovernancePanelInner {...props} /></div></>; /* MUT_MAINNET_GATE_MOUNTS_GOV */",
    marker: "MUT_MAINNET_GATE_MOUNTS_GOV",
  },
  {
    name: "mainnet-gate: the local signer signs on mainnet with the switch off",
    file: "src/lib/keystore/signer.ts",
    from: "  if (mainnetSpendingBlocked(account.network)) {",
    to: "  if (false && mainnetSpendingBlocked(account.network)) { /* MUT_MAINNET_GATE_SIGNER_LOCAL */",
    marker: "MUT_MAINNET_GATE_SIGNER_LOCAL",
  },
  {
    name: "names-network: the exported local signer signs a body that names no network",
    file: "src/lib/keystore/signer.ts",
    from: "  assertBodyNamesNetwork(built, account.network);",
    to: "  /* MUT_NAMES_NETWORK_SIGNER */",
    marker: "MUT_NAMES_NETWORK_SIGNER",
  },
  {
    name: "names-network: a withdrawal's reward account no longer names the network",
    file: SIGN_FOREIGN,
    from: "      (rewards instanceof Map && [...rewards.keys()].some(onOwnNetwork));",
    to: "      (rewards instanceof Map && [...rewards.keys()].some(() => false)); /* MUT_NAMES_NETWORK_REWARD */",
    marker: "MUT_NAMES_NETWORK_REWARD",
  },
  {
    name: "names-network: any withdrawal names the network, whatever its header",
    file: SIGN_FOREIGN,
    from: "      (rewards instanceof Map && [...rewards.keys()].some(onOwnNetwork));",
    to: "      (rewards instanceof Map && rewards.size > 0); /* MUT_NAMES_NETWORK_ANY_REWARD */",
    marker: "MUT_NAMES_NETWORK_ANY_REWARD",
  },
  {
    name: "names-network: the collateral return no longer names the network",
    file: SIGN_FOREIGN,
    from: "      onOwnNetwork(outputAddress(b.get(16))) ||",
    to: "      /* MUT_NAMES_NETWORK_COLLATERAL_RETURN */",
    marker: "MUT_NAMES_NETWORK_COLLATERAL_RETURN",
  },
  {
    name: "names-network: any collateral return names the network, whatever its header",
    file: SIGN_FOREIGN,
    from: "      onOwnNetwork(outputAddress(b.get(16))) ||",
    to: "      b.get(16) !== undefined || /* MUT_NAMES_NETWORK_ANY_COLLATERAL_RETURN */",
    marker: "MUT_NAMES_NETWORK_ANY_COLLATERAL_RETURN",
  },
  {
    name: "mainnet-gate: the CIP-30 signer asks the wallet on mainnet with the switch off",
    file: TX,
    from: '  if (expectedNetworkId === 1 && mainnetSpendingBlocked(1)) throw new Error("mainnet_spending_blocked");',
    to: '  if (false && expectedNetworkId === 1 && mainnetSpendingBlocked(1)) throw new Error("mainnet_spending_blocked"); /* MUT_MAINNET_GATE_SIGNER_CIP30 */',
    marker: "MUT_MAINNET_GATE_SIGNER_CIP30",
  },
  {
    name: "mainnet-gate: the dApp window signs and submits on mainnet with the switch off",
    file: APPROVE,
    from: '      if ((req.method === "signTx" || req.method === "submitTx") && mainnetSpendingBlocked(acct.network)) {',
    to: '      if (false && (req.method === "signTx" || req.method === "submitTx") && mainnetSpendingBlocked(acct.network)) { /* MUT_MAINNET_GATE_APPROVE */',
    marker: "MUT_MAINNET_GATE_APPROVE",
  },
  {
    name: "mainnet-gate: the dApp window answers submitTx with the signTx code",
    file: APPROVE,
    from: '          result: { ok: false, error: req.method === "submitTx" ? sendRefused(why) : declined(why) },',
    to: '          result: { ok: false, error: declined(why) /* MUT_MAINNET_GATE_APPROVE_CODE */ },',
    marker: "MUT_MAINNET_GATE_APPROVE_CODE",
  },
  {
    name: "mainnet-gate: the dApp window keeps a mainnet refusal on screen for the next account",
    file: APPROVE,
    from: "  useEffect(() => setMainnetRefused(false), [account]);",
    to: "  /* MUT_MAINNET_GATE_APPROVE_STICKY */",
    marker: "MUT_MAINNET_GATE_APPROVE_STICKY",
  },
  {
    name: "mainnet-gate: the dApp window wipes the mainnet sentence on a read",
    file: APPROVE,
    from: '      if (req.method === "signTx" || req.method === "submitTx" || req.method === "signData") {\n        setMainnetRefused(false);',
    to: '      if (true) { /* MUT_MAINNET_GATE_APPROVE_READ_WIPES */\n        setMainnetRefused(false);',
    marker: "MUT_MAINNET_GATE_APPROVE_READ_WIPES",
  },
  {
    name: "mainnet-gate: the dApp window keeps a mainnet refusal off the decide screen",
    file: APPROVE,
    from: "        <UnknownSend />\n        <MainnetRefused />",
    to: "        <UnknownSend />\n        {/* MUT_MAINNET_GATE_APPROVE_DECIDE_SILENT */}",
    marker: "MUT_MAINNET_GATE_APPROVE_DECIDE_SILENT",
  },
  {
    name: "approve-unlock: a library's raw English reaches the screen",
    file: APPROVE,
    from: '  return t("cip30_unlock_failed", { ref });',
    to: "  return e instanceof Error ? e.message : String(e); /* MUT_APPROVE_UNLOCK_RAW */",
    marker: "MUT_APPROVE_UNLOCK_RAW",
  },
  {
    name: "phoenix-account: a copy counts as saved without reading it back",
    file: PANEL,
    from: "      if (readBack !== record) throw { key: \"account_backup_unconfirmed\" };",
    to: "      void readBack; /* MUT_ACCOUNT_BACKUP_UNREAD */",
    marker: "MUT_ACCOUNT_BACKUP_UNREAD",
  },
  {
    name: "phoenix-account: fetching replaces a wallet that is here",
    file: PANEL,
    from: "now || ctl.signal.aborted ? undefined : { ...w,",
    to: "ctl.signal.aborted /* MUT_ACCOUNT_RESTORE_OVERWRITES */ ? undefined : { ...w,",
    marker: "MUT_ACCOUNT_RESTORE_OVERWRITES",
  },
  {
    name: "phoenix-account: the phone is asked before the password is proved",
    file: PANEL,
    from: "      (await openVault(w.vault, password)).fill(0);\n      if (signal.aborted) return null;",
    to: "      /* MUT_DID_ENABLE_UNPROVED */",
    marker: "MUT_DID_ENABLE_UNPROVED",
  },
  {
    name: "phoenix-account: a password change leaves DID opening on",
    file: PANEL,
    from: "          const { didSlot: _ended, ...now } = saved;\n          return { ...now, vault };",
    to: "          const now = saved; /* MUT_DID_SLOT_SURVIVES_PASSWORD */\n          return { ...now, vault };",
    marker: "MUT_DID_SLOT_SURVIVES_PASSWORD",
  },
  {
    name: "phoenix-account: the slot is no longer bound to its wallet",
    file: DID_SLOT,
    from: "JSON.stringify([INFO, walletId, did, keyRef])",
    to: "JSON.stringify([INFO, void walletId, did, keyRef]) /* MUT_DID_SLOT_WALLET_UNBOUND */",
    marker: "MUT_DID_SLOT_WALLET_UNBOUND",
  },
  {
    name: "phoenix-account: a wiped key seals a slot",
    file: DID_SLOT,
    from: "  if (unlockKey.every((b) => b === 0)) throw new VaultError(\"did_key_invalid\");",
    to: "  /* MUT_DID_SLOT_ZERO_KEY */",
    marker: "MUT_DID_SLOT_ZERO_KEY",
  },
  {
    name: "phoenix-account: an old wallet comes back on the new derivation",
    file: ACCOUNT_BACKUP,
    from: "    derivation: w.derivation ?? \"library\",",
    to: "    derivation: \"cip1852\", /* MUT_BACKUP_DERIVATION_LOST */",
    marker: "MUT_BACKUP_DERIVATION_LOST",
  },
  {
    name: "phoenix-account: the address a copy claims is shown as the wallet's own",
    file: ACCOUNT_BACKUP,
    from: "    addressUnproven: true,",
    to: "    /* MUT_BACKUP_ADDRESS_TRUSTED */",
    marker: "MUT_BACKUP_ADDRESS_TRUSTED",
  },
  {
    name: "phoenix-account: restoring a phrase replaces a vault by a claimed address",
    file: PANEL,
    from: "(s) => !s.addressUnproven && s.firstAddress",
    to: "(s) => /* MUT_RESTORE_BY_CLAIMED_ADDRESS */ s.firstAddress",
    marker: "MUT_RESTORE_BY_CLAIMED_ADDRESS",
  },
  {
    name: "phoenix-account: a vault that can never open is fetched",
    file: ACCOUNT_BACKUP,
    from: "  if (!vaultIsOpenable(vault)) throw new VaultError(\"backup_malformed\");",
    to: "  /* MUT_BACKUP_DEAD_VAULT */",
    marker: "MUT_BACKUP_DEAD_VAULT",
  },
  {
    name: "phoenix-account: an opened wallet can be removed without its password",
    file: PANEL,
    from: "w.addressUnproven === true && !openedHere",
    to: "true /* MUT_DROP_OPENED_WALLET */ && !openedHere",
    marker: "MUT_DROP_OPENED_WALLET",
  },
  {
    name: "phoenix-account: a copy on another account or network counts as current",
    file: ACCOUNT_BACKUP,
    from: "    m.accountIndex === (w.accountIndex ?? 0) &&\n    m.network === w.network &&\n    m.firstAddress === w.firstAddress",
    to: "    true /* MUT_BACKUP_STALE_PASSWORD_ONLY */",
    marker: "MUT_BACKUP_STALE_PASSWORD_ONLY",
  },
  {
    name: "phoenix-account: Cancel during the derivation still opens the wallet",
    file: PANEL,
    from: "    if (signal?.aborted) {\n      acct.wipe();\n      return false;\n    }",
    to: "    /* MUT_DID_OPENS_MID_DERIVATION */",
    marker: "MUT_DID_OPENS_MID_DERIVATION",
  },
  {
    name: "phoenix-account: Cancel waits for a host that ignores it",
    file: PHOENIX_ACCOUNT,
    from: "    signal.addEventListener(\"abort\", stop, { once: true });\n    const show",
    to: "    signal.addEventListener(\"abort\", () => asking.abort(), { once: true }); /* MUT_CANCEL_NEEDS_HOST */\n    const show",
    marker: "MUT_CANCEL_NEEDS_HOST",
  },
  {
    name: "phoenix-account: the card trusts this device about the copy",
    file: PHOENIX_CARD,
    from: "    latest.current().then(answer, (e) => {",
    to: "    latest.current().then(() => answer(\"held\"), (e) => { /* MUT_COPY_LOSS_HIDDEN */",
    marker: "MUT_COPY_LOSS_HIDDEN",
  },
  {
    name: "phoenix-account: a copy another device replaced counts as this one",
    file: PANEL,
    from: "    return copy.rev === w.backup?.rev ? \"held\" : \"replaced\";",
    to: "    return \"held\"; /* MUT_COPY_REPLACED_HIDDEN */",
    marker: "MUT_COPY_REPLACED_HIDDEN",
  },
  {
    name: "phoenix-account: a lagging list hides the copy just read back",
    file: PHOENIX_CARD,
    from: "    readBack.current = true;",
    to: "    /* MUT_READ_BACK_FORGOTTEN */",
    marker: "MUT_READ_BACK_FORGOTTEN",
  },
  {
    name: "phoenix-account: the last account's copies keep arriving after a DID change",
    file: PANEL,
    from: "      phoneRequest.current?.abort();\n      fetchRequest.current?.abort();",
    to: "      phoneRequest.current?.abort(); /* MUT_FETCH_OUTLIVES_DID */",
    marker: "MUT_FETCH_OUTLIVES_DID",
  },
  {
    name: "phoenix-account: a frozen page uses the key after the window",
    file: PHOENIX_ACCOUNT,
    from: "settle(left() >= 0)",
    to: "settle(true) /* MUT_FROZEN_PAGE_KEEPS_KEY */",
    marker: "MUT_FROZEN_PAGE_KEEPS_KEY",
  },
  {
    name: "phoenix-account: a code too long to draw reaches the QR drawing",
    file: PHOENIX_ACCOUNT,
    from: " || new TextEncoder().encode(qr).length > QR_BYTES) {",
    to: ") { /* MUT_QR_ANY_LENGTH */",
    marker: "MUT_QR_ANY_LENGTH",
  },
  {
    name: "phoenix-account: the keys stay in memory when the first address cannot be derived",
    file: PANEL,
    from: "      acct?.wipe();\n      throw e;",
    to: "      throw e; /* MUT_FAILED_PROOF_KEEPS_KEYS */",
    marker: "MUT_FAILED_PROOF_KEEPS_KEYS",
  },
  {
    name: "phoenix-account: an edit writes outside the read's transaction",
    file: STORAGE,
    from: "        s.put(next);",
    to: "        vaultStore().put(next).catch(() => {}); /* MUT_EDIT_TWO_TRANSACTIONS */",
    marker: "MUT_EDIT_TWO_TRANSACTIONS",
  },
  {
    name: "phoenix-account: a copy of one wallet is stored under another's name",
    file: PANEL,
    from: "      if (w.id !== id) throw",
    to: "      if (false /* MUT_COPY_WRONG_ID */) throw",
    marker: "MUT_COPY_WRONG_ID",
  },
  {
    name: "phoenix-account: a copy lands after another DID signed in",
    file: PANEL,
    from: "now || ctl.signal.aborted ? undefined",
    to: "now /* MUT_WRITE_OUTLIVES_DID */ ? undefined",
    marker: "MUT_WRITE_OUTLIVES_DID",
  },
  {
    name: "phoenix-account: the app link may run code in the page",
    file: PHOENIX_ACCOUNT,
    from: "    return new URL(link).protocol === \"https:\";",
    to: "    return new URL(link).protocol !== \"\"; /* MUT_APP_LINK_ANY_SCHEME */",
    marker: "MUT_APP_LINK_ANY_SCHEME",
  },
  {
    name: "phoenix-account: an edit stores one wallet as another",
    file: STORAGE,
    from: "  if (next && next.id !== id) throw",
    to: "  if (/* MUT_EDIT_ANY_ID */ false) throw",
    marker: "MUT_EDIT_ANY_ID",
  },
  {
    name: "batch-0102b: a password sealed in another window is overwritten",
    file: PANEL,
    from: "if (!saved || saved.vault.ct !== w.vault.ct) return undefined;",
    to: "if (!saved /* MUT_PW_OVER_ELSEWHERE */) return undefined;",
    marker: "MUT_PW_OVER_ELSEWHERE",
  },
  {
    name: "batch-0102b: a wallet removed meanwhile is called changed elsewhere",
    file: PANEL,
    from: "(await store.get(w.id)) ? \"local_change_password_elsewhere\"",
    to: "true /* MUT_PW_ELSEWHERE_ALWAYS */ ? \"local_change_password_elsewhere\"",
    marker: "MUT_PW_ELSEWHERE_ALWAYS",
  },
  {
    name: "batch-0102b: another entry of the same seed keeps the old password",
    file: PANEL,
    from: "              same &&\n              (await store.edit(o.id,",
    to: "              /* MUT_PW_OTHERS_LEFT */ false &&\n              (await store.edit(o.id,",
    marker: "MUT_PW_OTHERS_LEFT",
  },
  {
    name: "batch-0102b: an entry of another seed is overwritten with this one's vault",
    file: PANEL,
    from: "same = theirs.length === entropy.length && theirs.every((b, i) => b === entropy[i]);",
    to: "same = true; /* MUT_PW_OTHER_SEED */",
    marker: "MUT_PW_OTHER_SEED",
  },
  {
    name: "batch-0102b: another entry keeps DID opening after the password change",
    file: PANEL,
    from: "                const { didSlot: _ended, ...now } = saved;\n                const name",
    to: "                const now = saved; /* MUT_PW_OTHERS_SLOT */\n                const name",
    marker: "MUT_PW_OTHERS_SLOT",
  },
  {
    name: "batch-0102b: another entry takes the changed wallet's name",
    file: PANEL,
    from: "return { ...now, vault: name ? { ...bare, label: name } : bare };",
    to: "void name; void bare; return { ...now, vault }; /* MUT_PW_OTHERS_NAME */",
    marker: "MUT_PW_OTHERS_NAME",
  },
  {
    name: "batch-0102b: an entry left on another password goes unsaid",
    file: PANEL,
    from: "else if (same) left += 1;",
    to: "/* MUT_PW_LEFT_SILENT */",
    marker: "MUT_PW_LEFT_SILENT",
  },
  {
    name: "batch-0102b: the vault leaves at the everyday cost",
    file: PANEL,
    from: ", kdf: EXPORT_KDF });",
    to: " }); void EXPORT_KDF; /* MUT_EXPORT_COST */",
    marker: "MUT_EXPORT_COST",
  },
  {
    name: "batch-0102b: a file is handed out after the wallet was locked",
    file: PANEL,
    from: "      if (session.epoch() !== epoch) return;\n      setExportPw(\"\");",
    to: "      /* MUT_EXPORT_AFTER_LOCK */\n      setExportPw(\"\");",
    marker: "MUT_EXPORT_AFTER_LOCK",
  },
  {
    name: "batch-0102b: the export button does not say it is working",
    file: PANEL,
    from: 't(exporting ? "local_exporting" : "local_export_vault")',
    to: 't("local_export_vault") /* MUT_EXPORT_SILENT */',
    marker: "MUT_EXPORT_SILENT",
  },
  {
    name: "batch-0102b: the password waits for the phone",
    file: PANEL,
    from: "if (!id || (busy && !asking) || !pw) return;",
    to: "if (!id || busy /* MUT_PASSWORD_WAITS */ || !pw) return;",
    marker: "MUT_PASSWORD_WAITS",
  },
  {
    name: "batch-0102b: the phone keeps asking once the password is in",
    file: PANEL,
    from: "      phoneRequest.current = null;\n      asking.abort();",
    to: "      phoneRequest.current = null; /* MUT_PHONE_KEEPS_ASKING */",
    marker: "MUT_PHONE_KEEPS_ASKING",
  },
  {
    name: "batch-0102b: a request that ended hands the form back while the password works",
    file: PANEL,
    from: "      if (phoneRequest.current === ctl) {\n        phoneRequest.current = null;",
    to: "      if (true /* MUT_PHONE_FREES_FORM */) {\n        phoneRequest.current = null;",
    marker: "MUT_PHONE_FREES_FORM",
  },
  {
    name: "batch-0102b: a copy is marked for a DID that has left",
    file: PANEL,
    from: "now && didNow.current === did ?",
    to: "now /* MUT_MARK_AFTER_SWITCH */ ?",
    marker: "MUT_MARK_AFTER_SWITCH",
  },
  {
    name: "batch-0102b: a copy replaced while it was read is kept under the old mark",
    file: PANEL,
    from: "      if (now === listed) return",
    to: "      if (listed /* MUT_COPY_MOVED */) return",
    marker: "MUT_COPY_MOVED",
  },
  {
    name: "batch-0102b: an opened wallet whose record was not written can be dropped",
    file: PANEL,
    from: " && !openedHere.current.has(w.id);",
    to: "; /* MUT_DROP_UNSAVED */",
    marker: "MUT_DROP_UNSAVED",
  },
  {
    name: "batch-0102b: a wallet gone from the store opens without a word",
    file: PANEL,
    from: "        if (!kept) throw { key: \"local_wallet_open_unsaved\" };",
    to: "        void kept; /* MUT_OPEN_UNSAVED_SILENT */",
    marker: "MUT_OPEN_UNSAVED_SILENT",
  },
  {
    name: "batch-0102b: a refused removal looks done",
    file: PANEL,
    from: "      if (!gone) toastInfo(\"account_copy_not_removed\");",
    to: "      void gone; /* MUT_NOT_REMOVED_SILENT */",
    marker: "MUT_NOT_REMOVED_SILENT",
  },
  {
    name: "batch-0102b: a key in the wrong wrapping stays in memory",
    file: PHOENIX_ACCOUNT,
    from: "else if (other instanceof ArrayBuffer) new Uint8Array(other).fill(0);",
    to: "/* MUT_BUFFER_KEY_KEPT */",
    marker: "MUT_BUFFER_KEY_KEPT",
  },
  {
    name: "batch-0102b: a refused code leaves its listener behind",
    file: PHOENIX_ACCOUNT,
    from: "      ended = true;\n      signal.removeEventListener(\"abort\", stop);",
    to: "      ended = true; /* MUT_LISTENER_LEFT */",
    marker: "MUT_LISTENER_LEFT",
  },
  {
    name: "batch-0102b: a copy's name is of any length",
    file: ACCOUNT_BACKUP,
    from: "label.slice(0, LABEL_MAX)",
    to: "(void LABEL_MAX, label) /* MUT_COPY_LABEL_LONG */",
    marker: "MUT_COPY_LABEL_LONG",
  },
  {
    name: "batch-0102b: a copy with no real date is fetched",
    file: ACCOUNT_BACKUP,
    from: "    Number.isNaN(Date.parse(createdAt)) ||\n",
    to: "    /* MUT_COPY_DATE */\n",
    marker: "MUT_COPY_DATE",
  },
  {
    name: "batch-0102b: the extension store says it removed what it kept",
    file: STORAGE,
    from: "if (!now || !test(now)) return false;",
    to: "if (!now || !test(now)) return true; /* MUT_REMOVE_IF_LIES */",
    marker: "MUT_REMOVE_IF_LIES",
  },
  {
    name: "batch-0102b: the page store never says it removed",
    file: STORAGE,
    from: "        removed = true;",
    to: "        /* MUT_REMOVED_UNSAID */",
    marker: "MUT_REMOVED_UNSAID",
  },
  {
    name: "phoenix-account: a conditional remove ignores its condition",
    file: STORAGE,
    from: "        if (!now || !test(now)) return;\n",
    to: "        void test; if (!now) return; /* MUT_REMOVE_IF_ALWAYS */\n",
    marker: "MUT_REMOVE_IF_ALWAYS",
  },
  {
    name: "phoenix-account: the wallet opens behind a hidden page",
    file: PANEL,
    from: "        if (!(await pageOnScreen(ctl.signal, asked))) throw",
    to: "        if (/* MUT_OPENS_HIDDEN */ false) throw",
    marker: "MUT_OPENS_HIDDEN",
  },
  {
    name: "phoenix-account: a failed save leaves the card sure of the old copy",
    file: PHOENIX_CARD,
    from: "      if (copied) ask();",
    to: "      /* MUT_FAILED_SAVE_STILL_HELD */",
    marker: "MUT_FAILED_SAVE_STILL_HELD",
  },
  {
    name: "phoenix-account: a wallet moved to the other network keeps its old address",
    file: PANEL,
    from: "if (w.addressUnproven || w.firstAddress.startsWith(\"addr1\") !== (target === 1)) {",
    to: "if (w.addressUnproven /* MUT_ADDRESS_OF_OLD_NETWORK */) {",
    marker: "MUT_ADDRESS_OF_OLD_NETWORK",
  },
  {
    name: "phoenix-account: turning on offers a link that ends it",
    file: PHOENIX_CARD,
    from: "{shown?.appLink && !turningOn && (",
    to: "{shown?.appLink && /* MUT_LINK_WHEN_TURNING_ON */ (",
    marker: "MUT_LINK_WHEN_TURNING_ON",
  },
  {
    name: "phoenix-account: the last DID's result is shown to the next",
    file: PANEL,
    from: "      if (fetchRequest.current === ctl) setAccountRestore(",
    to: "      /* MUT_RESULT_OUTLIVES_DID */ setAccountRestore(",
    marker: "MUT_RESULT_OUTLIVES_DID",
  },
  {
    name: "phoenix-account: a request outlives a DID change",
    file: PANEL,
    from: "  }, [phoenixAccount?.did]);",
    to: "  }, [/* MUT_REQUEST_OUTLIVES_DID */]);",
    marker: "MUT_REQUEST_OUTLIVES_DID",
  },
  {
    name: "phoenix-account: a key's age is counted from when it arrived",
    file: PANEL,
    from: "pageOnScreen(ctl.signal, asked)",
    to: "pageOnScreen(ctl.signal, Date.now() /* MUT_AGE_FROM_ARRIVAL */)",
    marker: "MUT_AGE_FROM_ARRIVAL",
  },
  {
    name: "phoenix-account: a late key opens the wallet when the page is already back",
    file: PHOENIX_ACCOUNT,
    from: "if (signal.aborted || left() < 0) return",
    to: "if (signal.aborted /* MUT_LATE_KEY_ON_VISIBLE_PAGE */) return",
    marker: "MUT_LATE_KEY_ON_VISIBLE_PAGE",
  },
  {
    name: "phoenix-account: DID opening is turned on over a password changed meanwhile",
    file: PANEL,
    from: "now?.vault.ct === w.vault.ct ? {",
    to: "now /* MUT_SLOT_OVER_NEW_PASSWORD */ ? {",
    marker: "MUT_SLOT_OVER_NEW_PASSWORD",
  },
  {
    name: "phoenix-account: restoring the phrase keeps DID opening",
    file: PANEL,
    from: "          const { didSlot: _ended, ...kept } = e;",
    to: "          const kept = e; /* MUT_SLOT_SURVIVES_RESTORE */",
    marker: "MUT_SLOT_SURVIVES_RESTORE",
  },
  {
    name: "phoenix-account: the host's error picks the wallet's sentence",
    file: PHOENIX_ACCOUNT,
    from: "    throw { ownerMessage: (e as",
    to: "    throw e; /* MUT_HOST_ERROR_KEY */\n    throw { ownerMessage: (e as",
    marker: "MUT_HOST_ERROR_KEY",
  },
  {
    name: "phoenix-account: the link drawn is not the one checked",
    file: PHOENIX_ACCOUNT,
    from: "      onRequest({ qr, appLink });",
    to: "      onRequest(shown); /* MUT_DRAWS_UNCHECKED */",
    marker: "MUT_DRAWS_UNCHECKED",
  },
  {
    name: "phoenix-account: a code is drawn after the key was handed over",
    file: PHOENIX_ACCOUNT,
    from: "        ended = true;\n        resolve(key);",
    to: "        resolve(key); /* MUT_ENDED_AFTER_KEY */",
    marker: "MUT_ENDED_AFTER_KEY",
  },
  {
    name: "phoenix-account: a code is drawn after the request failed",
    file: PHOENIX_ACCOUNT,
    from: "        ended = true;\n        reject(why);",
    to: "        reject(why); /* MUT_ENDED_AFTER_FAILURE */",
    marker: "MUT_ENDED_AFTER_FAILURE",
  },
  {
    name: "phoenix-account: the host is not told its code was refused",
    file: PHOENIX_ACCOUNT,
    from: "      reject(why);\n      asking.abort();",
    to: "      reject(why); /* MUT_HOST_NOT_STOPPED */",
    marker: "MUT_HOST_NOT_STOPPED",
  },
  {
    name: "phoenix-account: a refused write is reported by its read",
    file: STORAGE,
    from: "(event.target as IDBRequest).error ??",
    to: "/* MUT_EDIT_ERROR_OF_READ */ req.error ??",
    marker: "MUT_EDIT_ERROR_OF_READ",
  },
  {
    name: "koios base: the owner reads the builder's words when a balance fails",
    file: PANEL,
    from: "      toastApiError(chainReadError(e, t));",
    to: "      toastApiError(e); /* MUT_BALANCE_BUILDER_WORDS */",
    marker: "MUT_BALANCE_BUILDER_WORDS",
  },
];

/**
 * Known survivors, and why they are allowed to survive.
 *
 * Not skipped — they run, and the run reports them. Written down because an
 * unstated gap is the kind that gets rediscovered as a defect:
 *
 *   - `SendPanel`'s `canBuild` dropping `uncertainHash === null &&`
 *   - `GovernancePanel.review()`'s guard turned into `if (false)`
 *
 * Both are second doors: the spend itself is refused inside the function that
 * calls `signAndSubmit`, and removing THAT is caught on all four paths above.
 * Pinning these would need a gate naming one function in one file, which then
 * goes red on any honest rename — the kind of watcher that gets deleted rather
 * than fixed.
 *
 *   - `StakingPanel.reviewWithdraw()`'s `delegatedDRep === null` refusal
 *
 * A second door the other way round: the screen never draws the withdraw
 * button for such an account, and dropping THAT is caught above ("the DRep
 * rule is not read"). With no button there is no way to reach the function
 * from the screen, so no screen test can tell whether its own check is there.
 *
 *   - `StakingPanel.reviewWithdraw()`'s `withdrawal === "held"` refusal
 *
 * The same shape for issue #57: while a sent withdrawal is held the door draws
 * a waiting line and no button (MUT57-HOLD pins that), so nothing on the
 * screen reaches the function's own check. Not listed as a mutant: it would
 * stay green by construction.
 */

const read = (rel) => readFileSync(join(REPO, rel), "utf8");
const write = (rel, text) => writeFileSync(join(REPO, rel), text);

const VITEST = [
  "vitest",
  "run",
  "--pool=forks",
  "--poolOptions.forks.maxForks=3",
  "--poolOptions.forks.minForks=1",
  ...TESTS,
];

// "pass", "caught" or "broken" for one run; the rules and why are in
// scripts/lib/classify-run.mjs, kept apart so a test can import them.

// `compiled`: every file the mutant edits passed the type-check, so the
// grader can leave the run-time errors a fair mutant raises to the tests.
//
// Awaited, not `spawnSync`: a signal handler only runs while the event loop is
// free (scripts/lib/restore-on-exit.mjs). A test run ended by a signal is not
// graded: "interrupted" stops the whole run. Ctrl-C or a closed terminal does
// not reach the test run (it has a process group of its own); the runner's
// handler takes those and exits. This path is for a test run ended from
// outside on its own — killed for memory, or `kill`ed directly — whose result
// says nothing about the mutant.
let interruptedBy = null;
const runTests = async (compiled = false) => {
  const r = await runCollected("npx", VITEST, {
    cwd: REPO,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  if (r.signal) {
    interruptedBy = r.signal;
    return "interrupted";
  }
  return classifyRun(r.status ?? 1, `${r.stdout ?? ""}\n${r.stderr ?? ""}\n${r.error ? String(r.error) : ""}`, { compiled });
};

const editsOf = (m) => m.edits ?? [m];
// A name filter, for re-measuring the guards one change touched. The summary
// line says how many ran out of how many, so a filtered run cannot be read
// as the whole list.
//
// `--typecheck-only` runs the compile step below for every selected mutant and
// no test at all: it lists the mutants that would be graded broken before a
// test starts, in seconds rather than the hours a full run takes.
const args = process.argv.slice(2);
const typecheckOnly = args.includes("--typecheck-only");
const only = args.find((a) => !a.startsWith("--"));
const RUN = only ? MUTANTS.filter((m) => m.name.includes(only)) : MUTANTS;
if (RUN.length === 0) {
  console.error(`No mutant name contains ${JSON.stringify(only)}.`);
  process.exit(1);
}
const originals = new Map();
for (const m of RUN) for (const e of editsOf(m)) if (!originals.has(e.file)) originals.set(e.file, read(e.file));
const restoreAll = () => {
  for (const [rel, text] of originals) write(rel, text);
};
// A mutation left in place is a corrupted working tree, so restore on the way
// out however this process ends: a throw reaches the `finally` below, a signal
// (Ctrl-C, `kill`, a cancelled job, a closed terminal) reaches this, which also
// ends the test run in progress.
restoreOnExit(restoreAll);

let survived = 0;
let unanchored = 0;
let broken = 0;
let uncompiled = 0;
let staleUndeclared = 0;

// The compile step, before any test: a misspelt name in a mutant's `to` is a
// broken mutant even when the code under test catches the error it raises at
// run time, which `classifyRun` — reading only vitest's output — cannot see.
// Why and how: scripts/lib/typecheck-mutant.mjs. Measured 2026-11-12: built
// once in ~1.4 s, then ~150 ms per mutant; a whole `tsc --noEmit` is ~3 s.
const typechecker = createTypechecker(REPO);
const typecheckBaseline = typechecker.baseline([...originals.keys()]);
if (typecheckBaseline.typo.length || typecheckBaseline.other.length) {
  console.error("The unmutated tree does not type-check — fix that first:\n  " +
    [...typecheckBaseline.typo, ...typecheckBaseline.other].map((d) => d.text).join("\n  "));
  process.exit(1);
}

try {
  // Refuse to grade anything if the tree is already red: every mutation would
  // read as "caught" for a reason that has nothing to do with the mutation.
  const baseline = typecheckOnly ? "pass" : await runTests();
  if (baseline === "interrupted") throw new Error("interrupted");
  if (baseline !== "pass") {
    console.error("Baseline is already failing — fix that first; mutation results\n" +
      `measured against a red baseline mean nothing (baseline: ${baseline}).`);
    process.exit(1);
  }

  for (const m of RUN) {
    // Edits apply in order, each to the file as the previous ones left it.
    const next = new Map();
    let miss;
    for (const e of editsOf(m)) {
      const src = next.get(e.file) ?? originals.get(e.file);
      const hits = src.split(e.from).length - 1;
      if (hits !== 1) {
        miss = `matched ${hits}× in ${e.file}; expected 1`;
        break;
      }
      next.set(e.file, src.replace(e.from, e.to));
    }
    if (miss) {
      console.error(`  ANCHOR  ← ${m.name}\n          (${miss})`);
      unanchored += 1;
      continue;
    }
    // Checked in memory, before anything is written: a mutant that does not
    // compile never touches the tree.
    const compiled = typechecker.check(next);
    // `undeclared`: names a mutant uses on purpose without declaring them, for
    // a gate that reads source and never runs it (see the copy-guard entries).
    const typo = compiled.typo.filter((d) => !(m.undeclared ?? []).includes(d.name));
    // A name listed there that no diagnostic names is stale: the mutant no
    // longer does what the entry says, or the name now resolves. Either way
    // the list is no longer what it claims, so it is reported, not ignored.
    const named = new Set(compiled.typo.map((d) => d.name));
    const stale = (m.undeclared ?? []).filter((n) => !named.has(n));
    if (stale.length) {
      console.error(`  UNDECLARED STALE  ← ${m.name}\n          (\`undeclared\` lists ${stale.map((n) => JSON.stringify(n)).join(", ")}, which no compile diagnostic names` +
        (compiled.unchecked.length ? `; ${compiled.unchecked.join(", ")} is outside tsconfig.json, so nothing can name it` : "") + ")");
      staleUndeclared += 1;
      continue;
    }
    if (compiled.unchecked.length) {
      if (typecheckOnly) console.log(`  UNCHECKED ← ${m.name}\n          (outside tsconfig.json: ${compiled.unchecked.join(", ")})`);
      uncompiled += 1;
    }
    if (compiled.other.length && typecheckOnly) {
      // A type change can be the point of a mutant, so it is shown, not graded.
      console.log(`  TYPE    ← ${m.name}\n          ${compiled.other.map((d) => d.text).join("\n          ")}`);
    }
    if (typo.length) {
      console.error(`  MUTANT BROKEN  ← ${m.name}\n          (does not compile: ${typo.map((d) => d.text).join("; ")})`);
      broken += 1;
      continue;
    }
    if (typecheckOnly) continue;
    for (const [rel, text] of next) write(rel, text);
    // The marker is read back from disk, not from `next`: a write that went
    // somewhere else would otherwise grade the unmutated file.
    if (m.marker && ![...next.keys()].some((rel) => read(rel).includes(m.marker))) {
      for (const rel of next.keys()) write(rel, originals.get(rel));
      console.error(`  ANCHOR  ← ${m.name}\n          (marker ${m.marker} not found on disk)`);
      unanchored += 1;
      continue;
    }
    const result = await runTests(compiled.unchecked.length === 0);
    for (const rel of next.keys()) write(rel, originals.get(rel));
    if (result === "interrupted") break;
    if (result === "broken") {
      console.error(`  MUTANT BROKEN  ← ${m.name}\n          (no test failed on behaviour: a syntax, compile or load error, an unhandled error, or a typo-class error such as "x is not defined")`);
      broken += 1;
      continue;
    }
    const caught = result === "caught";
    console.log(`  ${caught ? "RED   " : "GREEN "}  ← ${m.name}`);
    if (!caught) survived += 1;
  }
} catch (e) {
  if (!interruptedBy) throw e;
} finally {
  restoreAll();
}

if (interruptedBy) {
  console.error(`\nStopped: the test run was ended by ${interruptedBy}; the source tree is restored, nothing more is graded.`);
  process.exit(128 + (osConstants.signals[interruptedBy] ?? 0));
}

const bad = survived + unanchored + broken + staleUndeclared;
if (typecheckOnly) {
  // Nothing was graded: the line must not read as a pinned count.
  console.log(
    `\ntype-check only, no test ran: ${RUN.length - broken - unanchored - staleUndeclared}/${RUN.length} compile` +
      (only ? ` (filter ${JSON.stringify(only)}: ${RUN.length} of ${MUTANTS.length} mutants)` : "") +
      (broken ? ` · ${broken} MUTANT BROKEN (misspelt name)` : "") +
      (unanchored ? ` · ${unanchored} anchor(s) no longer match the source` : "") +
      (staleUndeclared ? ` · ${staleUndeclared} UNDECLARED STALE (an \`undeclared\` name no diagnostic names)` : "") +
      (uncompiled ? ` · ${uncompiled} edit a file outside tsconfig.json (not type-checked)` : ""),
  );
  process.exit(broken + unanchored + staleUndeclared === 0 ? 0 : 1);
}
console.log(
  `\n${RUN.length - bad}/${RUN.length} guards pinned` +
    (only ? ` (filter ${JSON.stringify(only)}: ${RUN.length} of ${MUTANTS.length} mutants)` : "") +
    (survived ? ` · ${survived} removable with every test still green` : "") +
    (unanchored ? ` · ${unanchored} anchor(s) no longer match the source` : "") +
    (broken ? ` · ${broken} MUTANT BROKEN (did not run as a test failure)` : "") +
    (staleUndeclared ? ` · ${staleUndeclared} UNDECLARED STALE (an \`undeclared\` name no diagnostic names)` : ""),
);
process.exit(bad === 0 ? 0 : 1);
