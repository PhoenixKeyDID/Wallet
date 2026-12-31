/**
 * Whether a person may type an existing recovery phrase into this wallet.
 *
 * Closed on 2026-12-28 by the owner's decision: the wallet is about to open to
 * the community and nobody outside the project has attacked it yet. A new
 * wallet risks only what is sent to it; a restored one risks everything its
 * phrase already holds. It opens again once the community has attacked the
 * wallet in the Firetry campaign and what they found is fixed.
 *
 * Two things must also hold before this becomes `true`:
 *  - a restored phrase must match the entry it belongs to whatever network the
 *    popup is on. Entries are matched by first address AND network today, so
 *    "Forgot password" on another network makes a second, empty-looking wallet
 *    and leaves the locked one behind.
 *  - entries whose addresses are non-standard (`nonStandardAddresses`) must be
 *    recognised from their phrase, or the restored wallet will not show what
 *    they hold.
 *
 * A constant, not a prop: a host must not be able to open this on its own.
 */
export const PHRASE_RESTORE_OPEN: boolean = false;
