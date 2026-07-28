/**
 * Tests for the graph algorithms.
 *
 *     bun test web/
 *
 * graph.ts has no DOM dependency, so it runs directly — no jsdom, no headless
 * browser. The Vue components are covered by `vue-tsc` and by render.test.ts,
 * which runs the built page in happy-dom.
 */

import { expect, test } from "bun:test";

import { GRAPH_GEOMETRY, impactSet, layout } from "./graph";
import type { Environment } from "./model";

/** Thin wrappers so the assertions read the same as the Python tests. */
function expectEqual(actual: unknown, expected: unknown, _msg?: string): void {
  expect(actual).toEqual(expected as never);
}
function expectTrue(value: unknown, msg?: string): void {
  expect(value, msg).toBe(true as never);
}

/**
 * A miniature environment shaped like the real ones:
 *
 *   relay ──┬── assethub ── ethrpc
 *           └── people ──┬── api ── db
 *                        └── writer ── db
 *
 * `api` and `writer` share a build artifact, as identity-backend's binaries do.
 */
const ENV = {
  nodes: {
    relay: { kind: "relaychain" },
    assethub: { kind: "parachain" },
    people: { kind: "parachain" },
    ethrpc: { kind: "service" },
    api: { kind: "service", group: "backend" },
    writer: { kind: "service", group: "backend" },
    db: { kind: "service" },
  },
  edges: {
    assethub: ["relay"],
    people: ["relay"],
    ethrpc: ["assethub"],
    api: ["people", "db"],
    writer: ["people", "db"],
  },
} as unknown as Environment;

test("layout puts producers left of their consumers", () => {
  const { pos } = layout(ENV);
  expectEqual(pos.get("relay")!.col, 0);
  expectEqual(pos.get("assethub")!.col, 1);
  expectEqual(pos.get("ethrpc")!.col, 2);
  expectTrue(pos.get("db")!.col < pos.get("api")!.col, "db must precede api");
});

test("layout depth is the longest path, not the shortest", () => {
  // api depends on people (col 1) and db (col 0), so it must sit at col 2 —
  // taking the deeper of the two rather than the first one found.
  const { pos } = layout(ENV);
  expectEqual(pos.get("api")!.col, 2);
});

test("layout gives every node a distinct position", () => {
  const { pos } = layout(ENV);
  const seen = new Set([...pos.values()].map((p) => `${p.x},${p.y}`));
  expectEqual(seen.size, Object.keys(ENV.nodes).length, "positions overlap");
});

test("layout canvas covers every node", () => {
  const { pos, width, height } = layout(ENV);
  const { NODE_W, NODE_H } = GRAPH_GEOMETRY;
  for (const [id, p] of pos) {
    expectTrue(p.x + NODE_W <= width, `${id} overflows the width`);
    expectTrue(p.y + NODE_H <= height, `${id} overflows the height`);
  }
});

test("layout survives a cycle instead of hanging", () => {
  const cyclic = {
    nodes: { a: { kind: "service" }, b: { kind: "service" } },
    edges: { a: ["b"], b: ["a"] },
  } as unknown as Environment;
  const { pos } = layout(cyclic);
  expectEqual(pos.size, 2);
});

test("layout ignores edges to components outside the environment", () => {
  const dangling = {
    nodes: { a: { kind: "service" } },
    edges: { a: ["ghost"] },
  } as unknown as Environment;
  const { pos } = layout(dangling);
  expectEqual(pos.get("a")!.col, 0, "an unknown dependency must not add depth");
});

test("impact of a leaf consumer is just itself", () => {
  const { impacted } = impactSet(ENV, "ethrpc");
  expectEqual([...impacted].sort(), ["ethrpc"]);
});

test("impact of a dependency includes everything above it", () => {
  const { impacted } = impactSet(ENV, "assethub");
  expectEqual([...impacted].sort(), ["assethub", "ethrpc"]);
});

test("impact of the relay reaches every chain and service above it", () => {
  const { impacted } = impactSet(ENV, "relay");
  expectEqual([...impacted].sort(), [
    "api",
    "assethub",
    "ethrpc",
    "people",
    "relay",
    "writer",
  ]);
  // Not the whole graph: `db` depends on nothing, so a relay bump does not
  // force a Postgres re-test. Reverse reachability, not "everything".
  expectTrue(!impacted.has("db"));
});

test("impact expands to everything sharing a build artifact", () => {
  // Bumping api necessarily bumps writer: same image, selected by command.
  const { seed, impacted } = impactSet(ENV, "api");
  expectEqual([...seed].sort(), ["api", "writer"]);
  expectTrue(impacted.has("writer"));
  expectTrue(!impacted.has("people"), "a dependency must not be pulled in");
});

test("impact is transitive", () => {
  const chain = {
    nodes: { a: { kind: "service" }, b: { kind: "service" }, c: { kind: "service" } },
    edges: { b: ["a"], c: ["b"] },
  } as unknown as Environment;
  const { impacted } = impactSet(chain, "a");
  expectEqual([...impacted].sort(), ["a", "b", "c"]);
});

test("impact of an unknown component is just that name", () => {
  const { impacted } = impactSet(ENV, "nope");
  expectEqual([...impacted], ["nope"]);
});
