/**
 * The host switch for spending on mainnet (`mainnetGate.ts`).
 *
 * Send, staking and governance are unaudited and their mainnet preconditions
 * are still open (PhoenixKeyDID/Wallet#6), so the default must block mainnet,
 * leave the test networks alone, and turn on for nothing but a literal `true`:
 * a plain-JavaScript host passing "false" from an environment variable must
 * get the default, not a truthy accident.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mainnetSpendingBlocked, setMainnetSpending } from "../mainnetGate";
import { mainnetSpendingBlocked as fromIndex, setMainnetSpending as setFromIndex } from "..";

afterEach(() => setMainnetSpending(false));

describe("mainnetGate: the default", () => {
  it("blocks mainnet", () => {
    expect(mainnetSpendingBlocked(1)).toBe(true);
  });

  it("leaves preprod and preview alone", () => {
    expect(mainnetSpendingBlocked(0)).toBe(false);
    expect(mainnetSpendingBlocked(2)).toBe(false);
  });
});

describe("mainnetGate: the host turns it on", () => {
  it("a literal true unblocks mainnet", () => {
    setMainnetSpending(true);
    expect(mainnetSpendingBlocked(1)).toBe(false);
    expect(mainnetSpendingBlocked(0)).toBe(false);
    expect(mainnetSpendingBlocked(2)).toBe(false);
  });

  it("false after true blocks mainnet again", () => {
    setMainnetSpending(true);
    expect(mainnetSpendingBlocked(1)).toBe(false);
    setMainnetSpending(false);
    expect(mainnetSpendingBlocked(1)).toBe(true);
  });

  it("is the same switch through the package entry point", () => {
    setFromIndex(true);
    expect(fromIndex(1)).toBe(false);
    expect(mainnetSpendingBlocked(1)).toBe(false);
  });
});

describe("mainnetGate: only a literal true turns it on", () => {
  // What a host in plain JavaScript can hand over by accident.
  const truthyButNotTrue: unknown[] = ["true", "false", 1, "1", "yes", {}, [], new Boolean(true)];

  for (const value of truthyButNotTrue) {
    it(`${typeof value} ${JSON.stringify(value)}${value instanceof Boolean ? " (boxed)" : ""} keeps mainnet blocked`, () => {
      setMainnetSpending(value as boolean);
      expect(mainnetSpendingBlocked(1)).toBe(true);
    });
  }

  it("a non-true value after true blocks mainnet again", () => {
    setMainnetSpending(true);
    setMainnetSpending("true" as unknown as boolean);
    expect(mainnetSpendingBlocked(1)).toBe(true);
  });
});
