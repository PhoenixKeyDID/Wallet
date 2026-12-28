/**
 * The extension popup.
 *
 * Same wallet as the web page, in a stronger container. Two things differ, and
 * both are the reason the extension exists at all:
 *
 * - **Its own origin.** The popup runs in the extension's context, which no
 *   web page can script into. On the web page, an XSS anywhere on the site is
 *   an XSS in the wallet; here it is not.
 * - **A strict CSP with no remote code.** `script-src 'self'` in the manifest
 *   means nothing loads from a CDN, ever — the only code that can run is code
 *   that shipped in the reviewed package.
 *
 * The keys live only while this popup is open. Closing it destroys the
 * JavaScript context and the keys with it. That is a real inconvenience — you
 * unlock again next time — and it is kept on purpose: it means the wallet is
 * not sitting unlocked in a background worker for hours while nobody is
 * looking at it.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { i18n } from "./i18n";
import { LocalWalletPanel } from "../../src/components/wallet/LocalWalletPanel";
import type { ConnectedSites } from "../../src/components/wallet/ConnectedSitesCard";
import { connectedSitesOver, type RuntimeMessenger, type SessionArea, type StorageEvents } from "../background/grants";
import { appearance, startAppearance } from "./appearance";
import "./popup.css";

startAppearance();

/**
 * The sites the worker has granted, for Settings to list and revoke. Read
 * through `grants.ts`, the same module the worker uses, so the popup cannot
 * look under a different key than the one the worker checks — and revoked by
 * asking the worker, never by writing the record here: two pages writing one
 * key lose each other's writes (`grants.ts`, "One writer"). Outside an
 * extension page (no `chrome.storage.session`) there is no record, and the
 * panel draws no section for it.
 */
function connectedSitesOf(): ConnectedSites | undefined {
  const c = (globalThis as unknown as {
    chrome?: { storage?: Partial<StorageEvents> & { session?: SessionArea }; runtime?: RuntimeMessenger };
  }).chrome;
  const area = c?.storage?.session;
  if (!area || !c?.runtime) return undefined;
  const events = c.storage?.onChanged ? { onChanged: c.storage.onChanged } : undefined;
  return connectedSitesOver(area, c.runtime, events);
}
const connectedSites = connectedSitesOf();

/**
 * The popup draws its own frame (top bar, bottom tabs) through
 * `layout="popup"`; the risk sentence and the beta notice that used to sit in a
 * header and footer here are inside it, under the wallet's own controls, so
 * they are on screen before a wallet exists and in Settings after.
 */
function App() {
  return <LocalWalletPanel layout="popup" connectedSites={connectedSites} appearance={appearance} />;
}

const el = document.getElementById("root");
if (el) {
  createRoot(el).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>
    </StrictMode>,
  );
}
