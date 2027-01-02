# The wallet and the owner's Phoenix account

Two optional features of the web wallet, drawn only when the host passes a
`phoenixAccount` (`src/components/wallet/phoenixAccount.ts`):

1. **A copy in the account.** After a wallet is created, its locked copy can be
   kept in the owner's Phoenix account and fetched on another device.
2. **Opening with the DID.** The owner approves on their phone instead of typing
   the wallet password.

The wallet works in full without either. The extension offers neither: it has no
Phoenix session.

## 1. The copy

The copy (`src/lib/keystore/accountBackup.ts`) carries the **password vault as it
is stored on the device**, still sealed under the wallet password, plus the
address, label, network, account index and derivation. It never carries the DID
slot.

- The wallet password is not asked for and not sent.
- Opening a fetched copy takes the password the wallet had when the copy was
  made. A forgotten password is not recovered this way; the written recovery
  phrase still is the only way back. The screen says so.
- The wallet says "a locked copy is in your account" only after `save` **and** a
  `load` that returned the same text. Changing the password, the account index or
  the network makes the copy `stale`.
- Each saving has a random name, `rev`, made here. Each time the card is drawn it
  asks `list()` whether the account still has the copy, and under which `rev`.
  Gone, or another `rev` because another device saved over it, it says which and
  offers to save again. No answer, it says the copy could not be checked. What
  the card itself has just read back beats a list that lags. A later save that
  fails or is called off ends that: it may have replaced the copy, so the card
  asks again.
- Saving and fetching wait as long as the host does, because it may be asking the
  owner. Each has a Cancel, and neither holds up the password or the DID switch.
  Another DID signing in ends a fetch, and what it had come to is not shown to
  them.
- Fetching adds wallets this device lacks. It never replaces one that is here,
  even one that arrived while its copy was loading. A
  copy that cannot be read, or whose vault could not open with any password, is
  skipped and counted; the others still arrive. One that another device replaces
  while it is read is fetched again, up to three times, so its `rev` is the one
  of the copy that arrived.
- A fetched wallet that never opened here can be removed without its password,
  after a second click. Once it has opened, that way is gone. If noting the
  opening failed, it is gone only until the page is loaded again.
- The address in a copy is only a claim. The list hides it until the first
  opening has derived it from the vault, and then stores the derived one. If they
  differ, the copy counts as `stale`. Until
  then, restoring a phrase never replaces that wallet by matching its address.

This is separate from typing a recovery phrase, which stays closed for the reason
in `src/components/wallet/phraseRestore.ts`.

## 2. Opening with the DID

The password vault stays, unchanged. Beside it the device stores a slot
(`src/lib/keystore/didSlot.ts`): the same entropy under AES-256-GCM, with a key
derived by HKDF-SHA-256 from 32 bytes the Phoenix app releases. The associated
data binds wallet id, DID and `keyRef`.

- Turning it on takes the wallet password first; the phone is asked only after.
- The password always works, and is the way in when the phone is lost. Typed while
  the phone is being asked, it opens the wallet and ends that request.
- Changing the password or restoring from the phrase deletes the slot, also on
  other entries of the same phrase that the old password opened.
- A slot belongs to the DID that made it. Signed in as another DID, the owner sees
  that it exists and can turn it off. Signed out, the web page draws no card and
  shows nothing of it.
- Cancel ends the wait at once, whether or not the host heeds the signal. So does
  another DID signing in. A key that arrives later is wiped, and a derivation
  already running does not open the wallet.
- Showing the phrase, exporting, changing the password, removing the wallet and
  switching account or network take the password, never the DID.

A Phoenix session proves who the visitor is; it holds no key. That is why the app
has to release one, much as it grants a session key.

### On one phone

Leaving for the app hides the page, and a hidden page locks the wallet. Opening
still works: the key waits for the page to come back, until six minutes after the
wallet asked, by the clock. Later than that it is wiped, however it arrives: a phone
freezes a hidden page, and may hand it the key hours later.
**Turning it on does not**: the lock closes the wallet and drops the request.
So turning it on shows no same-phone link, and says to use another device.

## 3. What the host and the SDK must guarantee

The wallet cannot check these.

**Asking for the key**

- The app signs (`requestId`, the request context, the hash of the sealed answer)
  with the DID key. The page verifies it against a key it did **not** get from
  the relay. Otherwise whoever photographs the QR code installs a key of theirs.
- The answer is sealed to a one-time public key of the page. The relay sees only
  sealed bytes, accepts them only from a session of the right DID, serves them
  once, and never receives the secret in the QR code.
- The QR code is not a web address, and holds at most 2,953 bytes of UTF-8; the
  wallet refuses a longer one. The same-phone link is a verified app link;
  the wallet refuses one that is not `https:`.
- A request expires within 180 seconds. It is never pushed to a phone as a
  notification: only a person looking at the page can start one.
- The app shows the page's origin and allows only origins on its list.
- The key is a fixed function of (DID, `keyRef`, origin). Rotating a device key
  must not change it, or every slot stops opening.
- `signal` also fires when the wallet refuses the code it was given. Nothing sent
  to `onRequest` after the request has ended is shown.

**Saying why it failed**

- Reject with `{ ownerMessage }`, in the owner's language, when the owner should
  read the reason. Anything else, a `key` included, goes to the console, and the
  wallet shows its own sentence.

**Keeping the copy**

- Seal the record for the account before storing it. The address and the label in
  it would tie a DID to a wallet.
- Getting the account key back on a new device takes the owner's cold factor, not
  only a signed-in session. No child of that key is kept on the phone.
- Then split it into shards, with a signed pointer to them.
- `save` stores the record and its `rev` together, and resolves once both are
  stored for good. `load` reads from there, not from a cache, and returns the
  record character for character: re-serialised JSON counts as not saved.
- `rev` says nothing about the wallet, so it may stay readable without the
  account key. `list` must not need the owner's cold factor.
- `list` names every copy the account holds now with its latest `rev`, and rejects
  when it cannot tell.
  An empty answer means there is none. It is called each time the card is drawn.
- When the account key is replaced, keep the old one readable or report the copy
  as missing.

## 4. Threat model

| Question | Answer |
|---|---|
| Who holds the key to the vault? | The person, as a password. |
| Who holds the key to the slot? | The Phoenix app, on the owner's phone. The page has it only while opening. |
| Who sees the seed in the clear? | The page, while opening. Not the host's server, the relay, or the account storage. |
| Who answers "is this the owner"? | The app: approval on the phone plus the DID signature, verified in the page. |
| Who checks the copy? | The wallet, by reading it back; its vault checks itself when opened. |
| Who checks the address in a copy? | The wallet, by deriving it at the first opening. |

| Attack | Outcome |
|---|---|
| Relaying a QR code so the owner approves a stranger's request | For a copy: the stranger gets a vault still locked by the password. For the key: useless without the slot, which never leaves the device. |
| Stealing the device's storage | The slot needs the app's key; the vault needs the password. |
| Stealing the account storage | Sealed for the account, and inside it a vault locked by the password. A weak password can be guessed offline by whoever breaks the first layer. |
| Changing the address in a stored copy, so deposits go elsewhere | It is never shown; the first opening derives the real one. |
| A malicious host page | Not defended. It can read what is typed and the opened keys, with or without these features. |

### Limits to know

- The network, account index and derivation in a copy are not proved either. If
  someone changed them, the password still opens the wallet, but on other
  addresses, so it looks empty. The seed is the same and nothing is lost.
- The slot holds the whole seed. "The DID opens the wallet but does not export
  it" is a rule of the screens, not of the cryptography.
- A slot already copied by an attacker is not revoked by turning the feature off
  on the device. The app must refuse the `keyRef`, or the funds must move.
- Anyone who can approve in the owner's Phoenix app and use this device can open
  the wallet and spend from it.

## 5. Status

The wallet's side is built and tested against a stand-in host. No host passes a
`phoenixAccount` yet: the app's approval screen, the relay and the SDK provider
are not built.
