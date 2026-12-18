/**
 * Whether this wallet may move value on mainnet — off unless the host says so.
 *
 * Send, staking (delegation, reward withdrawal, Abstain) and governance are
 * built and signable, but they are unaudited and their mainnet preconditions
 * are still open (PhoenixKeyDID/Wallet#6: the governance fee and a full-flow
 * pass on preprod). A wallet that lets a person sign on mainnet before those
 * are closed is making that call for them. So the three screens that ask for a
 * signature refuse on mainnet by default, say so in a sentence, and ask the
 * wallet for nothing; reading balances, receiving and history are unaffected.
 *
 * The switch belongs to the host, the same way the chain endpoint does
 * (`setChainSource`): a host that has decided mainnet use is acceptable calls
 * `setMainnetSpending(true)` once at start-up, before mounting the wallet. The
 * screens read it while rendering, so a change after mount shows on the next
 * render rather than at once. Nothing else turns it on: no build variable, no
 * stored setting, no argument a page can pass.
 *
 * The two signing chokepoints read it as well (`signAndSubmitLocal`,
 * `signAndSubmitCip30`), so a host that assembles its own screen from the
 * exported builders cannot sign on mainnet with the switch off either.
 *
 * Only a literal `true` turns it on. A host written in plain JavaScript that
 * passes the string "false" from an environment variable gets the default,
 * not a truthy accident.
 */
import type { PhoenixNetwork } from "./address";

let mainnetSpending = false;

/** Host switch. `true` allows send, staking and governance on mainnet; anything else blocks them. */
export function setMainnetSpending(enabled: boolean): void {
  mainnetSpending = enabled === true;
}

/** True when a screen must refuse to ask for a signature on `network`. */
export function mainnetSpendingBlocked(network: PhoenixNetwork): boolean {
  return network === 1 && !mainnetSpending;
}
