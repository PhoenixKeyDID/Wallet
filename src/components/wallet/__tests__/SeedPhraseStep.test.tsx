// @vitest-environment happy-dom
/**
 * The screen that shows a new recovery phrase offers no way to put the phrase
 * on the clipboard.
 *
 * A "copy" button next to the words reads as "this is the safe way to keep
 * them" and sends the phrase to every program that watches the clipboard. The
 * screen's own warning says the opposite, so the two cannot coexist.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import i18next from "i18next";
import ts from "typescript";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";
import night from "../../../../locales/en/night.json";
import { SeedPhraseStep } from "../SeedPhraseStep";

// Located from this file, not process.cwd(): run from another checkout, the
// walk below would read that checkout's source and pass or fail on it.
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const PHRASE ="abandon ability able about above absent absorb abstract absurd abuse access accident";

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  defaultNS: "wallet",
  ns: ["wallet"],
  resources: { en: { wallet: en } },
  interpolation: { escapeValue: false },
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function shown(concealed: boolean) {
  return render(
    <I18nextProvider i18n={i18n}>
      <SeedPhraseStep
        phrase={PHRASE}
        concealed={concealed}
        onReveal={() => {}}
        onNext={() => {}}
        onCancel={() => {}}
      />
    </I18nextProvider>,
  );
}

describe("recovery phrase screen", () => {
  it("shows the words and exactly two controls: continue and cancel", () => {
    const { container, getAllByRole } = shown(false);
    expect(container.textContent).toContain("abandon");
    expect(container.textContent).toContain("accident");
    expect(getAllByRole("button").map((b) => b.textContent)).toEqual([
      en.local_words_next,
      en.local_cancel,
    ]);
  });

  it("writes nothing to the clipboard whichever control is pressed", () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { getAllByRole } = shown(false);
    for (const b of getAllByRole("button")) fireEvent.click(b);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("while concealed, shows no words and no copy control", () => {
    const { container, getAllByRole } = shown(true);
    expect(container.textContent).not.toContain("abandon");
    const labels = getAllByRole("button").map((b) => b.textContent);
    expect(labels).not.toContain("⧉");
    expect(labels).toHaveLength(3);
  });

  /**
   * An allow-list, not a deny-list: a phrase held in a variable called
   * `revealed` or `secret` matches no pattern of bad names, and the reveal
   * screen for an existing wallet holds it in exactly such a variable. So every
   * value handed to a copy button, or to a component that passes it on to one,
   * must be one of these — public identifiers — and a new one has to be added
   * here, in a diff someone reads.
   *
   * Keyed by file and component: `a.address` is an address where it is written
   * today, and anything a caller likes in a component added next to it.
   */
  const COPYABLE = new Set([
    "src/components/night/NightRedeem.tsx#NightRedeem: address",
    // `WalletTabs` copies the hash of a transaction it found in storage under
    // these two keys, so they count as handed to its copy button.
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: conn.changeAddress",
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: conn.networkId",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: account.network",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: changeAddrHex",
    // The port the panels below get the hash of a sent transaction back from,
    // and what they ask it with — not the hash, but what it is derived from.
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: port",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: port",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: changeAddress",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: network",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: port",
    "src/components/wallet/BalanceView.tsx#BalanceView: address",
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: receiveAddress",
    "src/components/wallet/HistoryPanel.tsx#HistoryPanel: e.txHash",
    "src/components/wallet/HistoryPanel.tsx#HistoryPanel: u.txHash",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: primaryAddress(account)",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: anchorName",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: custodyAddress",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: sessionDid",
    "src/components/wallet/ReceivePanel.tsx#AddressCard: address",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: derived.address",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: r.address",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: walletAddress",
    "src/components/wallet/ReviewOutput.tsx#ReviewOutput: address",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: o",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: txHash",
    // The mainnet gate in front of the send panel hands it its own props by
    // name: the port it asks through, the network, the change address and the
    // hash of a submit whose outcome is not known. None is a key or a phrase.
    "src/components/wallet/SendPanel.tsx#SendPanel: port",
    "src/components/wallet/SendPanel.tsx#SendPanel: network",
    "src/components/wallet/SendPanel.tsx#SendPanel: network reads what code outside the component keeps",
    "src/components/wallet/SendPanel.tsx#SendPanel: changeAddress",
    "src/components/wallet/SendPanel.tsx#SendPanel: uncertainHash",
    "src/components/wallet/UncertainSubmitNotice.tsx#UncertainSubmitNotice: txHash",
    "src/components/wallet/WalletHub.tsx#WalletHub: did",
    // The signed-in Phoenix account: a DID and the calls the page answers. It
    // releases a key the wallet asks for, which stays in the handler that asked.
    // It reaches the copy buttons only as a prop of the panel that holds them.
    "src/components/wallet/WalletHub.tsx#WalletHub: phoenixAccount",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: uncertainHash",
    // Also set by `rememberUncertain`, handed to the money panels as
    // `onUncertain`: they call it with the hash of a submit whose reply never came.
    "src/components/wallet/WalletTabs.tsx#WalletTabs: uncertainHash holds a value handed in where the test cannot see what with",
    // Handed to `writeLock`/`readLock`/`lockKey` beside that hash. The test
    // takes no type's word that a value cannot hold an object — an overload, an
    // array read through a wider alias or a typed pattern over `any` all make a
    // box look like a string — so every local a call is handed counts. These are
    // the network the wallet is on and the address it derives the lock key from.
    "src/components/wallet/WalletTabs.tsx#WalletTabs: changeAddress holds a value handed in where the test cannot see what with",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: network holds a value handed in where the test cannot see what with",
    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: a.address",
    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: wallet.stakeAddress",
    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: watched",
    // The popup layout. `layout="popup"` is a constant string, the name of a
    // layout: it picks which markup renders and is never a key, a phrase or a
    // password. It reaches the copy buttons only because `layout` is a prop
    // of the components that hold them (see FORWARDS).
    "extension/src/popup.tsx#App: \"popup\"",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: \"popup\"",
    // That layout name compared with a constant: true or false, telling the
    // receive screen whether to read the address as it opens.
    "src/components/wallet/WalletTabs.tsx#WalletTabs: layout === \"popup\"",
    // The sites the user let connect: a list of web origins and the call that
    // revokes one, read from the extension's session storage. An origin is a
    // site's address, never a key, a phrase or a password. It reaches the copy
    // buttons only because it is a prop of the panel that holds them.
    "extension/src/popup.tsx#App: connectedSites",
    "extension/src/popup.tsx#App: connectedSites reads what code outside the component keeps",
    // The look the user picked — "light", "dark" or "system" — and the call that
    // changes it. Same route as the sites above: a prop of the panel, no more.
    "extension/src/popup.tsx#App: appearance",
    "extension/src/popup.tsx#App: appearance reads what code outside the component keeps",
    // The tab the popup shows, derived from its own screen state — one of a
    // fixed set of screen names (`WalletTab`), or null for home/settings.
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: openTab",
    // Values read through code outside the component — a hook, a helper, a
    // store, the page. The test does not follow them there, so each stands
    // here on its own word: what that code hands back is an address, a hash,
    // a network, a DID or the port it is asked through, never the phrase.
    "src/components/night/NightRedeem.tsx#NightRedeem: address reads what code outside the component keeps",
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: conn.changeAddress reads what code outside the component keeps",
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: conn.networkId reads what code outside the component keeps",
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: port reads what code outside the component keeps",
    "src/components/wallet/Cip30Panel.tsx#Cip30Panel: receiveAddress reads what code outside the component keeps",
    "src/components/wallet/HistoryPanel.tsx#HistoryPanel: e.txHash reads what code outside the component keeps",
    "src/components/wallet/HistoryPanel.tsx#HistoryPanel: u.txHash reads what code outside the component keeps",
    // The same two as above, on their own word like the rest of this block:
    // a constant layout name and a screen name from the popup's own state.
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: \"popup\" reads what code outside the component keeps",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: openTab reads what code outside the component keeps",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: account.network reads what code outside the component keeps",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: changeAddrHex reads what code outside the component keeps",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: port reads what code outside the component keeps",
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: primaryAddress(account) reads what code outside the component keeps",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: anchorName reads what code outside the component keeps",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: custodyAddress reads what code outside the component keeps",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: sessionDid reads what code outside the component keeps",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: derived.address reads what code outside the component keeps",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: r.address reads what code outside the component keeps",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: walletAddress reads what code outside the component keeps",
    "src/components/wallet/ReviewOutput.tsx#ReviewOutput: address reads what code outside the component keeps",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: o reads what code outside the component keeps",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: txHash reads what code outside the component keeps",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: network reads what code outside the component keeps",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: uncertainHash reads what code outside the component keeps",
    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: a.address reads what code outside the component keeps",
    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: wallet.stakeAddress reads what code outside the component keeps",
    "src/components/wallet/WatchOnlyPanel.tsx#WatchOnlyPanel: watched reads what code outside the component keeps",
  ]);

  /**
   * Components whose copy button is handed something that comes from one of
   * their own props, and that prop. Not a list the test reads to find them —
   * it finds them in the code, then requires this list to match, so a new one
   * shows up in a diff rather than passing silently. What callers hand such a
   * prop is held to `COPYABLE` like a copy button's own value.
   */
  const FORWARDS = [
    "src/components/wallet/BalanceView.tsx#BalanceView: address",
    // These copy a hash the port answered with; it is set in state from the
    // answer, so it counts as derived from the port and what it was asked with.
    "src/components/wallet/HistoryPanel.tsx#HistoryPanel: network",
    "src/components/wallet/HistoryPanel.tsx#HistoryPanel: port",
    // The look the user picked and the call that changes it; never copied.
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: appearance",
    // The sites the user let connect (web origins) and the call that revokes
    // one; a prop of the panel beside the copy buttons, never copied by them.
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: connectedSites",
    // Which layout to render, and so which markup holds the address copy
    // button; it is a layout name, never a value a button copies.
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: layout",
    // The signed-in Phoenix account (a DID and the page's calls); never copied.
    "src/components/wallet/LocalWalletPanel.tsx#LocalWalletPanel: phoenixAccount",
    "src/components/wallet/PhoenixCustodyPanel.tsx#PhoenixCustodyPanel: did",
    "src/components/wallet/ReceivePanel.tsx#AddressCard: address",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: network",
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: port",
    // True or false: whether the address the button copies is read on opening.
    "src/components/wallet/ReceivePanel.tsx#ReceivePanel: showOnOpen",
    "src/components/wallet/ReviewOutput.tsx#ReviewOutput: output",
    "src/components/wallet/SendPanel.tsx#SendPanel: changeAddress",
    "src/components/wallet/SendPanel.tsx#SendPanel: network",
    "src/components/wallet/SendPanel.tsx#SendPanel: port",
    // Whether a submit runs at all, and so whether its hash is set, turns on it.
    "src/components/wallet/SendPanel.tsx#SendPanel: uncertainHash",
    // The same four, one step in: the mainnet gate (SendPanel) hands them to
    // the panel itself by name.
    "src/components/wallet/SendPanel.tsx#SendPanelInner: changeAddress",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: network",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: port",
    "src/components/wallet/SendPanel.tsx#SendPanelInner: uncertainHash",
    "src/components/wallet/UncertainSubmitNotice.tsx#UncertainSubmitNotice: txHash",
    "src/components/wallet/WalletHub.tsx#WalletHub: did",
    "src/components/wallet/WalletHub.tsx#WalletHub: phoenixAccount",
    // The stored hash it copies is looked up by these; more than strictly
    // flows, which can only make callers' values checked that need not be.
    "src/components/wallet/WalletTabs.tsx#WalletTabs: changeAddress",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: network",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: networkId",
    // The popup's layout name and the tab it has open: they choose which panel
    // renders (and so which copy button exists), and carry nothing a button copies.
    "src/components/wallet/WalletTabs.tsx#WalletTabs: layout",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: openTab",
    "src/components/wallet/WalletTabs.tsx#WalletTabs: port",
  ];

  const COPY_BTN_FILE = "src/components/CopyBtn.tsx";
  const LOCALES: Record<string, Record<string, unknown> | undefined> = { wallet: en, night };

  /**
   * Shipped source, parsed, keyed by repo-relative path. Parsed rather than
   * matched as text: a hand-made comment stripper reads `accept="image/*"` as
   * the start of a comment and swallows the code after it, and `[^>]*` stops
   * at the first `=>` inside a tag.
   */
  /**
   * Types of the shipped source, for one question only: can a value hold
   * anything? A string handed to a call cannot be written into; an object can.
   */
  let checker: ts.TypeChecker | undefined;
  const shipped = () => {
    const paths: string[] = [];
    const walk = (dir: string) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name !== "__tests__" && ent.name !== "node_modules") walk(p);
        } else if (/\.[cm]?[jt]sx?$/.test(ent.name) && !/\.d\.[cm]?ts$/.test(ent.name)) paths.push(p);
      }
    };
    walk(join(REPO, "src"));
    walk(join(REPO, "extension/src"));
    // The popup reads the connected-site grants through the worker's module.
    walk(join(REPO, "extension/background"));
    const config = ts.getParsedCommandLineOfConfigFile(join(REPO, "tsconfig.json"), {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      },
    });
    if (!config) throw new Error("tsconfig.json did not parse");
    const program = ts.createProgram(paths, { ...config.options, allowJs: true, noEmit: true });
    checker = program.getTypeChecker();
    const out = new Map<string, ts.SourceFile>();
    for (const p of paths) {
      const sf = program.getSourceFile(p);
      if (!sf) throw new Error(`${p} is not in the program`);
      out.set(relative(REPO, p).split(sep).join("/"), sf);
    }
    return out;
  };
  /** A value of a type no write can go into: a string, a number, a literal of one, or a union of them. */
  const plainType = (t: ts.Type) => {
    const flat = (t.isUnion() ? t.types : [t]) as ts.Type[];
    const plain =
      ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike |
      ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void | ts.TypeFlags.Never;
    return flat.every((u) => (u.flags & plain) !== 0);
  };
  /**
   * A name read by its declared type, not the type narrowed at this spot: a
   * hand-written `x is string` can narrow an object to a string.
   */
  const primitive = (e: ts.Node) => {
    if (!checker) throw new Error("types asked for before the source was read");
    const sym = ts.isIdentifier(e) ? checker.getSymbolAtLocation(e) : undefined;
    const decl = sym?.valueDeclaration;
    if (
      sym &&
      decl &&
      (ts.isVariableDeclaration(decl) || ts.isParameter(decl) || ts.isBindingElement(decl)) &&
      !ts.isShorthandPropertyAssignment(e.parent)
    )
      return plainType(checker.getTypeOfSymbolAtLocation(sym, decl));
    return plainType(checker.getTypeAtLocation(e));
  };

  const each = (sf: ts.SourceFile, f: (n: ts.Node) => void) => {
    const go = (n: ts.Node) => {
      f(n);
      ts.forEachChild(n, go);
    };
    go(sf);
  };

  const at = (sf: ts.SourceFile, n: ts.Node) =>
    sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  type Owner = { name: string; fn?: ts.SignatureDeclaration & { body?: ts.Node } };

  /** The top-level declaration a node sits in — the component, for JSX. */
  const owner = (n: ts.Node): Owner => {
    let s = n;
    while (s.parent && !ts.isSourceFile(s.parent)) s = s.parent;
    const fnOf = (e: ts.Node | undefined): Owner["fn"] => {
      // Through any depth of wrapping: `memo(forwardRef((props, ref) => …))`.
      while (e && (ts.isCallExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e))) {
        e = ts.isCallExpression(e)
          ? e.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a) || ts.isCallExpression(a))
          : e.expression;
      }
      return e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) ? e : undefined;
    };
    if (ts.isFunctionDeclaration(s)) return { name: s.name?.text ?? "default", fn: s };
    if (ts.isClassDeclaration(s)) return { name: s.name?.text ?? "default" };
    if (ts.isExportAssignment(s)) return { name: "default", fn: fnOf(s.expression) };
    if (ts.isVariableStatement(s)) {
      const d = s.declarationList.declarations.find((d) => d.pos <= n.pos && n.end <= d.end);
      if (d) return { name: d.name.getText(), fn: fnOf(d.initializer) };
    }
    return { name: "<module>" };
  };

  /** Taint of a value handed in from somewhere the test cannot follow. */
  const UNSEEN = "<unseen>";
  /** Not a name: the key under which a component's taint keeps what it put where the page keeps state. */
  const WORLD = "<world>";
  /** Not a name: the key under which it keeps what it put on the page — what only the page's own globals read back. */
  const DOM = "<dom>";
  /**
   * Taint of a value read from where any other component may have put one —
   * a store, the page, a context, what a helper outside the component returns.
   * No prop it was made from can vouch for it.
   */
  const KEPT = "<kept>";
  /** Not a prop: what marks a value as a function declared in the component, so a call it decides can be followed in. */
  const FN = "<fn:";
  /** The language's own namespaces and constructors: calling them keeps nothing in them. */
  const LANGUAGE =
    /^(Object|JSON|Math|Number|String|Boolean|Array|Date|Intl|Promise|Symbol|BigInt|Error|TypeError|RangeError|Reflect|console|Set|Map|WeakMap|WeakSet|RegExp|Uint8Array|ArrayBuffer|DataView|TextEncoder|TextDecoder|Proxy|NaN|Infinity)$/;
  /**
   * For one component: every name in its body that holds something from its
   * props, mapped to the props it came from. A destructured prop, a name
   * assigned from one by any assignment (`const sessionDid = did?.trim()`,
   * `s += did`, `[s] = [did]`), a name a call handed one may keep it in
   * (`kept.push(did)`, `Object.assign(box, { did })`), a nested `function`
   * returning one, the parameters of a nested function called with one (handed
   * to a call that is handed one, `rows.map((r) => …)`; a prop or child of an
   * element handed one; or called by name with one), the variable of a
   * `for…of` / `for…in` over one, and state whose setter is called with one,
   * passed by reference to such a call, or handed as a JSX prop (then it holds
   * what that element is handed). In a component with props, a setter or the
   * parameters of a nested function that go anywhere else are `UNSEEN`. `*` is
   * the whole props object. A function's own parameters shadow outer names.
   */
  const fromProps = (fn: NonNullable<Owner["fn"]>) => {
    const taint = new Map<string, Set<string>>();
    const add = (name: string, props: Iterable<string>) => {
      const s = taint.get(name) ?? new Set<string>();
      const before = s.size;
      for (const p of props) s.add(p);
      taint.set(name, s);
      return s.size !== before;
    };
    const bind = (b: ts.BindingName, props: Set<string>): boolean => {
      if (ts.isIdentifier(b)) return add(b.text, props);
      let changed = false;
      for (const el of b.elements) {
        if (ts.isOmittedExpression(el)) continue;
        // `{ address } = props` takes exactly the prop it names.
        const key = el.propertyName ?? (ts.isIdentifier(el.name) ? el.name : undefined);
        const narrowed =
          ts.isObjectBindingPattern(b) && props.has("*") && key && !el.dotDotDotToken
            ? new Set([key.getText(), ...[...props].filter((p) => p !== "*")])
            : new Set(props);
        // `const { [secret]: v } = o`: which value `v` gets is chosen by the key.
        if (el.propertyName && ts.isComputedPropertyName(el.propertyName)) for (const p of of(el.propertyName.expression)) narrowed.add(p);
        changed = bind(el.name, narrowed) || changed;
      }
      return changed;
    };
    for (const p of fn.parameters) bind(p.name, new Set(["*"]));
    /** Every name a binding pattern declares. */
    const names = (b: ts.BindingName): string[] =>
      ts.isIdentifier(b) ? [b.text] : b.elements.flatMap((el) => (ts.isOmittedExpression(el) ? [] : names(el.name)));
    /** `useState`, `React.useState`, `React["useState"]` and the same for `useReducer`. */
    const isStateHook = (e: ts.Expression) =>
      (ts.isIdentifier(e) && /^use(State|Reducer)$/.test(e.text)) ||
      (ts.isPropertyAccessExpression(e) && /^use(State|Reducer)$/.test(e.name.text)) ||
      (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression) && /^use(State|Reducer)$/.test(e.argumentExpression.text));
    /** The one shape whose setter is followed: `const [state, setState] = useState(…)`. */
    const statePair = (call: ts.CallExpression) => {
      const d = call.parent;
      if (!ts.isVariableDeclaration(d) || d.initializer !== call || !ts.isArrayBindingPattern(d.name)) return false;
      const els = d.name.elements;
      return (
        els.length <= 2 &&
        els.every((el) => ts.isOmittedExpression(el) || !el.dotDotDotToken) &&
        (els.length < 2 || (ts.isBindingElement(els[1]) && ts.isIdentifier(els[1].name)))
      );
    };
    // Inside a function, its own parameters are not the names outside it of the
    // same spelling: `(a) => a.toFixed()` holds nothing until it is called.
    // What was kept somewhere no name records — a field of what a local function
    // returns, `this` — may be anything the component reads: every value holds it.
    // What the page itself keeps — storage, the DOM, any global — is one store:
    // anything handed to it may come back through any global name.
    // `sessionStorage.setItem("k", secret)`, `<span data-k={secret} />`, then
    // `sessionStorage.getItem("k")` or `document.getElementById(…).dataset.k`.
    // A module-level `const cache = new Map()` or an import is the same store.
    const outsideOf = new Map<ts.Identifier, boolean>();
    /** A name declared outside the component, not a label or `undefined`. */
    const outside = (id: ts.Identifier) => {
      let r = outsideOf.get(id);
      if (r === undefined) {
        let s = checker!.getSymbolAtLocation(id);
        if (s && s.flags & ts.SymbolFlags.Alias) s = checker!.getAliasedSymbol(s);
        const file = fn.getSourceFile();
        r =
          !!s &&
          id.text !== "undefined" &&
          !(s.declarations ?? []).some((d) => d.getSourceFile() === file && d.pos >= fn.pos && d.end <= fn.end);
        outsideOf.set(id, r);
      }
      return r;
    };
    /**
     * Such a name that can hold a value — a variable, not a function, class or
     * type; not one of the language's own namespaces and constructors
     * (`Object.keys(o)` keeps nothing in `Object`), and not a constant whose
     * type is one literal (`const ALPHABET = "ab"` holds nothing else); and
     * not a variable whose value is a function or a constructor
     * (`export const useTranslation = …`, `Buffer`) — what such a function keeps
     * in its own module is not followed here, as with a function declaration.
     */
    const store = (id: ts.Identifier) => {
      if (!outside(id)) return false;
      let s = checker!.getSymbolAtLocation(id)!;
      if (s.flags & ts.SymbolFlags.Alias) s = checker!.getAliasedSymbol(s);
      const ds = s.declarations ?? [];
      if (!ds.length) return true;
      if (!(s.flags & ts.SymbolFlags.Variable)) return false;
      if (LANGUAGE.test(id.text) && ds.every((d) => d.getSourceFile().hasNoDefaultLib)) return false;
      const type = checker!.getTypeOfSymbol(s);
      if (type.getCallSignatures().length || type.getConstructSignatures().length) return false;
      return !(type.flags & (ts.TypeFlags.Literal | ts.TypeFlags.BooleanLiteral));
    };
    /**
     * One of the language's own names. Calling a function on it keeps nothing
     * there, but it is still an object: `Reflect.set(Math, "k", secret)` or
     * `Math.k = secret` keeps the value where `Reflect.get(Math, "k")` reads it.
     */
    const language = (id: ts.Identifier) => LANGUAGE.test(id.text) && outside(id);
    /**
     * A function, class or module of the shipped code declared outside the
     * component — a helper at module level or an import, not the language's or
     * a package's. What it keeps between calls (`let box; const keep = (v) =>
     * (box = v)`) or hands back (`const ss = () => sessionStorage`) is not
     * followed into it: a call to one keeps what it is handed, and what it
     * returns is kept.
     */
    const project = (id: ts.Identifier) => {
      if (!outside(id) || store(id)) return false;
      let s = checker!.getSymbolAtLocation(id)!;
      if (s.flags & ts.SymbolFlags.Alias) s = checker!.getAliasedSymbol(s);
      const ds = s.declarations ?? [];
      return ds.length > 0 && ds.every((d) => !d.getSourceFile().hasNoDefaultLib && !d.getSourceFile().fileName.includes("/node_modules/"));
    };
    /** Whether `e` is, or is read off, what a call to such a function returns: `ss()`, `ss().getItem`. */
    const fromProject = (x: ts.Expression): boolean => {
      const e = bare(x);
      if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
        const c = bare(e.expression);
        return (ts.isIdentifier(c) && project(c)) || fromProject(c);
      }
      if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return fromProject(e.expression);
      return false;
    };
    /**
     * A global of the page itself — `document`, `window`, `globalThis` — rather
     * than of a module: what is rendered may be read back through it, as may
     * anything kept in any store. A module's own `const LINKS = { … }` reads
     * back only what was kept in a store, not what the component shows.
     */
    const page = (id: ts.Identifier, seen = new Set<ts.Symbol>()): boolean => {
      if (!store(id)) return false;
      let s = checker!.getSymbolAtLocation(id)!;
      if (s.flags & ts.SymbolFlags.Alias) s = checker!.getAliasedSymbol(s);
      if ((s.declarations ?? []).every((d) => d.getSourceFile().hasNoDefaultLib)) return true;
      // `const doc = globalThis.document` at module level: the page under another name.
      if (seen.has(s)) return false;
      seen.add(s);
      return sources(s).some((x) => roots(x).ids.some((r) => page(r, seen)));
    };
    /** Every value a name is given: its initializer and the right of each `name = …` in its file. */
    const assignsIn = new Map<ts.SourceFile, ts.BinaryExpression[]>();
    const sourcesOf = new Map<ts.Symbol, ts.Expression[]>();
    const sources = (s: ts.Symbol): ts.Expression[] => {
      let r = sourcesOf.get(s);
      if (r) return r;
      r = [];
      sourcesOf.set(s, r);
      for (const d of s.declarations ?? []) {
        let v: ts.Node = d;
        while (ts.isBindingElement(v) || ts.isObjectBindingPattern(v) || ts.isArrayBindingPattern(v)) v = v.parent;
        if (ts.isVariableDeclaration(v) && v.initializer) r.push(v.initializer);
        const file = d.getSourceFile();
        let all = assignsIn.get(file);
        if (!all) {
          const found: ts.BinaryExpression[] = [];
          const scan = (n: ts.Node) => {
            if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(bare(n.left))) found.push(n);
            ts.forEachChild(n, scan);
          };
          scan(file);
          assignsIn.set(file, (all = found));
        }
        for (const a of all) if (checker!.getSymbolAtLocation(bare(a.left)) === s) r.push(a.right);
      }
      return r;
    };
    /**
     * What a write in `fn` may reach: the root of an assignment's left, of
     * `++`/`--` and `delete`, of an argument, and of the object a call with
     * arguments is made on (`table.set(c, f)`, `Object.assign(table, …)`).
     */
    let touched: Set<ts.Symbol> | undefined;
    const touches = () => {
      if (touched) return touched;
      const t = (touched = new Set<ts.Symbol>());
      const touch = (e: ts.Expression) => {
        for (const id of roots(e).ids) {
          const s = checker!.getSymbolAtLocation(id);
          if (s) t.add(s);
        }
      };
      const K = ts.SyntaxKind;
      const go = (n: ts.Node) => {
        if (ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment) touch(n.left);
        else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken))
          touch(n.operand);
        else if (ts.isDeleteExpression(n)) touch(n.expression);
        else if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
          for (const a of n.arguments ?? []) touch(a);
          const c = bare(n.expression);
          if ((ts.isPropertyAccessExpression(c) || ts.isElementAccessExpression(c)) && n.arguments?.length) touch(c.expression);
        }
        ts.forEachChild(n, go);
      };
      if (fn.body) go(fn.body);
      return t;
    };
    /**
     * A name bound by `fn`'s own parameters — a prop, or what the caller handed
     * in — that `fn` neither defaults nor writes: a parameter given a default
     * (`table = {}`) or written (`table[ch] = () => …`) may hold the
     * component's own functions.
     */
    const given = (id: ts.Identifier) => {
      const s = checker!.getSymbolAtLocation(id);
      if (!s || touches().has(s)) return false;
      return (s.declarations ?? []).some((d) => {
        for (let p: ts.Node | undefined = d; p && p !== fn; p = p.parent) {
          if ((ts.isBindingElement(p) || ts.isParameter(p)) && p.initializer) return false;
          if (ts.isParameter(p) && p.parent === fn) return true;
        }
        return false;
      });
    };
    /**
     * A store, or a name given one (`const s = window.sessionStorage`): writing
     * into it keeps the value for any other code. `lang` counts the language's
     * own names, which keep what is set on them but not what a call is handed.
     */
    const holder = (id: ts.Identifier, lang: boolean, seen = new Set<ts.Symbol>()): boolean => {
      if (store(id) || project(id) || (lang && language(id))) return true;
      const s = checker!.getSymbolAtLocation(id);
      if (!s || seen.has(s)) return false;
      seen.add(s);
      return sources(s).some((x) => roots(x).ids.some((r) => holder(r, lang, seen)));
    };
    /** Whether what `e` evaluates to may be a store, so that writing into it keeps the value for any other code. */
    const held = (e: ts.Expression) => roots(e).ids.some((id) => holder(id, true));
    /** A call made through one of the language's names: `Reflect.set(…)`, `Object.defineProperty(…)`. */
    const byLanguage = (call: ts.CallExpression | ts.NewExpression) => roots(bare(call.expression)).ids.some(language);
    const poisoned = new Set<string>();
    const poison = (t: Iterable<string>) => {
      const before = poisoned.size;
      for (const p of t) poisoned.add(p);
      return poisoned.size !== before;
    };
    /** The function each `FN` label marks. */
    const fns = new Map<string, ts.Node>();
    const of = (e: ts.Node): Set<string> => {
      const out = new Set<string>(poisoned);
      const go = (n: ts.Node, shadow: ReadonlySet<string>) => {
        if (ts.isFunctionLike(n) && n !== fn) {
          out.add(FN + n.pos);
          fns.set(FN + n.pos, n);
        }
        if (ts.isFunctionLike(n) && n !== fn && n.parameters.length) {
          const inner = new Set(shadow);
          for (const p of n.parameters) for (const x of names(p.name)) inner.add(x);
          shadow = inner;
        }
        const tainted = (x: string) => (shadow.has(x) ? undefined : taint.get(x));
        if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && tainted(n.expression.text)?.has("*")) {
          out.add(n.name.text);
          for (const p of tainted(n.expression.text)!) if (p !== "*") out.add(p);
          return;
        }
        // State any other way than `[state, setState]` — `const st = useState(…)`,
        // `{ 0: s, 1: set }` — has a setter the test cannot follow: the state
        // holds `UNSEEN`. The hook handed on or renamed fails the clipboard test.
        if (ts.isCallExpression(n) && isStateHook(n.expression) && !statePair(n)) for (const x of setterUnseen()) out.add(x);
        // `useContext(Ctx)`, `use(Ctx)`: whatever any provider above was handed.
        if (ts.isCallExpression(n) && /(^|\.)(useContext|use)$/.test(bare(n.expression).getText())) out.add(KEPT);
        if (ts.isPropertyAccessExpression(n)) return go(n.expression, shadow);
        // `{ [secret]: true }`: a key is a value the object holds.
        if (ts.isPropertyAssignment(n)) {
          if (ts.isComputedPropertyName(n.name)) go(n.name.expression, shadow);
          return go(n.initializer, shadow);
        }
        // A tag or an attribute name is not a value; what is handed to it is.
        if (ts.isJsxAttribute(n)) {
          if (n.initializer) go(n.initializer, shadow);
          return;
        }
        if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) return go(n.attributes, shadow);
        if (ts.isJsxClosingElement(n) || ts.isTypeNode(n)) return;
        if (ts.isIdentifier(n)) {
          for (const p of tainted(n.text) ?? []) out.add(p);
          if (!shadow.has(n.text) && (store(n) || language(n) || project(n))) for (const p of taint.get(WORLD) ?? []) out.add(p);
          if (!shadow.has(n.text) && (store(n) || project(n) || page(n))) out.add(KEPT);
          if (!shadow.has(n.text) && page(n)) for (const p of taint.get(DOM) ?? []) out.add(p);
          // `parseInt.leak`, `Reflect.get(parseInt, "leak")`: a function outside the
          // component is an object too, and what was set on it reads back.
          const up = n.parent;
          const member = (ts.isPropertyAccessExpression(up) || ts.isElementAccessExpression(up)) && up.expression === n;
          const asked = ts.isCallExpression(up) && up.arguments.includes(n) && byLanguage(up);
          if (!shadow.has(n.text) && outside(n) && !store(n) && ((member && !(ts.isCallExpression(up.parent) && up.parent.expression === up)) || asked))
            for (const p of [...(taint.get(WORLD) ?? []), KEPT]) out.add(p);
        }
        ts.forEachChild(n, (c) => go(c, shadow));
      };
      go(e, new Set());
      return out;
    };
    // `const [shown, setShown] = useState(…)`: what the setter is handed is shown.
    const setters = new Map<string, ts.BindingName>();
    const findSetters = (n: ts.Node) => {
      if (ts.isCallExpression(n) && isStateHook(n.expression) && statePair(n)) {
        const [state, setter] = (n.parent as ts.VariableDeclaration & { name: ts.ArrayBindingPattern }).name.elements;
        if (state && setter && ts.isBindingElement(state) && ts.isBindingElement(setter) && ts.isIdentifier(setter.name))
          setters.set(setter.name.text, state.name);
      }
      ts.forEachChild(n, findSetters);
    };
    if (fn.body) findSetters(fn.body);
    /** What a call hands a function given to it: the object it is called on and its other arguments. */
    const handedBy = (call: ts.CallExpression, skip: ts.Node) => {
      const t = new Set<string>();
      if (ts.isPropertyAccessExpression(call.expression)) for (const p of of(call.expression.expression)) t.add(p);
      for (const a of call.arguments) if (a !== skip) for (const p of of(a)) t.add(p);
      for (const p of decides(call)) t.add(p);
      return t;
    };
    /** Names declared in the component — not `Object`, `JSON`, `console` or an import. */
    const locals = new Set<string>();
    const declared = (m: ts.Node) => {
      if (ts.isVariableDeclaration(m) || ts.isParameter(m)) for (const x of names(m.name)) locals.add(x);
      if ((ts.isFunctionDeclaration(m) || ts.isClassDeclaration(m)) && m !== fn && m.name) locals.add(m.name.text);
      ts.forEachChild(m, declared);
    };
    declared(fn);
    /** An expression without the parentheses and type wrappers around it. */
    const bare = (e: ts.Expression): ts.Expression =>
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isTypeAssertionExpression(e)
        ? bare(e.expression)
        : e;
    /**
     * The objects an expression may evaluate to: the names it may be (`a ?? b`,
     * `c ? a : b`, `(0, a)`, `a.b[0]`, what `Object.assign(a, …)` or `a.m()`
     * returns), and the parts whose object no name records — what a local
     * function returns, `this`, an element.
     */
    const roots = (e0: ts.Expression) => {
      const ids: ts.Identifier[] = [];
      const opaque: ts.Expression[] = [];
      const K = ts.SyntaxKind;
      const go = (x: ts.Expression): void => {
        const e = bare(x);
        if (ts.isIdentifier(e)) ids.push(e);
        else if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isSpreadElement(e) || ts.isAwaitExpression(e))
          go(e.expression);
        else if (ts.isConditionalExpression(e)) (go(e.whenTrue), go(e.whenFalse));
        else if (ts.isBinaryExpression(e)) {
          const k = e.operatorToken.kind;
          if (k === K.AmpersandAmpersandToken || k === K.BarBarToken || k === K.QuestionQuestionToken) (go(e.left), go(e.right));
          else if (k === K.CommaToken || (k >= K.FirstAssignment && k <= K.LastAssignment)) go(e.right);
        } else if (ts.isArrayLiteralExpression(e)) for (const el of e.elements) go(el);
        else if (ts.isObjectLiteralExpression(e))
          for (const p of e.properties) {
            if (ts.isPropertyAssignment(p)) go(p.initializer);
            else if (ts.isShorthandPropertyAssignment(p)) ids.push(p.name);
            else if (ts.isSpreadAssignment(p)) go(p.expression);
            else opaque.push(e);
          }
        else if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
          // A call may return its receiver or any argument; what a local
          // function returns is whatever it closes over.
          const callee = bare(e.expression);
          if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) go(callee.expression);
          else if (!ts.isIdentifier(callee) || locals.has(callee.text)) opaque.push(e);
          for (const a of e.arguments ?? []) go(a);
        } else if (
          !(
            ts.isLiteralExpression(e) ||
            ts.isTemplateExpression(e) ||
            ts.isPrefixUnaryExpression(e) ||
            ts.isPostfixUnaryExpression(e) ||
            ts.isTypeOfExpression(e) ||
            ts.isVoidExpression(e) ||
            ts.isDeleteExpression(e) ||
            ts.isFunctionLike(e) ||
            ts.isClassExpression(e) ||
            e.kind === K.TrueKeyword ||
            e.kind === K.FalseKeyword ||
            e.kind === K.NullKeyword ||
            e.kind === K.OmittedExpression
          )
        )
          opaque.push(e);
      };
      go(e0);
      return { ids, opaque };
    };
    /** An element or a value of no checked type: what is kept in it cannot be told from what it shows. */
    const blind = (e: ts.Node) => {
      const t = checker!.getTypeAtLocation(e);
      return (t.flags & ts.TypeFlags.Any) !== 0 || /\b(Element|ReactElement|ReactNode|ReactPortal)\b/.test(checker!.typeToString(t));
    };
    /** Whether an expression reads a local that can hold an object, or `this`. */
    const reaches = (o: ts.Node) => {
      let hit = false;
      const go = (m: ts.Node) => {
        if (hit) return;
        if (m.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(m) && locals.has(m.text))) hit = true;
        else ts.forEachChild(m, go);
      };
      go(o);
      return hit;
    };
    /**
     * `t` may now be kept in what `e` evaluates to. As the object of a write
     * (`e.v = …`) every name it may be holds it; as an argument or receiver of a
     * call, the locals among them that can hold an object. Where the object has
     * no name, or is an element, every value of the component holds it.
     */
    const into = (e: ts.Expression, t: Set<string>, write: boolean): boolean => {
      const { ids, opaque } = roots(e);
      let changed = false;
      for (const id of ids) {
        if (!write && !locals.has(id.text)) continue;
        changed = (blind(id) ? poison(t) : add(id.text, t)) || changed;
      }
      if (opaque.some((o) => (write || reaches(o)))) changed = poison(t) || changed;
      return changed;
    };
    /** The left of any assignment: a name, a member of one, or a pattern of them, defaults included. */
    const target = (x: ts.Expression, t: Set<string>): boolean => {
      const e = bare(x);
      // `sessionStorage.k = secret`, `document.title = secret`, `Math.k = secret`:
      // kept where any other global name may read it.
      // `parseInt.leak = secret` too: a function outside the component is an object.
      const world = (o: ts.Expression, k: Set<string>) => (held(o) || roots(o).ids.some(outside)) && k.size > 0 && add(WORLD, k);
      if (ts.isIdentifier(e)) return [world(e, t), add(e.text, t)].some(Boolean);
      if (ts.isPropertyAccessExpression(e)) return [world(e.expression, t), into(e.expression, t, true)].some(Boolean);
      // `keys[secret] = true`: the key is kept as much as the value is.
      if (ts.isElementAccessExpression(e)) {
        const k = new Set([...t, ...of(e.argumentExpression)]);
        return [world(e.expression, k), into(e.expression, k, true)].some(Boolean);
      }
      if (ts.isSpreadElement(e)) return target(e.expression, t);
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const d = of(e.right);
        return target(e.left, t) || (d.size > 0 && target(e.left, d));
      }
      let changed = false;
      if (ts.isArrayLiteralExpression(e)) for (const el of e.elements) changed = target(el, t) || changed;
      else if (ts.isObjectLiteralExpression(e))
        for (const p of e.properties) {
          if (ts.isPropertyAssignment(p))
            changed = target(p.initializer, ts.isComputedPropertyName(p.name) ? new Set([...t, ...of(p.name.expression)]) : t) || changed;
          else if (ts.isShorthandPropertyAssignment(p)) changed = add(p.name.text, t) || changed;
          else if (ts.isSpreadAssignment(p)) changed = target(p.expression, t) || changed;
        }
      else changed = poison(t);
      return changed;
    };
    /** `{…}` as a JSX prop or child: what the element it sits in is handed. */
    const inElement = (x: ts.JsxExpression) => {
      const el = ts.isJsxAttribute(x.parent) ? x.parent.parent.parent : x.parent;
      return valueAt(ts.isJsxOpeningElement(el) ? el.parent : el);
    };
    /**
     * The props a component takes, when its one parameter names each of them —
     * an object pattern with no `...rest` and no computed key
     * (`{ layout = "page" }`). The props object itself is then out of reach
     * (`arguments` is refused in shipped code by the clipboard test), so all a
     * caller hands in is those props. Undefined for any other shape.
     */
    const namedProps = ((): string[] | undefined => {
      if (fn.parameters.length !== 1) return undefined;
      const [p] = fn.parameters;
      if (p.dotDotDotToken || !ts.isObjectBindingPattern(p.name)) return undefined;
      const out: string[] = [];
      for (const el of p.name.elements) {
        if (el.dotDotDotToken) return undefined;
        const key = el.propertyName ?? el.name;
        if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return undefined;
        out.push(key.text);
      }
      return out;
    })();
    /**
     * What a value handed in out of the test's sight may hold. Without props,
     * nothing of the caller's. With props named one by one, any of them: each
     * is then followed out like any other, and every caller's value for it is
     * held to COPYABLE — a narrower answer than `UNSEEN`, not a laxer one.
     * Otherwise `UNSEEN`.
     */
    const unseen = () => new Set<string>(namedProps ?? (fn.parameters.length ? [UNSEEN] : []));
    /**
     * What a state may hold once its setter is out of the test's sight. Not
     * narrowed to the named props: a setter handed away can be called by
     * whatever code ends up holding it, with that code's own values, so with
     * any props at all it holds `UNSEEN`.
     */
    const setterUnseen = () => new Set<string>(fn.parameters.length ? [UNSEEN] : []);
    /** What one use of a function, the function itself or a name for it, calls it with. */
    const callsWith = (use: ts.Node): Set<string> => {
      const p = use.parent;
      if (ts.isCallExpression(p) && p.expression === use) {
        const t = new Set<string>();
        for (const a of p.arguments) for (const x of of(a)) t.add(x);
        for (const x of decides(p)) t.add(x);
        return t;
      }
      if (ts.isCallExpression(p) && p.arguments.includes(use as ts.Expression)) {
        // `useCallback(f, deps)` hands `f` back to be called by whoever gets the name.
        if (/(^|\.)useCallback$/.test(p.expression.getText()) && ts.isVariableDeclaration(p.parent)) return byName(p.parent);
        return handedBy(p, use);
      }
      if (ts.isJsxExpression(p)) return inElement(p);
      if (ts.isParenthesizedExpression(p)) return callsWith(p);
      return unseen();
    };
    /** Every use of the name a function is bound to; none at all leaves it uncalled. */
    const byName = (d: ts.VariableDeclaration | ts.FunctionDeclaration): Set<string> => {
      if (!d.name || !ts.isIdentifier(d.name)) return unseen();
      const name = d.name.text;
      const t = new Set<string>();
      const look = (m: ts.Node) => {
        if (ts.isIdentifier(m) && m.text === name && m !== d.name) for (const x of callsWith(m)) t.add(x);
        ts.forEachChild(m, look);
      };
      if (fn.body) look(fn.body);
      return t;
    };
    /**
     * What a function declared inside the component is called with, from where
     * it goes: a call it is handed to (`rows.map(cb)`), the element it is a prop
     * or child of (`onDone={(v) => setShown(v)}` gets what that element gets),
     * or every use of the name it is bound to. Anywhere else, a component with
     * props could be handing it anything: `UNSEEN`.
     */
    const calledWith = (f: ts.SignatureDeclaration): Set<string> => {
      if (ts.isFunctionDeclaration(f)) return byName(f);
      if (ts.isVariableDeclaration(f.parent) && f.parent.initializer === f) return byName(f.parent);
      return callsWith(f);
    };
    // Whether a line runs at all says something about what decided it:
    // `for (const c of ALPHABET) if (secret[i] === c) out += c` copies the
    // phrase without assigning any of it. What is written under an `if`,
    // `switch`, loop, `?:`, `&&`, `||`, `??` or in a `catch` also holds what
    // chose that branch; and a `break`, `continue`, `return` or `throw` under
    // such a choice decides everything that runs only if it did not jump.
    const jumps = new Map<ts.Node, Set<string>>();
    const K = ts.SyntaxKind;
    const SHORT = new Set([
      K.AmpersandAmpersandToken,
      K.BarBarToken,
      K.QuestionQuestionToken,
      K.AmpersandAmpersandEqualsToken,
      K.BarBarEqualsToken,
      K.QuestionQuestionEqualsToken,
    ]);
    /** What decides whether `n` runs. */
    const decides = (n: ts.Node): Set<string> => {
      const t = new Set<string>();
      const put = (s: Iterable<string>) => {
        for (const p of s) t.add(p);
      };
      for (let x = n; ; x = x.parent) {
        put(jumps.get(x) ?? []);
        if (x === fn || !x.parent) break;
        const p = x.parent;
        if (ts.isIfStatement(p) && x !== p.expression) put(of(p.expression));
        else if ((ts.isWhileStatement(p) || ts.isDoStatement(p)) && x === p.statement) put(of(p.expression));
        else if (ts.isForStatement(p) && x !== p.initializer && p.condition) put(of(p.condition));
        else if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && x === p.statement) put(of(p.expression));
        else if (ts.isSwitchStatement(p) && x === p.caseBlock) {
          put(of(p.expression));
          for (const c of p.caseBlock.clauses) if (ts.isCaseClause(c)) put(of(c.expression));
        } else if (ts.isConditionalExpression(p) && x !== p.condition) put(of(p.condition));
        else if (ts.isBinaryExpression(p) && x === p.right && SHORT.has(p.operatorToken.kind)) put(of(p.left));
        else if (ts.isTryStatement(p) && x !== p.tryBlock) put(of(p.tryBlock));
        const q = p as ts.Node;
        // `try { A.repeat(secret[i] === c ? 1 : -1); out += c } catch {}`: any
        // statement before it in a `try` may throw, and decide that it runs.
        if (ts.isBlock(q) && caught(q)) {
          for (const s of q.statements) if (s.end <= x.pos) put(of(s));
        }
        // `(secret[i] === c ? A : undefined)?.charAt((out += c, 0))`: what an
        // optional chain hands on runs only if what it is read off is there.
        else if ((ts.isCallExpression(q) || ts.isElementAccessExpression(q)) && x !== q.expression && ts.isOptionalChain(q)) put(of(q.expression));
        // `(x = (out += c)) => x` called with `undefined` or not; `const { z = (out
        // += c) } = …`; `({ z = (out += c) } = …)`: a default runs only if what
        // it defaults is missing.
        else if (ts.isParameter(q) && x === q.initializer) put(defaulted(q));
        else if (ts.isBindingElement(q) && x === q.initializer) put(boundFrom(q));
        else if (ts.isShorthandPropertyAssignment(q) && x === q.objectAssignmentInitializer) put(assignedFrom(q));
        else if (
          ts.isBinaryExpression(q) &&
          q.operatorToken.kind === K.EqualsToken &&
          x === q.right &&
          (ts.isArrayLiteralExpression(q.parent) || ts.isObjectLiteralExpression(q.parent) || ts.isPropertyAssignment(q.parent))
        )
          put(assignedFrom(q));
      }
      return t;
    };
    /** Whether a throw in block `b` may land in a `catch` of the component. */
    const caught = (b: ts.Block) => {
      for (let y: ts.Node = b, q = b.parent; q && !ts.isFunctionLike(q); y = q, q = q.parent)
        if (ts.isTryStatement(q) && q.catchClause && y === q.tryBlock) return true;
      return false;
    };
    /** What decides whether a parameter's default runs: what its function is called with. */
    const defaulted = (p: ts.ParameterDeclaration): Set<string> => (p.parent === fn ? of(p.name) : calledWith(p.parent));
    /** What a destructuring pattern takes apart, from the binding element down in it. */
    const boundFrom = (b: ts.BindingElement): Set<string> => {
      let y: ts.Node = b;
      while (ts.isBindingElement(y) || ts.isObjectBindingPattern(y) || ts.isArrayBindingPattern(y)) y = y.parent;
      if (ts.isParameter(y)) return defaulted(y);
      if (ts.isVariableDeclaration(y)) {
        if (y.initializer) return of(y.initializer);
        if (ts.isCatchClause(y.parent)) return new Set(thrown);
        const l = y.parent.parent;
        if (ts.isForOfStatement(l) || ts.isForInStatement(l)) return of(l.expression);
      }
      return new Set([UNSEEN]);
    };
    /** What an assignment pattern takes apart, from a default down in it; nothing if it is no pattern. */
    const assignedFrom = (n: ts.Node): Set<string> => {
      let y = n;
      for (let q = y.parent; ; y = q, q = q.parent)
        if (
          !(
            ts.isArrayLiteralExpression(q) ||
            ts.isObjectLiteralExpression(q) ||
            ts.isSpreadElement(q) ||
            ts.isSpreadAssignment(q) ||
            ts.isParenthesizedExpression(q) ||
            ts.isShorthandPropertyAssignment(q) ||
            (ts.isPropertyAssignment(q) && q.initializer === y) ||
            (ts.isBinaryExpression(q) && q.operatorToken.kind === K.EqualsToken && q.left === y && !ts.isExpressionStatement(q.parent) && (ts.isArrayLiteralExpression(q.parent) || ts.isObjectLiteralExpression(q.parent) || ts.isPropertyAssignment(q.parent)))
          )
        )
          break;
      const q = y.parent;
      if (ts.isBinaryExpression(q) && q.operatorToken.kind === K.EqualsToken && q.left === y) return of(q.right);
      if ((ts.isForOfStatement(q) || ts.isForInStatement(q)) && q.initializer === y) return of(q.expression);
      return new Set();
    };
    /**
     * What decides which function a callee is: `c` in `table[c]`, the
     * condition of `c ? f : g`. A `const` bound to one function, or a function
     * declaration, is that function whatever else it reads; any other name may
     * have been chosen by anything it holds.
     */
    const choice = (x: ts.Expression): Set<string> => {
      const e = bare(x);
      if (ts.isIdentifier(e)) {
        const d = checker!.getSymbolAtLocation(e)?.valueDeclaration;
        const fixed =
          !!d &&
          (ts.isFunctionDeclaration(d) ||
            (ts.isVariableDeclaration(d) &&
              !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) &&
              !!d.initializer &&
              ts.isFunctionLike(bare(d.initializer))));
        return fixed ? new Set() : of(e);
      }
      if (ts.isPropertyAccessExpression(e)) return choice(e.expression);
      if (ts.isElementAccessExpression(e)) return new Set([...choice(e.expression), ...of(e.argumentExpression)]);
      if (ts.isConditionalExpression(e)) return new Set([...of(e.condition), ...choice(e.whenTrue), ...choice(e.whenFalse)]);
      if (ts.isBinaryExpression(e) && SHORT.has(e.operatorToken.kind)) return new Set([...of(e.left), ...choice(e.right)]);
      return of(e);
    };
    /** What a value written at `e` holds: itself, and what decided that it is written. */
    const valueAt = (e: ts.Node) => new Set([...of(e), ...decides(e)]);
    /** The code a jump skips or not: the loop or `switch` a `break` leaves, the function a `return` leaves, the `try` a `throw` lands in. */
    const landing = (j: ts.Node): ts.Node | undefined => {
      const label = ts.isBreakStatement(j) || ts.isContinueStatement(j) ? j.label?.text : undefined;
      for (let x: ts.Node = j, p = j.parent; p; x = p, p = p.parent) {
        if (ts.isFunctionLike(p)) return ts.isReturnStatement(j) || ts.isThrowStatement(j) ? p : undefined;
        if (ts.isBreakStatement(j) || ts.isContinueStatement(j)) {
          // What follows the loop runs either way; what it left behind does not.
          if (label ? ts.isLabeledStatement(p) && p.label.text === label : ts.isIterationStatement(p, false) || (ts.isBreakStatement(j) && ts.isSwitchStatement(p)))
            return p.parent;
        } else if (ts.isThrowStatement(j) && ts.isTryStatement(p) && p.catchClause && x === p.tryBlock) return p;
      }
      return undefined;
    };
    // A setter handed anywhere but a call that hands it values of its own is
    // called with something the test cannot see: its state holds `UNSEEN`.
    const thrown = new Set<string>();
    for (let changed = true; changed; ) {
      changed = false;
      const go = (n: ts.Node) => {
        if (ts.isForOfStatement(n) || ts.isForInStatement(n)) {
          // Ungated: a computed key in the pattern is kept even when the
          // value is not (`for ({ [secret]: hit } of table)`).
          const t = valueAt(n.expression);
          if (ts.isVariableDeclarationList(n.initializer))
            for (const d of n.initializer.declarations) changed = bind(d.name, t) || changed;
          else changed = target(n.initializer, t) || changed;
        } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && setters.has(n.expression.text) && n.arguments[0]) {
          const t = valueAt(n.arguments[0]);
          if (t.size) changed = bind(setters.get(n.expression.text)!, t) || changed;
        } else if (ts.isIdentifier(n) && setters.has(n.text) && !(ts.isBindingElement(n.parent) && n.parent.name === n)) {
          const call = n.parent;
          if (ts.isCallExpression(call) && call.expression !== n && call.arguments.includes(n as ts.Expression)) {
            // `.then(setShown)`: handed what the call is handed.
            const t = handedBy(call, n);
            if (t.size) changed = bind(setters.get(n.text)!, t) || changed;
          } else if (!(ts.isCallExpression(call) && call.expression === n) && fn.parameters.length) {
            // Without props there is nothing of the caller's it could be handed.
            // `<Field onChange={setShown} … />`: handed what that element is.
            const el = ts.isJsxExpression(call) && ts.isJsxAttribute(call.parent) ? call.parent.parent.parent : undefined;
            const t = el ? valueAt(ts.isJsxOpeningElement(el) ? el.parent : el) : setterUnseen();
            if (t.size) changed = bind(setters.get(n.text)!, t) || changed;
          }
        }
        if (ts.isVariableDeclaration(n) && n.initializer) {
          changed = bind(n.name, valueAt(n.initializer)) || changed;
        } else if (
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
          // `=`, `+=`, `??=`, and a pattern on the left: `[txHash] = pair`.
          // Ungated: `keys[secret] = true` keeps the key though `true` holds nothing.
          changed = target(n.left, valueAt(n.right)) || changed;
        } else if (ts.isFunctionLike(n) && n !== fn && n.parameters.length) {
          const t = calledWith(n);
          if (t.size) for (const p of n.parameters) changed = bind(p.name, t) || changed;
        }
        // `function current() { return secret; }`: the name holds what it returns;
        // `class K { v = secret }`: the class holds what its members do.
        if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n !== fn && n.name && (ts.isClassDeclaration(n) || n.body)) {
          const t = of(n);
          if (t.size) changed = add(n.name.text, t) || changed;
        }
        // `kept.push(secret)`, `Reflect.set(box, "v", secret)`,
        // `[].push.call(kept, secret)`: a call may keep anything it is handed in
        // any local it is handed — the object it is called on or an argument.
        // Every local, whatever its type says: a string-typed name can be a box
        // (`function f(x: string[]): string` over an untyped body, an array
        // read through a wider alias, a typed pattern over `any`), and a type
        // the compiler accepts is not a value the test has seen.
        if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
          const handed = [...(n.arguments ?? [])];
          const callee = bare(n.expression);
          if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) handed.push(callee.expression);
          const t = new Set<string>();
          for (const a of handed) for (const p of of(a)) t.add(p);
          // `while (A[k.length] !== secret[i]) k.push(0)`: a call the secret decides
          // writes what decided it, whatever it is handed.
          for (const p of decides(n)) t.add(p);
          if (t.size)
            for (const a of handed) {
              changed = into(a, t, false) || changed;
              // `sessionStorage.setItem("k", secret)`, `cache.set(k, secret)` on a
              // module-level `cache`: kept where any other global name may read it.
              // `Reflect.set(Math, "k", secret)` too; but `Math.max(a, b)` keeps
              // nothing in `Math`, so a language name counts only as an argument.
              // `Reflect.set(parseInt, "leak", secret)`: any outside name handed to one.
              // `keep(secret)`, `ss().setItem("k", secret)`: a helper outside the
              // component keeps what it is handed, as far as the test follows it.
              const kept = n.arguments?.includes(a as ts.Expression)
                ? held(a) || (byLanguage(n) && roots(a).ids.some(outside)) || (ts.isIdentifier(callee) && project(callee)) || fromProject(callee)
                : roots(a).ids.some((id) => holder(id, false)) || fromProject(a);
              if (kept) changed = add(WORLD, t) || changed;
            }
          // `table[c]?.()`, `if (c === "a") addA()`: which function runs is a
          // choice, so what it writes holds what chose it.
          const by = [...choice(n.expression), ...decides(n)].filter((p) => !p.startsWith(FN));
          // A function handed in (`onUncertain(hash)`) is the caller's, not chosen
          // here: it is followed where it is handed, by the survey below. Props
          // share one label, so its value here would be every function any prop
          // was handed — `port.m().then(f)` — and every one would seem chosen.
          const { ids, opaque } = roots(n.expression);
          if (by.length && (opaque.length || !ids.every(given)))
            for (const p of of(n.expression)) {
              const f = fns.get(p);
              if (!f) continue;
              const s = jumps.get(f) ?? new Set<string>();
              const before = s.size;
              for (const q of by) s.add(q);
              jumps.set(f, s);
              if (s.size !== before) changed = true;
            }
        }
        // `n++`, `delete o[k]`: a write, as much as `n += 1` is.
        if (
          (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
          (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
        )
          changed = target(n.operand, valueAt(n)) || changed;
        if (ts.isDeleteExpression(n)) changed = target(n.expression, valueAt(n)) || changed;
        // `<span data-k={secret} hidden />`, `<>{secret}</>`, `<Row v={secret} />`:
        // the page may now hold it, for `document`, `window` and the like to read
        // back; `ref={r}` hands the element, and what it holds, to `r`.
        if ((ts.isJsxExpression(n) && n.expression) || ts.isJsxSpreadAttribute(n)) {
          const t = valueAt(n.expression!);
          if (t.size) changed = add(DOM, t) || changed;
        }
        if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && /^[a-z]/.test(n.tagName.getText()))
          for (const a of n.attributes.properties) {
            const e = ts.isJsxSpreadAttribute(a) ? a.expression : a.initializer;
            if (ts.isJsxAttribute(a) && a.name.getText() === "ref" && e && ts.isJsxExpression(e) && e.expression) {
              const shown = valueAt(ts.isJsxOpeningElement(n) ? n.parent : n);
              if (shown.size) changed = into(e.expression, shown, true) || changed;
            }
          }
        if (ts.isBreakStatement(n) || ts.isContinueStatement(n) || ts.isReturnStatement(n) || ts.isThrowStatement(n)) {
          const to = landing(n);
          const d = to && decides(n);
          if (to && d && d.size) {
            const s = jumps.get(to) ?? new Set<string>();
            const before = s.size;
            for (const p of d) s.add(p);
            jumps.set(to, s);
            if (s.size !== before) changed = true;
          }
        }
        // `const alias = kept`, `ref = box`, `const alias = c ? box : other`: the
        // names are one object, so what is kept through the alias is kept in
        // every original it may be. Only what the alias holds beyond what it was
        // made from went in through it: `{ ...panelProps, hash }` holding the
        // hash puts nothing into `panelProps`.
        const alias =
          ts.isVariableDeclaration(n) && n.initializer
            ? { names: names(n.name), from: n.initializer }
            : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)
              ? { names: [n.left.text], from: n.right }
              : undefined;
        if (alias) {
          const t = new Set<string>();
          for (const x of alias.names) for (const p of taint.get(x) ?? []) t.add(p);
          for (const p of of(alias.from)) t.delete(p);
          if (t.size) changed = into(alias.from, t, false) || changed;
        }
        // `const { v = secret } = {}`, `(v = secret) => …`, `({ v = secret } = {})`:
        // a default is a value the name may hold.
        if ((ts.isBindingElement(n) || ts.isParameter(n)) && n.initializer) {
          const t = valueAt(n.initializer);
          if (t.size) changed = bind(n.name, t) || changed;
        }
        if (ts.isShorthandPropertyAssignment(n) && n.objectAssignmentInitializer) {
          const t = valueAt(n.objectAssignmentInitializer);
          if (t.size) changed = add(n.name.text, t) || changed;
        }
        // `throw secret` anywhere in the component, or anything a call inside the
        // `try` may throw, is what `catch (e)` holds.
        if (ts.isThrowStatement(n)) {
          for (const p of valueAt(n.expression)) if (!thrown.has(p)) (thrown.add(p), (changed = true));
        }
        if (ts.isTryStatement(n) && n.catchClause?.variableDeclaration) {
          const t = new Set([...thrown, ...of(n.tryBlock)]);
          if (t.size) changed = bind(n.catchClause.variableDeclaration.name, t) || changed;
        }
        ts.forEachChild(n, go);
      };
      if (fn.body) go(fn.body);
    }
    return of;
  };

  /**
   * Calls that run a function handed to them on the spot, with values from what
   * they are called on: the function's parameters are those values. Any other
   * function with parameters inside a component — a component or helper of its
   * own, `useCallback`'s — is called from somewhere the test does not follow.
   */
  const RUNS_CALLBACK = /^(map|flatMap|forEach|filter|find|findLast|some|every|reduce|reduceRight|then|catch)$/;
  const runsCallback = (f: ts.Node) => {
    const call = f.parent;
    if (!ts.isCallExpression(call) || !call.arguments.includes(f as ts.Expression)) return false;
    const c = call.expression;
    return (
      (ts.isPropertyAccessExpression(c) && RUNS_CALLBACK.test(c.name.text)) ||
      (ts.isPropertyAccessExpression(c) && c.getText() === "Array.from")
    );
  };

  /**
   * Every copy button and every component that hands one of its own props to
   * one, found in the code rather than read from a list. A copy button is
   * watched for `value`; a component whose watched element is handed something
   * from its props is then watched for those props, and so on until nothing
   * new turns up.
   */
  const EXTS = [".tsx", ".ts", ".jsx", ".js", ".mts", ".cts", ".mjs", ".cjs"];

  /** The shipped file an import names, or undefined for a package. */
  const resolveModule = (files: Map<string, ts.SourceFile>, from: string, spec: string) => {
    const base = spec.startsWith("@/")
      ? `src/${spec.slice(2)}`
      : spec.startsWith(".")
        ? posix.join(posix.dirname(from), spec)
        : undefined;
    if (base === undefined) return undefined;
    // `./CopyBtn.js` names `./CopyBtn.tsx` to the compiler and the bundler.
    const stem = base.replace(/\.[cm]?jsx?$/, "");
    return [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => stem + e), ...EXTS.map((e) => `${base}/index${e}`)].find((c) =>
      files.has(c),
    );
  };

  /**
   * Per file, what each top-level name means: `<file>#<name>` of its own
   * declarations and of what it imports by name. A tag is matched through
   * this, so two components that share a name in two files are two components.
   */
  const scopes = (files: Map<string, ts.SourceFile>) => {
    const out = new Map<string, Map<string, string>>();
    for (const [rel, sf] of files) {
      const scope = new Map<string, string>();
      for (const s of sf.statements) {
        if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) scope.set(s.name.text, `${rel}#${s.name.text}`);
        if (ts.isVariableStatement(s))
          for (const d of s.declarationList.declarations)
            if (ts.isIdentifier(d.name)) scope.set(d.name.text, `${rel}#${d.name.text}`);
        if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.importClause) {
          const target = resolveModule(files, rel, s.moduleSpecifier.text);
          if (!target) continue;
          if (s.importClause.name) scope.set(s.importClause.name.text, `${target}#default`);
          const nb = s.importClause.namedBindings;
          if (nb && ts.isNamedImports(nb))
            for (const el of nb.elements) scope.set(el.name.text, `${target}#${(el.propertyName ?? el.name).text}`);
        }
      }
      out.set(rel, scope);
    }
    return out;
  };

  const survey = () => {
    const files = shipped();
    const scope = scopes(files);
    const watched = new Map<string, Set<string>>([[`${COPY_BTN_FILE}#CopyBtn`, new Set(["value"])]]);
    let seen: string[] = [];
    let forwards: Set<string>;
    const tainters = new Map<NonNullable<Owner["fn"]>, ReturnType<typeof fromProps>>();
    for (let grew = true; grew; ) {
      grew = false;
      seen = [];
      forwards = new Set();
      for (const [rel, sf] of files) {
        each(sf, (n) => {
          if (!ts.isJsxOpeningElement(n) && !ts.isJsxSelfClosingElement(n)) return;
          if (!ts.isIdentifier(n.tagName)) return;
          const tag = n.tagName.text;
          const props = watched.get(scope.get(rel)!.get(tag) ?? "");
          if (!props) return;
          const o = owner(n);
          const key = `${rel}#${o.name}`;
          // A class, a value at module level, or a wrapper not unwrapped above:
          // where the props come from cannot be read, so it cannot pass.
          if (!o.fn) {
            seen.push(`${key}: <${tag}> sits where the test cannot read its props`);
            return;
          }
          // A component or helper declared inside this one: its parameters are
          // whatever its own callers hand it, which this test does not follow.
          for (let s: ts.Node = n.parent; s !== o.fn; s = s.parent)
            if (ts.isFunctionLike(s) && s.parameters.length && !runsCallback(s)) {
              seen.push(`${key}: <${tag}> sits in a function inside it the test cannot see the callers of`);
              return;
            }
          const handed: ts.Node[] = [];
          const fnBody = o.fn;
          /**
           * The props a spread sets, when it is a local object literal touched
           * nowhere but where it is declared and spread (`{ port, network }`,
           * itself spreading another such literal). Anything else — a prop, a
           * call, a literal written to after — is unreadable.
           */
          const expand = (e: ts.Expression, depth = 0): [string, ts.Node][] | undefined => {
            if (!ts.isIdentifier(e) || depth > 4) return undefined;
            const decls: ts.VariableDeclaration[] = [];
            let foreign = false;
            const look = (m: ts.Node) => {
              if (ts.isIdentifier(m) && m.text === e.text) {
                const q = m.parent;
                if (ts.isVariableDeclaration(q) && q.name === m) decls.push(q);
                else if (!((ts.isJsxSpreadAttribute(q) || ts.isSpreadAssignment(q)) && q.expression === m)) foreign = true;
              }
              ts.forEachChild(m, look);
            };
            look(fnBody);
            const init = decls.length === 1 ? decls[0].initializer : undefined;
            if (foreign || !init || !ts.isObjectLiteralExpression(init)) return undefined;
            const out: [string, ts.Node][] = [];
            for (const p of init.properties) {
              if (ts.isShorthandPropertyAssignment(p)) out.push([p.name.text, p.name]);
              else if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
                out.push([p.name.text, p.initializer]);
              else if (ts.isSpreadAssignment(p)) {
                const inner = expand(p.expression, depth + 1);
                if (!inner) return undefined;
                out.push(...inner);
              } else return undefined;
            }
            return out;
          };
          for (const a of n.attributes.properties) {
            // A spread can set the prop, or override it, out of sight of the list.
            if (ts.isJsxSpreadAttribute(a)) {
              const set = expand(a.expression);
              if (!set) seen.push(`${key}: <${tag} {...${a.expression.getText(sf)}}>`);
              else for (const [prop, e] of set) if (props.has(prop) || props.has("*")) handed.push(e);
              continue;
            }
            const prop = a.name.getText(sf);
            if (!props.has(prop) && !props.has("*")) continue;
            // `layout="popup"` is the string itself, as `{"popup"}` is: it is
            // listed in `seen` by its text and has to stand in COPYABLE like any
            // other value. A bare attribute (`<X flag />`) or an element as the
            // value is still unread.
            const e = !a.initializer
              ? undefined
              : ts.isJsxExpression(a.initializer)
                ? a.initializer.expression
                : ts.isStringLiteral(a.initializer)
                  ? a.initializer
                  : undefined;
            if (!e) {
              seen.push(`${key}: <${tag} ${prop} not a {…} expression>`);
              continue;
            }
            handed.push(e);
          }
          // What sits between the tags is the `children` prop.
          if ((props.has("children") || props.has("*")) && ts.isJsxOpeningElement(n) && ts.isJsxElement(n.parent))
            for (const c of n.parent.children) {
              if (ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) continue;
              handed.push(ts.isJsxExpression(c) && c.expression ? c.expression : c);
            }
          if (!tainters.has(o.fn)) tainters.set(o.fn, fromProps(o.fn));
          const taintOf = tainters.get(o.fn)!;
          for (const e of handed) {
            seen.push(`${key}: ${e.getText(sf)}`);
            for (const p of taintOf(e)) {
              if (p.startsWith(FN)) continue;
              if (p === UNSEEN) {
                seen.push(`${key}: ${e.getText(sf)} holds a value handed in where the test cannot see what with`);
                continue;
              }
              // Not followed out of the component, so not vouched for: the line
              // has to stand in COPYABLE on its own word.
              if (p === KEPT) {
                seen.push(`${key}: ${e.getText(sf)} reads what code outside the component keeps`);
                continue;
              }
              forwards.add(`${key}: ${p}`);
              const ow = watched.get(key) ?? new Set<string>();
              if (!ow.has(p)) {
                ow.add(p);
                watched.set(key, ow);
                grew = true;
              }
            }
          }
        });
      }
    }
    return { files, scope, watched, seen, forwards: [...forwards!].sort() };
  };

  it("no copy button anywhere is handed anything but an address, a hash or a name", () => {
    const { seen, forwards } = survey();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((s) => !COPYABLE.has(s))).toEqual([]);
    // Forwarders the code has that the list does not, and the other way round.
    expect(forwards).toEqual([...FORWARDS].sort());
  });

  it("nothing but the copy button reaches the clipboard, or a copy button by another name", () => {
    const { files, scope, watched } = survey();
    const offences: string[] = [];
    /** An import path that names one of the files above, however it is spelled. */
    const watchedModule = new RegExp(
      `(^|/)(${[...new Set([...watched.keys()].map((k) => k.replace(/#.*$/, "").replace(/^.*\//, "").replace(/\.[cm]?[jt]sx?$/, "")))].join("|")})(\\.[cm]?[jt]sx?)?$`,
    );
    /** An i18n key that exists: a sentence about the clipboard, not a write to it. */
    const isKey = (k: string) => {
      const i = k.indexOf(":");
      const ns = i < 0 ? undefined : k.slice(0, i);
      const path = i < 0 ? k : k.slice(i + 1);
      const tables = ns ? [LOCALES[ns]] : Object.values(LOCALES);
      return tables.some((tb) => {
        if (!tb) return false;
        if (typeof tb[path] === "string") return true;
        let o: unknown = tb;
        for (const s of path.split(".")) o = o && typeof o === "object" ? (o as Record<string, unknown>)[s] : undefined;
        return typeof o === "string";
      });
    };
    for (const [rel, sf] of files) {
      if (rel === COPY_BTN_FILE) {
        // The one file allowed to write the clipboard hands out nothing but the
        // button: a helper exported next to it would copy whatever it is given.
        for (const s of sf.statements) {
          const exported =
            ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
          if (ts.isExportDeclaration(s) || ts.isExportAssignment(s)) {
            offences.push(`${rel}:${at(sf, s)}: exports other than \`export function CopyBtn\``);
          } else if (exported && !(ts.isFunctionDeclaration(s) && s.name?.text === "CopyBtn") && !ts.isTypeAliasDeclaration(s) && !ts.isInterfaceDeclaration(s)) {
            offences.push(`${rel}:${at(sf, s)}: exports other than \`export function CopyBtn\``);
          }
        }
        continue;
      }
      each(sf, (n) => {
        // Every way a page writes the clipboard: the async API under any spelling
        // (`navigator.clipboard`, `navigator["clipboard"]`, a saved reference),
        // the legacy `execCommand("copy")`, and a `copy` event's `clipboardData`.
        // The one string let through is a key handed to `t()` that the English
        // locale has: a sentence about the clipboard is not a write to it, and
        // a function merely named `t` handed "clipboard" finds no such key.
        const i18nKey =
          ts.isStringLiteralLike(n) &&
          ts.isCallExpression(n.parent) &&
          n.parent.arguments[0] === n &&
          (ts.isIdentifier(n.parent.expression) ? n.parent.expression.text === "t" : ts.isPropertyAccessExpression(n.parent.expression) && n.parent.expression.name.text === "t") &&
          isKey(n.text);
        if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || (ts.isStringLiteralLike(n) && !i18nKey) || ts.isTemplateLiteralToken(n)) {
          if (/clipboard|execCommand/i.test(n.text)) offences.push(`${rel}:${at(sf, n)}: ${n.text}`);
        }
        // An import of a copy-button file is a plain named one; any other way
        // of loading it (default, namespace, re-export, `import()`, `require`)
        // yields the button under a name the value list above never reads.
        const p = n.parent;
        const loads =
          ts.isStringLiteralLike(n) &&
          ((ts.isImportDeclaration(p) && p.moduleSpecifier === n) ||
            (ts.isExportDeclaration(p) && p.moduleSpecifier === n) ||
            (ts.isCallExpression(p) &&
              p.arguments[0] === n &&
              (p.expression.kind === ts.SyntaxKind.ImportKeyword ||
                (ts.isIdentifier(p.expression) && p.expression.text === "require"))));
        // `import(\`../${name}.tsx\`)`, `require(x)`: a path built at run time can
        // name the copy button, and nothing here can read which file it is.
        if (
          ts.isCallExpression(n) &&
          (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require")) &&
          !(n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]))
        )
          offences.push(`${rel}:${at(sf, n)}: loads a path the test cannot read`);
        // A source file of this repo the test cannot find from the import is a
        // file whose components it cannot tell apart, the copy button included.
        if (
          loads &&
          (n.text.startsWith(".") || n.text.startsWith("@/")) &&
          !/\.(css|json|svg|png|jpe?g|webp|gif|html|wasm)(\?.*)?$/.test(n.text) &&
          !resolveModule(files, rel, n.text)
        )
          offences.push(`${rel}:${at(sf, n)}: loads ${n.text}, which the test cannot find`);
        if (loads && watchedModule.test(n.text)) {
          const plain =
            ts.isImportDeclaration(p) &&
            !p.importClause?.name &&
            (!p.importClause?.namedBindings || ts.isNamedImports(p.importClause.namedBindings));
          if (!plain) offences.push(`${rel}:${at(sf, n)}: loads ${n.text} other than as a named import`);
        }
        // `import.meta` is read for `.env` and `.url` only: `.glob` and anything
        // reached through a cast loads files by a pattern the test cannot resolve.
        // One exception, the shape `chainEnv.ts` needs (a stubbed variable only
        // appears through a held reference): `const meta = import.meta as …`,
        // not exported, whose every use, anywhere in the file, passes the same
        // check below. Exported, its uses are in files this check never reads.
        const metaUse = (n: ts.Node, holdable: boolean): void => {
          let up: ts.Node = n;
          while (
            ts.isParenthesizedExpression(up.parent) ||
            ts.isAsExpression(up.parent) ||
            ts.isSatisfiesExpression(up.parent) ||
            ts.isNonNullExpression(up.parent) ||
            ts.isTypeAssertionExpression(up.parent)
          )
            up = up.parent;
          const decl = up.parent;
          if (
            holdable &&
            ts.isVariableDeclaration(decl) &&
            decl.initializer === up &&
            ts.isIdentifier(decl.name) &&
            ts.isVariableDeclarationList(decl.parent) &&
            (decl.parent.flags & ts.NodeFlags.Const) !== 0 &&
            ts.isVariableStatement(decl.parent.parent) &&
            !decl.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
          ) {
            const name = decl.name.text;
            const own = checker!.getSymbolAtLocation(decl.name);
            const uses: ts.Identifier[] = [];
            // Every name spelled the same, less those the checker binds to
            // something else (a parameter, a property): `{ meta }` and
            // `export { meta }` stay uses, a name it cannot bind stays one too.
            const find = (m: ts.Node): void => {
              // `type M = typeof meta` names a type and reads no value.
              if (ts.isTypeNode(m)) return;
              const other = (): boolean => {
                if (ts.isShorthandPropertyAssignment(m.parent) || ts.isExportSpecifier(m.parent)) return false;
                const s = checker!.getSymbolAtLocation(m);
                return s !== undefined && own !== undefined && s !== own;
              };
              if (
                ts.isIdentifier(m) &&
                m.text === name &&
                m !== decl.name &&
                !ts.isMetaProperty(m.parent) &&
                !(ts.isPropertyAccessExpression(m.parent) && m.parent.name === m) &&
                !(ts.isPropertyAssignment(m.parent) && m.parent.name === m) &&
                !other()
              )
                uses.push(m);
              ts.forEachChild(m, find);
            };
            find(sf);
            for (const u of uses) metaUse(u, false);
            return;
          }
          const envOrUrl =
            ts.isPropertyAccessExpression(up.parent) && up.parent.expression === up && /^(env|url)$/.test(up.parent.name.text);
          if (!envOrUrl) offences.push(`${rel}:${at(sf, n)}: import.meta used other than as import.meta.env or .url`);
          // The whole read, `(import.meta.env as …).VITE_X`, is a string read where
          // it stands. Written to, it is a store every module shares; held as an
          // object, it is a box the value list above never follows.
          let top: ts.Node = up;
          while (
            ts.isParenthesizedExpression(top.parent) ||
            ts.isAsExpression(top.parent) ||
            ts.isSatisfiesExpression(top.parent) ||
            ts.isNonNullExpression(top.parent) ||
            ts.isTypeAssertionExpression(top.parent) ||
            ((ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent)) && top.parent.expression === top)
          )
            top = top.parent;
          let w: ts.Node = top;
          while (
            ts.isArrayLiteralExpression(w.parent) ||
            ts.isSpreadElement(w.parent) ||
            ts.isSpreadAssignment(w.parent) ||
            ts.isPropertyAssignment(w.parent) ||
            ts.isObjectLiteralExpression(w.parent) ||
            ts.isParenthesizedExpression(w.parent) ||
            (ts.isBinaryExpression(w.parent) && w.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && w.parent.right === w)
          )
            w = w.parent;
          const tp = top.parent;
          const written =
            (ts.isBinaryExpression(w.parent) &&
              w.parent.left === w &&
              w.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
              w.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
            ((ts.isForOfStatement(w.parent) || ts.isForInStatement(w.parent)) && w.parent.initializer === w) ||
            ts.isDeleteExpression(tp) ||
            ((ts.isPrefixUnaryExpression(tp) || ts.isPostfixUnaryExpression(tp)) &&
              (tp.operator === ts.SyntaxKind.PlusPlusToken || tp.operator === ts.SyntaxKind.MinusMinusToken));
          const copiedOut =
            ts.isTypeOfExpression(tp) ||
            (ts.isCallExpression(tp) &&
              tp.arguments.indexOf(top as ts.Expression) >= 1 &&
              tp.expression.getText(sf).replace(/\s/g, "") === "Object.assign");
          if (written) offences.push(`${rel}:${at(sf, n)}: import.meta written to`);
          else if (!copiedOut && !primitive(top)) offences.push(`${rel}:${at(sf, n)}: import.meta held as an object`);
        };
        if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) metaUse(n, true);
        // Ways to hand an element a prop the JSX never shows, or read a
        // component's props by position: `cloneElement(<CopyBtn …/>, { value })`,
        // `createElement(CopyBtn, …)`, `arguments[0]`.
        if (ts.isIdentifier(n) && (n.text === "cloneElement" || n.text === "arguments")) offences.push(`${rel}:${at(sf, n)}: ${n.text}`);
        if (
          ts.isIdentifier(n) &&
          n.text === "createElement" &&
          !(
            ts.isPropertyAccessExpression(p) &&
            p.name === n &&
            checker!.getNonNullableType(checker!.getTypeAtLocation(p.expression)).getSymbol()?.getName() === "Document"
          )
        )
          offences.push(`${rel}:${at(sf, n)}: createElement other than on a Document`);
        if (ts.isStringLiteralLike(n) && /^(cloneElement|createElement|arguments)$/.test(n.text)) offences.push(`${rel}:${at(sf, n)}: "${n.text}"`);
        if (loads && /^react\/jsx(-dev)?-runtime$/.test(n.text)) offences.push(`${rel}:${at(sf, n)}: loads ${n.text}`);
        if (loads && n.text === "react") {
          const plain =
            ts.isImportDeclaration(p) &&
            (!p.importClause?.name || p.importClause.isTypeOnly) &&
            (!p.importClause?.namedBindings || ts.isNamedImports(p.importClause.namedBindings) || p.importClause.isTypeOnly);
          if (!plain) offences.push(`${rel}:${at(sf, n)}: loads react other than by named imports`);
        }
        // `box as unknown as string`: an object passed off as a string is let
        // through every rule above that reads a string as unable to hold anything.
        if ((ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) && !/\.test\.[cm]?[jt]sx?$/.test(rel) && primitive(n)) {
          let inner: ts.Expression = n.expression;
          while (
            ts.isParenthesizedExpression(inner) ||
            ts.isAsExpression(inner) ||
            ts.isSatisfiesExpression(inner) ||
            ts.isNonNullExpression(inner) ||
            ts.isTypeAssertionExpression(inner)
          )
            inner = inner.expression;
          const it = checker!.getTypeAtLocation(inner);
          if (!(it.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) && !primitive(inner))
            offences.push(`${rel}:${at(sf, n)}: an object cast to a string, number or boolean`);
        }
        // `const box: string = JSON.parse(…)`, `JSON.parse(…) as string`: an
        // untyped value taken for a string is the same cast without the `as`.
        if (ts.isExpression(n) && !ts.isLiteralExpression(n) && !/\.test\.[cm]?[jt]sx?$/.test(rel) && !ts.isPartOfTypeNode(n)) {
          const nt = checker!.getTypeAtLocation(n);
          if (nt.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
            const target =
              ts.isAsExpression(p) || ts.isTypeAssertionExpression(p)
                ? checker!.getTypeAtLocation(p)
                : ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression(p)
                  ? undefined
                  : checker!.getContextualType(n);
            if (target && !(target.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) && plainType(target))
              offences.push(`${rel}:${at(sf, n)}: an untyped value taken for a string, number or boolean`);
          }
        }
        // The state hook reached any way but a call: `import { useState as u }`,
        // `const { useState: u } = React`, `const h = useState`. The setter of
        // such a call is one the value list above cannot follow.
        if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && (n.text === "useState" || n.text === "useReducer")) {
          const ok =
            (ts.isCallExpression(p) && p.expression === n) ||
            (ts.isPropertyAccessExpression(p) && p.name === n && ts.isCallExpression(p.parent) && p.parent.expression === p) ||
            (ts.isElementAccessExpression(p) && p.argumentExpression === n && ts.isCallExpression(p.parent) && p.parent.expression === p) ||
            (ts.isImportSpecifier(p) && p.name === n && !p.propertyName);
          if (!ok) offences.push(`${rel}:${at(sf, n)}: ${n.text} reached other than by calling it`);
        }
        // The button reached any way but `<Name …>`, its own declaration and an
        // unaliased import — `as Other`, `createElement(Name, …)`, `[Name].map`,
        // `typeof Name` — is a copy button the value list above never sees.
        // Matched through the file's scope: `import { CopyBtn as C }` binds `C`
        // to the button, so `C` is caught here even though it is spelled apart.
        const named = ts.isIdentifier(n) ? scope.get(rel)!.get(n.text) : undefined;
        if (ts.isIdentifier(n) && named && watched.has(named)) {
          const ok =
            ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === n) ||
            (ts.isImportSpecifier(p) && p.name === n && !p.propertyName) ||
            (named === `${rel}#${n.text}` &&
              (ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p) || ts.isClassDeclaration(p)) &&
              p.name === n);
          if (!ok) offences.push(`${rel}:${at(sf, n)}: ${n.text} used other than as <${n.text} …>`);
        }
      });
    }
    expect(offences).toEqual([]);
  });
});
