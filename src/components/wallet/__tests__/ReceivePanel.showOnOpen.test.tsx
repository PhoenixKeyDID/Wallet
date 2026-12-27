// @vitest-environment happy-dom
/**
 * `showOnOpen`: the popup's Receive screen reads the address by itself; the
 * page's waits for the press, because there the wallet is another extension and
 * the read may put its window in front of the reader.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, render, cleanup, fireEvent, screen } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { utils as tyUtils } from "@stricahq/typhonjs";
import en from "../../../../locales/en/wallet.json";
import { ReceivePanel } from "../ReceivePanel";
import type { WalletPort } from "@/lib/cardano";

// CIP-19's type-6 testnet vector.
const ADDRESS = "addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz";
const HEX = tyUtils.getAddressFromString(ADDRESS).getHex();
// The same key hash with its last byte changed.
const OTHER_HEX = HEX.slice(0, -2) + (HEX.endsWith("00") ? "01" : "00");
const OTHER = tyUtils.getAddressFromHex(Buffer.from(OTHER_HEX, "hex")).getBech32();

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  defaultNS: "wallet",
  ns: ["wallet"],
  resources: { en: { wallet: en } },
  interpolation: { escapeValue: false },
});

afterEach(cleanup);

function panel(read: () => Promise<string | null>, showOnOpen?: boolean) {
  const port = { getReceiveAddressHex: read } as unknown as WalletPort;
  return (
    <I18nextProvider i18n={i18n}>
      <ReceivePanel port={port} network={0} changeAddress={ADDRESS} showOnOpen={showOnOpen} />
    </I18nextProvider>
  );
}

const open = (read: () => Promise<string | null>, showOnOpen?: boolean) =>
  render(panel(read, showOnOpen));

describe("ReceivePanel showOnOpen", () => {
  it("shows the address with no press, and asks the wallet once", async () => {
    const read = vi.fn(async () => HEX);
    open(read, true);
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads again on request once an address is shown", async () => {
    const read = vi.fn(async () => HEX);
    read.mockResolvedValueOnce(OTHER_HEX);
    open(read, true);
    expect(await screen.findByText(OTHER)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: en.refresh_address }));
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
    expect(screen.queryByText(OTHER)).toBeNull();
  });

  it("drops the answer of the wallet shown before this one", async () => {
    let answerOld!: (hex: string) => void;
    const old = new Promise<string>((resolve) => (answerOld = resolve));
    const { rerender } = open(() => old, true);
    rerender(panel(async () => HEX, true));
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
    await act(async () => answerOld(OTHER_HEX));
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect(screen.queryByText(OTHER)).toBeNull();
  });

  it("clears the earlier wallet's address while the next one is being read", async () => {
    const { rerender } = open(async () => HEX, true);
    expect(await screen.findByText(ADDRESS)).toBeTruthy();
    rerender(panel(() => new Promise(() => {}), true));
    expect(screen.queryByText(ADDRESS)).toBeNull();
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
