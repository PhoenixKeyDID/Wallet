/**
 * Reading the chain endpoint out of the build, so no host has to write code.
 *
 * `chainSource.ts` makes the endpoint swappable; this file is the one way it
 * actually gets swapped today. The reason it exists is a constraint neither
 * file could solve alone: this module is consumed **as source** by two hosts
 * with different bundlers, and one of them is a repository this house may not
 * commit to. A wiring that needs a line of host code would sit unwritten in
 * that repository and the wallet would keep reading nothing.
 *
 * So the endpoint arrives the one way both bundlers already carry values in —
 * a build-time variable — and `getChainSource` falls back to it. A host that
 * prefers to be explicit still calls `setChainSource`, and that still wins.
 *
 * ## What a value here costs
 *
 * A `project_id` compiled into a browser bundle is **public**. Anyone who opens
 * the page, or unpacks the extension, can read it and spend the quota. That is
 * not a flaw in how it is stored — there is no way to hold a secret in code the
 * user's own browser runs. It is the price of using a keyed endpoint at all,
 * and the reason a self-hosted Dolos MiniBF endpoint needs no key:
 * `…_CHAIN_BASE_*` alone (with no project id) is exactly that case.
 *
 * ## Why this file names no host
 *
 * It used to carry Blockfrost's three published hosts, used whenever a build
 * set a project id and no base. Blockfrost closes Preview on 2026-12-15,
 * Preprod on 2026-12-30 and Mainnet on 2027-01-31, after which every one of
 * those addresses fails. A default that points at a closed service is worse
 * than no default: the build succeeds, the wallet loads, and every chain read
 * fails as "the endpoint is unreachable" — sending whoever investigates to a
 * node that is fine.
 *
 * So a key now needs a base, and a key without one is refused by name (see
 * `chainSourceFromEnv`) rather than resolved to a host nobody chose. The
 * platform's own gateway speaks the same dialect and takes the key in the same
 * `project_id` header, so the variable names stay as they were.
 */
import type { PhoenixNetwork } from "./address";
import type { ChainSource } from "./chainSource";

const SUFFIX: Record<PhoenixNetwork, string> = { 1: "MAINNET", 0: "PREPROD", 2: "PREVIEW" };

/** What a build-time variable looks like once a bundler has inlined it. */
export type BuildEnv = Readonly<Record<string, string | undefined>>;

/**
 * `import.meta.env` declared here rather than pulled in from `vite/client`.
 *
 * This module is compiled by whichever host consumes it, and only one of them
 * uses Vite. Depending on Vite's ambient types would make the type check pass
 * or fail based on which app is building — the sort of difference that shows up
 * as a broken build in somebody else's repository.
 */
declare global {
  interface ImportMeta {
    /**
     * Declared as always present, and read inside a `try` because it is not.
     * An optional type would force `!` or `?.` onto every read below, and both
     * change the text a bundler is looking for — the one thing this file cannot
     * afford, since getting it wrong ships an empty endpoint silently.
     */
    readonly env: BuildEnv;
  }
}

/**
 * The same variable under either bundler's required prefix.
 *
 * Vite refuses to expose anything that is not `VITE_*`, and Next refuses
 * anything that is not `NEXT_PUBLIC_*`. Both refusals are deliberate — they
 * make "this value ships to the browser" visible in the variable's own name —
 * so this reads both rather than inventing a third name that hides it.
 */
function pick(env: BuildEnv, name: string): string | undefined {
  const v = env[`VITE_${name}`] ?? env[`NEXT_PUBLIC_${name}`];
  const trimmed = v?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Thrown when a build sets a key for a network and no endpoint to send it to.
 *
 * A class rather than a message match so callers — the extension build, the
 * tests — can tell this refusal from a malformed URL without parsing prose.
 */
export class ChainBaseMissingError extends Error {
  constructor(
    readonly keyVariable: string,
    readonly baseVariable: string,
  ) {
    super(
      `${keyVariable} is set but ${baseVariable} is not. A project id needs the endpoint it ` +
        `belongs to: set ${baseVariable} to that endpoint's base URL (up to and including the ` +
        `API version, no trailing slash), or unset ${keyVariable}. No vendor host is assumed.`,
    );
    this.name = "ChainBaseMissingError";
  }
}

/**
 * The endpoint this build was given for one network, or `null` for "none".
 *
 * `null` is not a failure and must not be reported as one: a build with no
 * variable set is the normal open-source build, and it reads the chain the way
 * it always did.
 *
 * A key with no base **throws** `ChainBaseMissingError`. Somebody set that key
 * on purpose, so answering `null` would quietly read Koios instead of the
 * endpoint they meant — and guessing a host would send their key somewhere
 * they did not name. The extension build lets the throw stop the build; the
 * runtime (`getChainSource`) reports it on the console and reads the default.
 *
 * Pure, and takes the environment as an argument, because the alternative is a
 * function whose behaviour depends on which bundler compiled it — untestable in
 * exactly the case worth testing.
 */
export function chainSourceFromEnv(network: PhoenixNetwork, env: BuildEnv): ChainSource | null {
  const suffix = SUFFIX[network];
  const projectId = pick(env, `BLOCKFROST_PROJECT_ID_${suffix}`);
  const base = pick(env, `CHAIN_BASE_${suffix}`);
  if (!projectId && !base) return null;
  if (!base) {
    // Name the variable under the prefix the key actually came in on, so the
    // sentence tells a Vite build to set `VITE_…` and a Next build `NEXT_PUBLIC_…`.
    const prefix = env[`VITE_BLOCKFROST_PROJECT_ID_${suffix}`]?.trim() ? "VITE_" : "NEXT_PUBLIC_";
    throw new ChainBaseMissingError(`${prefix}BLOCKFROST_PROJECT_ID_${suffix}`, `${prefix}CHAIN_BASE_${suffix}`);
  }
  // A base with no key is the self-hosted case; a base with a key is a gateway
  // that meters by `project_id` (the platform's own does). Both are legitimate.
  return { kind: "blockfrost", base, ...(projectId ? { projectId } : {}) };
}

/**
 * The Koios root this build was given for one network, or `null` for "none".
 *
 * Koios answers what the Blockfrost dialect has no route for — the pool list,
 * the DRep list, governance actions, history — so a build pointed at its own
 * chain endpoint still needs this. A web page needs it most: Koios omits
 * `access-control-allow-origin` on the reply that carries the data, so only a
 * same-origin proxy (or a server that adds the header) can hand it to a page.
 *
 * The value is the **root**, and `/api/v1/…` is appended here, so one value is
 * one server whichever version this wallet calls. It is either an absolute URL
 * or a path on the page's own origin (`/koios-api/preprod`).
 */
export function koiosRootFromEnv(network: PhoenixNetwork, env: BuildEnv): string | null {
  return pick(env, `KOIOS_BASE_${SUFFIX[network]}`) ?? null;
}

/** The variable names that set the Koios root for a network, for an error to name. */
export function koiosRootVariables(network: PhoenixNetwork): string {
  const name = `KOIOS_BASE_${SUFFIX[network]}`;
  return `NEXT_PUBLIC_${name} (Next) or VITE_${name} (Vite)`;
}

/**
 * Everything the bundler inlined, gathered from whichever of the two ran.
 *
 * Every one of the eighteen reads below is spelled out in full, and that is not
 * clumsiness — it is the only form that works. Both bundlers replace the
 * **text** of a complete member expression with a string constant; neither
 * builds an object you can copy. `Object.assign(out, import.meta.env)` was
 * tried first and it failed the worst possible way: the code looked right, the
 * build was green, and the shipped bundle contained no endpoint at all.
 * Measured on the real extension build — the key appeared **0 times** in the
 * output. Nothing in the test suite could see it, because under `vitest` (which
 * is Vite in dev) the wholesale object does exist.
 *
 * That is why this list is duplicated rather than generated: a loop over names
 * would be exactly the version that silently ships nothing.
 *
 * The `typeof` guards and the two separate `try` blocks carry the other half:
 * whichever bundler did not run leaves its identifier genuinely undefined.
 */
export function readBuildEnv(): BuildEnv {
  const out: Record<string, string | undefined> = {};
  const keep = (k: string, v: string | undefined) => {
    if (v !== undefined) out[k] = v;
  };

  try {
    // Vite (the extension, and `vitest`). The wholesale object is read too,
    // because in dev it is the only place a stubbed variable appears.
    // Read through `meta` and never held further: the copy-button test allows
    // a held `import.meta` only when every use is a read like these.
    const meta = import.meta as unknown as { env?: BuildEnv };
    if (typeof meta.env === "object") Object.assign(out, meta.env);
    keep("VITE_BLOCKFROST_PROJECT_ID_MAINNET", import.meta.env.VITE_BLOCKFROST_PROJECT_ID_MAINNET);
    keep("VITE_BLOCKFROST_PROJECT_ID_PREPROD", import.meta.env.VITE_BLOCKFROST_PROJECT_ID_PREPROD);
    keep("VITE_BLOCKFROST_PROJECT_ID_PREVIEW", import.meta.env.VITE_BLOCKFROST_PROJECT_ID_PREVIEW);
    keep("VITE_CHAIN_BASE_MAINNET", import.meta.env.VITE_CHAIN_BASE_MAINNET);
    keep("VITE_CHAIN_BASE_PREPROD", import.meta.env.VITE_CHAIN_BASE_PREPROD);
    keep("VITE_CHAIN_BASE_PREVIEW", import.meta.env.VITE_CHAIN_BASE_PREVIEW);
    keep("VITE_KOIOS_BASE_MAINNET", import.meta.env.VITE_KOIOS_BASE_MAINNET);
    keep("VITE_KOIOS_BASE_PREPROD", import.meta.env.VITE_KOIOS_BASE_PREPROD);
    keep("VITE_KOIOS_BASE_PREVIEW", import.meta.env.VITE_KOIOS_BASE_PREVIEW);
  } catch {
    // `import.meta` is a syntax-level form; a bundler that left it unreplaced
    // throws here rather than at module load.
  }

  try {
    /**
     * Next (the web app). No `typeof process` guard, and that absence is the
     * whole point — an earlier version had one and it defeated the inlining it
     * was meant to protect.
     *
     * Next replaces the **text** `process.env.NEXT_PUBLIC_…` with a string
     * constant, so in a working build there is no `process` left to guard: the
     * nine reads below are nine literals. Wrapping them in
     * `typeof process !== "undefined"` therefore asks a question about an
     * identifier that no longer appears, gets `false` in the browser, and skips
     * nine values that were sitting right there. Measured in the real app: the
     * page went on reading the default source with the variables correctly set.
     *
     * Where the replacement did *not* happen — the extension's bundler — the
     * reference survives, `process` is genuinely undefined, and the throw lands
     * in this `catch`. That is the case the guard was for, and `catch` covers it
     * without lying about the other one.
     */
    keep("NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_MAINNET", process.env.NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_MAINNET);
    keep("NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREPROD", process.env.NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREPROD);
    keep("NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREVIEW", process.env.NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREVIEW);
    keep("NEXT_PUBLIC_CHAIN_BASE_MAINNET", process.env.NEXT_PUBLIC_CHAIN_BASE_MAINNET);
    keep("NEXT_PUBLIC_CHAIN_BASE_PREPROD", process.env.NEXT_PUBLIC_CHAIN_BASE_PREPROD);
    keep("NEXT_PUBLIC_CHAIN_BASE_PREVIEW", process.env.NEXT_PUBLIC_CHAIN_BASE_PREVIEW);
    keep("NEXT_PUBLIC_KOIOS_BASE_MAINNET", process.env.NEXT_PUBLIC_KOIOS_BASE_MAINNET);
    keep("NEXT_PUBLIC_KOIOS_BASE_PREPROD", process.env.NEXT_PUBLIC_KOIOS_BASE_PREPROD);
    keep("NEXT_PUBLIC_KOIOS_BASE_PREVIEW", process.env.NEXT_PUBLIC_KOIOS_BASE_PREVIEW);
  } catch {
    // No `process` in this bundle, or a shim whose `env` is empty. Both mean
    // "nothing was inlined", which is a normal build.
  }
  return out;
}
