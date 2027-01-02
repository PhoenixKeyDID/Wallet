// @vitest-environment happy-dom
/**
 * Watching an address on a site built with no chain endpoint a page can read.
 *
 * Nothing is sent in that state. So the screen must not name a host that "sees
 * your addresses", and the failure must not read out build variables.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";
import { WatchOnlyPanel } from "../WatchOnlyPanel";

const ADDRESS =
  "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x";

const toasts: string[] = [];
const fetched = vi.fn();

beforeEach(async () => {
  toasts.length = 0;
  fetched.mockReset();
  vi.stubGlobal("location", { protocol: "https:" });
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("__phoenixToast", (_kind: string, message: string) => toasts.push(message));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { wallet: en } },
    interpolation: { escapeValue: false },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("says the site is not set up, names no host, and asks nobody", async () => {
  const { container } = render(
    <I18nextProvider i18n={i18next}>
      <WatchOnlyPanel />
    </I18nextProvider>,
  );
  screen.getByText(en.chain_read_not_set_up);
  expect(container.textContent).not.toContain("koios.rest");

  fireEvent.change(container.querySelector("input, textarea")!, { target: { value: ADDRESS } });
  fireEvent.click(screen.getByRole("button", { name: en.view_balance }));

  await waitFor(() => expect(toasts).toEqual([en.chain_read_not_set_up]));
  expect(fetched).not.toHaveBeenCalled();
});

// Preview is the one network a site may be built without. Preprod and Mainnet
// stay listed: a build missing those is set up wrong, and the screen says so.
it("lists Preview only when this build can read it", () => {
  const networks = () => {
    const { container, unmount } = render(
      <I18nextProvider i18n={i18next}>
        <WatchOnlyPanel />
      </I18nextProvider>,
    );
    const values = [...container.querySelectorAll("option")].map((o) => o.value);
    unmount();
    return values;
  };
  expect(networks()).toEqual(["1", "0"]);
  // An extension page reads the public hosts directly.
  vi.stubGlobal("location", { protocol: "chrome-extension:" });
  expect(networks()).toEqual(["1", "0", "2"]);
});
