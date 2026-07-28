#!/usr/bin/env python3
"""Which components (and therefore tests) a version bump would affect.

    just impact paseo-next-v2 eth-rpc

The rule is REVERSE reachability:

    impacted(C) = {C} ∪ artifactGroup(C) ∪ {X : X transitively depends on C}

Note the direction — the intuition inverts. Changing a DEPENDENCY is expensive
(everything above it must be re-tested); changing a LEAF CONSUMER is cheap.

`artifactGroup` matters because some components are not independently
versionable: identity-api, identity-chain-writer and username-indexer are nine
binaries in a single image, so bumping one bumps all of them.
"""

from __future__ import annotations

import sys
from collections import defaultdict

from _common import (
    capabilities_of,
    load_components,
    load_environments,
    parse_refs,
)


def build_edges(env: dict, components: dict) -> tuple[dict[str, set[str]], dict[str, dict]]:
    """consumer -> {producers}, plus the resolved instance->component map."""
    instances = (env.get("spec") or {}).get("components") or {}
    resolved = {
        n: components[i["component"]]
        for n, i in instances.items()
        if i.get("component") in components
    }
    edges: dict[str, set[str]] = defaultdict(set)

    relays = [n for n, c in resolved.items() if (c.get("spec") or {}).get("kind") == "relaychain"]
    for name, comp in resolved.items():
        if (comp.get("spec") or {}).get("kind") == "parachain" and relays:
            edges[name].add(relays[0])

    for name, inst in instances.items():
        for value in (inst.get("wire") or {}).values():
            for ref in parse_refs(value):
                if not ref.is_instance and ref.target in resolved:
                    edges[name].add(ref.target)
        for after in ((resolved.get(name) or {}).get("spec") or {}).get("after") or []:
            if after in resolved:
                edges[name].add(after)

    return edges, resolved


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: impact.py <environment> <component>", file=sys.stderr)
        return 2
    env_name, target = sys.argv[1], sys.argv[2]

    components = load_components()
    environments = load_environments()
    env = environments.get(env_name)
    if env is None:
        print(f"unknown environment '{env_name}' (have: {sorted(environments)})", file=sys.stderr)
        return 1

    edges, resolved = build_edges(env, components)
    if target not in resolved:
        print(
            f"'{target}' is not a component of '{env_name}' (have: {sorted(resolved)})",
            file=sys.stderr,
        )
        return 1

    # Seed with the target plus everything sharing its build artifact.
    group = ((resolved[target].get("spec") or {}).get("artifactGroup"))
    seed = {target}
    if group:
        seed |= {
            n
            for n, c in resolved.items()
            if (c.get("spec") or {}).get("artifactGroup") == group
        }

    # Reverse reachability: who depends on anything in the set, transitively.
    reverse: dict[str, set[str]] = defaultdict(set)
    for consumer, producers in edges.items():
        for p in producers:
            reverse[p].add(consumer)

    impacted = set(seed)
    frontier = list(seed)
    while frontier:
        node = frontier.pop()
        for dependent in reverse.get(node, ()):
            if dependent not in impacted:
                impacted.add(dependent)
                frontier.append(dependent)

    unaffected = sorted(set(resolved) - impacted)

    print(f"environment: {env_name}")
    print(f"bumping:     {target}")
    if group:
        siblings = sorted(seed - {target})
        if siblings:
            print(f"artifactGroup '{group}' — not independently versionable, so also bumped:")
            for s in siblings:
                print(f"  · {s}")
    print(f"\nimpacted ({len(impacted)}) — these must be re-tested:")
    for n in sorted(impacted):
        why = "changed" if n in seed else "depends on it"
        print(f"  ✗ {n:<24} ({why})")
    print(f"\nunaffected ({len(unaffected)}) — safe to skip:")
    for n in unaffected:
        print(f"  · {n}")

    print(
        "\nretest = every test whose `exercises:` intersects the impacted set."
        "\n(Test declarations live in the central test repo; see design doc §4.4.)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
