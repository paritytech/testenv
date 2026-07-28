/**
 * Graph algorithms for the explorer: layering and impact.
 *
 * No DOM references, so this is unit-testable in isolation (`graph.test.ts`)
 * without a headless browser. Keeping the algorithms apart from the rendering is
 * what makes that possible.
 */

import type { Environment } from "./model";

/** Node box geometry, shared with the renderer. */
export const GRAPH_GEOMETRY = {
  COL_W: 208,
  ROW_H: 62,
  NODE_W: 168,
  NODE_H: 42,
  PAD_X: 24,
  PAD_Y: 28,
} as const;

export type Geometry = typeof GRAPH_GEOMETRY;

export const KINDS = [
  "relaychain",
  "parachain",
  "runtime",
  "service",
  "app",
  "job",
] as const;

export interface Position {
  x: number;
  y: number;
  col: number;
}

export interface Layout {
  pos: Map<string, Position>;
  width: number;
  height: number;
}

/**
 * Longest-path layering. A node's column is one past its deepest dependency, so
 * a producer always sits left of everything that consumes it. Within a column,
 * order by component kind then name, which keeps the chain layer together
 * instead of interleaving it with the services above.
 */
export function layout(env: Environment, geometry: Geometry = GRAPH_GEOMETRY): Layout {
  const { COL_W, ROW_H, NODE_W, NODE_H, PAD_X, PAD_Y } = geometry;
  const ids = Object.keys(env.nodes);
  const known = new Set(ids);
  const depth = new Map<string, number>();

  const resolve = (id: string, seen: Set<string>): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    // Cycle guard. Validation rejects cycles, so this only keeps a malformed
    // document from hanging the page.
    if (seen.has(id)) return 0;
    const deps = (env.edges[id] ?? []).filter((d) => d !== id && known.has(d));
    const next = new Set(seen).add(id);
    const d = deps.length ? 1 + Math.max(...deps.map((x) => resolve(x, next))) : 0;
    depth.set(id, d);
    return d;
  };
  ids.forEach((id) => resolve(id, new Set()));

  const kindRank = (id: string): number => {
    const i = (KINDS as readonly string[]).indexOf(env.nodes[id]!.kind);
    return i === -1 ? KINDS.length : i;
  };
  const ordered = [...ids].sort(
    (a, b) => kindRank(a) - kindRank(b) || a.localeCompare(b),
  );

  const columns = new Map<number, string[]>();
  for (const id of ordered) {
    const col = depth.get(id)!;
    const members = columns.get(col);
    if (members) members.push(id);
    else columns.set(col, [id]);
  }

  const pos = new Map<string, Position>();
  for (const [col, members] of columns) {
    members.forEach((id, row) => {
      pos.set(id, { x: PAD_X + col * COL_W, y: PAD_Y + row * ROW_H, col });
    });
  }

  const colCount = Math.max(...columns.keys()) + 1;
  const rowCount = Math.max(...[...columns.values()].map((m) => m.length));
  return {
    pos,
    width: PAD_X * 2 + colCount * COL_W - (COL_W - NODE_W),
    height: PAD_Y * 2 + rowCount * ROW_H - (ROW_H - NODE_H),
  };
}

export interface Impact {
  /** The component itself plus anything sharing its build artifact. */
  seed: Set<string>;
  /** Everything that has to be re-tested. */
  impacted: Set<string>;
}

/**
 * impacted(C) = {C} ∪ artifactGroup(C) ∪ {X : X transitively depends on C}
 *
 * Reverse reachability, so changing a dependency is expensive and changing a leaf
 * consumer is cheap. The seed also covers components that share a build artifact
 * and therefore cannot move independently.
 */
export function impactSet(env: Environment, id: string): Impact {
  const node = env.nodes[id];
  const seed = new Set<string>([id]);
  if (node?.group) {
    for (const [key, value] of Object.entries(env.nodes)) {
      if (value.group === node.group) seed.add(key);
    }
  }

  const reverse = new Map<string, string[]>();
  for (const [consumer, producers] of Object.entries(env.edges)) {
    for (const producer of producers) {
      const list = reverse.get(producer);
      if (list) list.push(consumer);
      else reverse.set(producer, [consumer]);
    }
  }

  const impacted = new Set(seed);
  const stack = [...seed];
  while (stack.length) {
    for (const dependent of reverse.get(stack.pop()!) ?? []) {
      if (!impacted.has(dependent)) {
        impacted.add(dependent);
        stack.push(dependent);
      }
    }
  }
  return { seed, impacted };
}
