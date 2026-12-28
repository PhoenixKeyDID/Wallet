import { describe, expect, it, vi } from "vitest";
import { KoiosBaseError, KoiosBaseMissingError } from "@/lib/cardano/provider";
import { chainReadError } from "../chainReadError";

const t = ((key: string) => key) as never;

describe("a failed chain read, as the owner is told", () => {
  it.each([new KoiosBaseMissingError(0), new KoiosBaseError("must be the root")])("keeps the builder's words for the console: %s", (err) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((chainReadError(err, t) as Error).message).toBe("chain_read_not_set_up");
    expect(log).toHaveBeenCalledWith("[wallet]", err);
  });

  it("passes any other failure through", () => {
    const err = new Error("server answered 500");
    expect(chainReadError(err, t)).toBe(err);
  });
});
