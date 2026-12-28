/**
 * One phrase whose account 0 passes through a node with a short `kr` half: the
 * case `@stricahq/bip32ed25519`'s `derive()` gets wrong (see `childKey`).
 *
 * The expected values come from another implementation, the Rust crate
 * `ed25519-bip32` (`DerivationScheme::V2`), not from this repository.
 * This entropy is published here. Never send funds to it.
 */
export const SHORT_KEY_ENTROPY_HEX = "5925e3c01000f51398b4e011605bf976";

/** `m/1852'/1815'/0'` extended public key: key, then chain code. */
export const ACCOUNT_XPUB_HEX =
  "56dd1b518e7fdce7a9baf69022f39c4348e9663912968b63feffd09a6196fd03819e90f0c98d065ba9578ab479489498cef975836d1c82a092ed6e3529ea356d";

/** `role/index` to the key hash. */
export const KEY_HASH_HEX = {
  "0/0": "7e952fe097803a604843f3362871d083bf7ec9dbc5ea814fa2de9779",
  "0/1": "4e192d61ac2b9e1c77abc9a3617a7fa4ca2ee4da5b9b113a85dee447",
  "1/0": "8e6380dc21607ebed2b1e64d16d193c638c066f22ab81e853e094d7e",
  "2/0": "e39328a6756b8d21d849c9a4674229bce441a70d818d2ac215118785",
  "3/0": "c9a44f6fefa974be8c300fd11f2ee6e2db09bf4d55d075a77a583bc5",
} as const;
