import { afterEach, expect, it, vi } from "vitest";
import { offersPreview } from "../networkOptions";

afterEach(() => vi.unstubAllGlobals());

it("keeps Preview listed for a wallet that is already on it", () => {
  vi.stubGlobal("location", { protocol: "https:" });
  expect(offersPreview(2)).toBe(true);
  expect(offersPreview(0)).toBe(false);
  expect(offersPreview(1)).toBe(false);
});
