// @vitest-environment happy-dom
/**
 * Money sent to a contract address by a plain transfer usually cannot be taken
 * out again, and such an address looks like any other. The Send review names it
 * and asks for a tick of its own; retyping the address is not that tick.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, configure } from "@testing-library/react";
import { Buffer } from "buffer";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { utils as tyUtils } from "@stricahq/typhonjs";
import en from "../../../../locales/en/wallet.json";
import type { WalletPort } from "@/lib/cardano";

configure({ asyncUtilTimeout: 5000 });

const tip = vi.hoisted(() => ({ read: async () => 1000 }));
vi.mock("@/lib/cardano/send", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  buildMultiSend: () => ({ transaction: {}, unsignedCbor: "", hash: "ab".repeat(32), fee: "170000" }),
}));
vi.mock("@/lib/cardano", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  fetchProtocolParams: async () => ({}),
  fetchTipSlot: () => tip.read(),
  fetchTxSeen: async () => false,
}));

import { SendPanel } from "../SendPanel";

const bech32 = (hex: string) => (tyUtils.getAddressFromHex(Buffer.from(hex, "hex")) as { getBech32(): string }).getBech32();
const PERSON = bech32("60" + "ab".repeat(28));
const CONTRACT = bech32("70" + "cd".repeat(28));

afterEach(() => {
  cleanup();
  tip.read = async () => 1000;
});

async function fill(address: string) {
  const signAndSubmit = vi.fn(async () => "ab".repeat(32));
  const port = { kind: "local", getInputs: async () => [{ tokens: [] }], signAndSubmit } as unknown as WalletPort;
  const i = i18next.createInstance();
  await i.use(initReactI18next).init({
    lng: "en",
    defaultNS: "wallet",
    ns: ["wallet"],
    resources: { en: { wallet: en } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={i}>
      <SendPanel port={port} network={0} changeAddress={"60" + "11".repeat(28)} uncertainHash={null} onUncertain={() => {}} />
    </I18nextProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText("addr..."), { target: { value: address } });
  fireEvent.change(screen.getByPlaceholderText("1.5"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: en.review }));
  return signAndSubmit;
}

async function review(address: string) {
  const signAndSubmit = await fill(address);
  fireEvent.change(await screen.findByPlaceholderText(en.confirm_gate_placeholder), {
    target: { value: address.slice(-4) },
  });
  return { signAndSubmit, send: screen.getByRole("button", { name: en.confirm_send }) as HTMLButtonElement };
}

describe("Send to an address locked by a contract", () => {
  it("is named, and cannot be signed until its own box is ticked", async () => {
    const { signAndSubmit, send } = await review(CONTRACT);
    expect(screen.getByTestId("send-script-warning").textContent).toContain("#1");
    expect(screen.getByText(en.send_script_body)).toBeTruthy();
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await vi.waitFor(() => expect(signAndSubmit).toHaveBeenCalledTimes(1));
  });

  it("a personal address has no warning and no extra box", async () => {
    const { send } = await review(PERSON);
    expect(screen.queryByTestId("send-script-warning")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(send.disabled).toBe(false);
  });
});

describe("Send on a device whose clock is far behind the network", () => {
  it("says so in the person's language and builds nothing", async () => {
    tip.read = async () => {
      throw new Error("device_clock_behind");
    };
    const signAndSubmit = await fill(PERSON);
    expect((await screen.findByRole("alert")).textContent).toContain(en.device_clock_behind);
    expect(screen.queryByPlaceholderText(en.confirm_gate_placeholder)).toBeNull();
    expect(signAndSubmit).not.toHaveBeenCalled();
  });
});
