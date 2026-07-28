#!/usr/bin/env python3
"""Render an environment's dependency graph as Graphviz DOT.

    just graph paseo-next-v2 | dot -Tsvg > paseo-next-v2.svg

Edges point consumer → producer, which is also the reverse of start order:
producers start first. Node shape encodes component kind, so the chain layer is
visually distinct from the service layer.
"""

from __future__ import annotations

import sys

from _common import load_components, load_environments
from impact import build_edges

SHAPES = {
    "relaychain": ("box3d", "#c8e6c9"),
    "parachain": ("box", "#dcedc8"),
    "service": ("ellipse", "#bbdefb"),
    "app": ("component", "#ffe0b2"),
    "job": ("diamond", "#f8bbd0"),
}


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: graph.py <environment>", file=sys.stderr)
        return 2
    env_name = sys.argv[1]

    components = load_components()
    environments = load_environments()
    env = environments.get(env_name)
    if env is None:
        print(f"unknown environment '{env_name}' (have: {sorted(environments)})", file=sys.stderr)
        return 1

    edges, resolved = build_edges(env, components)
    instances = (env.get("spec") or {}).get("components") or {}
    origin = ((env.get("spec") or {}).get("origin") or {}).get("kind", "?")

    print("digraph testenv {")
    print("  rankdir=LR;")
    print('  node [style=filled, fontname="Helvetica", fontsize=10];')
    print(f'  label="{env_name} (origin: {origin})";')
    print("  labelloc=t;")

    for name in sorted(resolved):
        spec = resolved[name].get("spec") or {}
        shape, fill = SHAPES.get(spec.get("kind"), ("ellipse", "#eeeeee"))
        version = instances[name].get("version")
        ref = version.get("ref") if isinstance(version, dict) else version
        group = spec.get("artifactGroup")
        suffix = f"\\n[{group}]" if group else ""
        print(
            f'  "{name}" [shape={shape}, fillcolor="{fill}", '
            f'label="{name}\\n{ref or "?"}{suffix}"];'
        )

    for consumer in sorted(edges):
        for producer in sorted(edges[consumer]):
            print(f'  "{consumer}" -> "{producer}";')

    print("}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
