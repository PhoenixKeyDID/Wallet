# Phoenix Wallet — Privacy Policy

Published at: https://github.com/PhoenixKeyDID/Wallet/blob/main/docs/privacy-policy.md
Applies to: the Phoenix Wallet browser extension.
Last updated: 2026-12-23

Phoenix Wallet is a self-custody Cardano wallet. There is no Phoenix account and no Phoenix server
behind this extension: it talks only to the third-party services listed in section 2.

## 1. What is stored on your device

All of this stays in your browser profile. The extension does not sync or upload it.

- **Your wallet, encrypted.** The recovery phrase is encrypted with your password (Argon2id key
  derivation, AES-256-GCM) and kept in the extension's own storage. Your password is not stored. While
  the wallet is unlocked, the decrypted key is held in memory only.
- **Details of each wallet that are not secret, and are not encrypted**: the name you gave it, its first
  address, its network, when it was created, and the account number you last used.
- **One preference**: the currency for the optional price display, if you chose one.
- **Reminders about transactions you sent from the wallet itself.** These are not encrypted. Each is filed
  under the network and an identifier of your staking key.
  - If the network did not confirm that it received a transaction, the wallet keeps that transaction's ID
    until you say you have checked it, so that you are warned before sending again. For a transaction
    requested by a website, this warning lasts only while the approval window is open.
  - If you delegate your vote, the wallet keeps the transaction ID, your staking address, the time, and
    your earlier and new choice of representative, so that it does not offer you a second, paid delegation
    while the first is on its way. Once the delegation is on the blockchain, the wallet keeps your earlier
    choice and the time. It uses that record for about two hours, but the record can stay stored longer.
- **Sites you connected** (their web address only, such as `https://example.com`), kept in session
  storage, which Chrome clears when the browser closes.

If you use "Export encrypted backup", the wallet asks for your password and writes a file to the place
you choose. The recovery phrase in it is encrypted with that password, and changing the password later does
not change a file you already have; the wallet's name is not, and is also part of the file name.

## 2. Who the extension contacts, and what they see

- **Koios** (`api.koios.rest`, `preprod.koios.rest`, `preview.koios.rest`) — the public Cardano indexer
  used to read balances, history, staking and governance data and to broadcast transactions you sign.
  Koios sees the addresses the wallet asks about, what you type when you search for a stake pool or a
  representative, and your IP address. Each time you unlock a wallet, it asks for the balance of all the
  account's addresses together, so Koios can tell that they belong to the same person. Transactions you
  send are public on the Cardano blockchain.
- **CoinGecko** (`api.coingecko.com`) — only if you turn on a price currency, and only on mainnet. It is
  off by default. The request asks only for the ADA price in that currency; CoinGecko sees your IP
  address, not your addresses or amounts.
- **Websites you connect** — only after you approve the connection in the Phoenix Wallet window. A
  connected site can see your addresses, your balance, the unspent outputs that make it up, and your
  staking address. Each request to sign or send is shown to you to approve or reject. If you approve, the
  site receives the signature and the public key that made it.

Your recovery phrase, private keys and password are never sent to any of these parties.

These services have their own privacy policies; Phoenix Wallet does not control what they log.

### Why the extension runs on the pages you visit

So that a site can offer "connect wallet", the extension adds a small script to every `https` page, and
to pages served from your own computer. The script does not read the page's content or record which pages
you visit; it only passes along wallet requests that the page itself makes. Any site can tell that Phoenix
Wallet is installed. It learns nothing about your wallet unless you approve a connection.

## 3. Analytics and tracking

None. The extension contains no analytics, telemetry, advertising or tracking code, and its security
policy limits its connections to the hosts listed in section 2.

Our use of user data complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the [Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use)
requirements. We do not sell user data, transfer it for unrelated purposes, or use it for creditworthiness or lending.

## 4. How to delete your data

- **Remove one saved wallet**: in the wallet list, choose Remove on a wallet that is not the one
  currently open. You are asked for its password and some of its recovery words. This deletes the
  encrypted copy and the details stored with it, not the reminders and the price currency from section 1.
  Without the recovery phrase, funds in that wallet cannot be recovered.
- **Remove everything**: uninstall the extension (`chrome://extensions` → Phoenix Wallet → Remove).
  Chrome then deletes the extension's stored data. Make sure you have your recovery phrase first.
- **Disconnect a site**: Connected sites → Disconnect, or close the browser.
- Data already sent to Koios or CoinGecko, or already shared with a connected site, and transactions on
  the blockchain, cannot be deleted by the extension.

## 5. Changes and contact

Changes to this policy are published on this page, and its full history is public in this repository.

Questions about this policy: support@phoenixkey.me

The source code is published under the Apache-2.0 licence.
