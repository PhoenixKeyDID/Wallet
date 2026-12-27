// @vitest-environment happy-dom
/**
 * `showOnOpen`: the popup's Receive screen reads the address by itself; the
 * page's waits for the press, because there the wallet is another extension and
 * the read may put its window in front of the reader.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { utils as tyUtils } from "@stricahq/typhonjs";
import en from "../../../../locales/en/wallet.json";
import { ReceivePanel } from "../ReceivePanel";
import type { WalletPort } from "@/lib/cardano";

// CIP-19's type-6 testnet vector.
const ADDRESS = "addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz";
const HEX = tyUtils.getAddressFromString(ADDRESS).getHex();

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  defaultNS: "wallet",
  ns: ["wallet"],
  resources: { en: { wallet: en } },
  interpolation: { escapeValue: false },
});

afterEach(cleanup);

function open(read: () => Promise<string | null>, showOnOpen?: boolean) {
  const port = { getReceiveAddressHex: read } as unknown as WalletPort;
  return render(
    <I18nextProvider i18n={i18n}>
      <ReceivePanel port={port} network={0} changeAddress={ADDRESS} showOnOpen={showOnOpen} />
    </I18nextProvider>,
  );
}

describe("ReceivePanel showOnOpen", () => {
  it("shows the address with no press, and asks the wallet once", async () => {
    const read = vi.fn(async () => HEX);
    open(read, true);
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: en.refresh_address })).toBeNull();
  });

  it("keeps a button to try again when the wallet gave no address", async () => {
    const read = vi.fn<() => Promise<string | null>>(async () => HEX);
    read.mockResolvedValueOnce(null);
    open(read, true);
    fireEvent.click(await screen.findByRole("button", { name: en.refresh_address }));
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
  });

  it("without it, the wallet is not asked until the reader presses", async () => {
    const read = vi.fn(async () => HEX);
    open(read);
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: en.show_my_address }));
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
  });
});
