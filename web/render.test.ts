/**
 * Render tests: does the page actually come up?
 *
 *     bun test web/
 *
 * All rendering happens in the browser, so a runtime error means a blank page —
 * something a type check cannot catch. These tests load the real built page into
 * happy-dom, run the real Vue bundle, and assert the tables and graph got
 * populated.
 *
 * Vue flushes reactive updates on a microtask, so anything asserted after an
 * interaction has to await `flush()` first.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Window } from "happy-dom";

const PAGE = join(import.meta.dir, "..", "site", "index.html");

let window: Window;

/**
 * Globals to install even though the runtime already has something by that name.
 * Everything else is only installed when bun does not already define it, which
 * keeps JS built-ins (`String`, `Promise`, `Array`) as bun's own — copying the
 * window wholesale replaces them with broken stand-ins.
 */
const FORCE = new Set(["document", "window", "self", "navigator", "location"]);

/** What was on globalThis before a page was opened, so it can be put back. */
const saved = new Map<string, { had: boolean; value: unknown }>();

/**
 * Publish the happy-dom window's DOM globals.
 *
 * The bundle is an IIFE that closes over `document`, `Element`, `Node` and
 * whatever else Vue's runtime reaches for by bare name, so the window is copied
 * across rather than a hand-picked list that goes stale whenever Vue touches
 * something new — but only where bun has no global of that name already.
 */
function installGlobals(w: Window): void {
  const target = globalThis as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(w)) {
    if (key in target && !FORCE.has(key)) continue;
    if (!saved.has(key)) {
      saved.set(key, { had: key in target, value: target[key] });
    }
    try {
      target[key] = (w as unknown as Record<string, unknown>)[key];
    } catch {
      // Some globals are read-only accessors; skipping them is harmless.
    }
  }
}

function restoreGlobals(): void {
  const target = globalThis as Record<string, unknown>;
  for (const [key, previous] of saved) {
    try {
      if (previous.had) target[key] = previous.value;
      else delete target[key];
    } catch {
      // As above.
    }
  }
  saved.clear();
}

/**
 * Load the built page and execute its bundle, as a browser would.
 *
 * happy-dom does not evaluate scripts written via document.write, so the bundle
 * is pulled out and run explicitly against the window's globals.
 */
function open(): Window {
  const source = readFileSync(PAGE, "utf8");
  const w = new Window({ url: "https://example.test/" });
  w.document.write(source);

  installGlobals(w);

  // vite emits the inlined app as `<script type="module">`; the data payload is
  // `type="application/json"` and must not be executed.
  const bundle = [...w.document.querySelectorAll('script[type="module"]')]
    .map((script) => script.textContent)
    .join("\n");
  expect(bundle.length).toBeGreaterThan(1000);

  new Function(bundle)();
  return w;
}

beforeEach(() => {
  window = open();
});

/**
 * happy-dom's querySelector generics key off tag names rather than element
 * types, so these thin helpers keep the assertions readable without fighting
 * the difference at every call site.
 */
interface Clickable {
  getAttribute(name: string): string | null;
  dispatchEvent(event: unknown): boolean;
}

function one(selector: string): Clickable | null {
  return window.document.querySelector(selector) as unknown as Clickable | null;
}

function all(selector: string): Clickable[] {
  return [...window.document.querySelectorAll(selector)] as unknown as Clickable[];
}

function click(target: Clickable): void {
  target.dispatchEvent(new window.Event("click", { bubbles: true }));
}

/** Let Vue's scheduler apply pending reactive updates. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(async () => {
  restoreGlobals();
  await window.happyDOM.close();
});

test("the page is not blank: every section is populated", () => {
  const doc = window.document;
  expect(doc.querySelectorAll("#counts .count").length).toBeGreaterThan(0);
  expect(doc.querySelectorAll("#tabs .tab").length).toBe(2);
  // Direct children only: each entry nests a swatch span inside.
  expect(doc.querySelectorAll("#legend > span").length).toBe(5);
  expect(doc.querySelectorAll("#instances tbody tr").length).toBeGreaterThan(20);
  expect(doc.querySelectorAll("#catalogue tbody tr").length).toBe(15);
});

test("the dependency graph renders nodes and edges", () => {
  const doc = window.document;
  const svg = doc.querySelector("#env-detail svg.graph");
  expect(svg).not.toBeNull();
  expect(doc.querySelectorAll("#env-detail .node").length).toBeGreaterThan(5);
  expect(doc.querySelectorAll("#env-detail .edge").length).toBeGreaterThan(5);
});

test("graph nodes carry the data attributes the impact code reads", () => {
  const nodes = [...window.document.querySelectorAll("#env-detail .node")];
  for (const node of nodes) {
    expect(node.getAttribute("data-id")).toBeTruthy();
    expect(node.getAttribute("data-kind")).toBeTruthy();
  }
});

test("switching environments re-renders the graph", async () => {
  const other = all("#tabs .tab").find(
    (t) => t.getAttribute("aria-selected") === "false",
  );
  expect(other).toBeDefined();

  const before = one("#env-detail svg.graph")?.getAttribute("aria-label");
  click(other!);
  await flush();
  const after = one("#env-detail svg.graph")?.getAttribute("aria-label");

  expect(after).not.toBe(before);
  expect(other!.getAttribute("aria-selected")).toBe("true");
});

test("clicking a node pins the impact set and marks it in the table", async () => {
  const node = one('#env-detail .node[data-id="relay"]');
  expect(node).not.toBeNull();

  click(node!);
  await flush();

  const doc = window.document;
  const svg = doc.querySelector("#env-detail svg.graph");
  expect(svg?.classList.contains("probing")).toBe(true);
  expect(doc.querySelectorAll("#env-detail .node.impacted").length).toBeGreaterThan(1);
  expect(doc.querySelector("#env-detail .hint-text")?.textContent).toContain("relay");
  expect(doc.querySelectorAll("#instances tbody tr.impacted").length).toBeGreaterThan(
    0,
  );
});

test("clicking the pinned node again clears the highlight", async () => {
  const doc = window.document;
  const node = one('#env-detail .node[data-id="relay"]');
  click(node!);
  await flush();
  click(node!);
  await flush();

  const svg = doc.querySelector("#env-detail svg.graph");
  expect(svg?.classList.contains("probing")).toBe(false);
  expect(doc.querySelectorAll("#instances tbody tr.impacted").length).toBe(0);
});

test("interpolated text is escaped, not parsed as markup", () => {
  // The page carries component descriptions and image refs straight from YAML.
  // Vue escapes interpolations; this guards against a future switch to v-html
  // reintroducing injection.
  const doc = window.document;
  const injected = doc.querySelector("#catalogue script, #instances script");
  expect(injected).toBeNull();

  const table = doc.querySelector("#catalogue")?.innerHTML ?? "";
  expect(table).not.toContain("<script");
});

test("no component row is missing its identifier", () => {
  const rows = [...window.document.querySelectorAll("#catalogue tbody tr")];
  for (const row of rows) {
    expect(row.querySelector("code")?.textContent?.trim()).toBeTruthy();
  }
  expect(rows.length).toBe(15);
});
