#!/usr/bin/env python3
"""Wiring, graph and cross-component invariants.

Findings here would otherwise surface as a failed spawn minutes into a k8s
deploy, or as a spawned environment pointing at the wrong chain.

Checks:
  1. every `component:` resolves to a components/<name>.yaml
  2. every ${target.capability.field} target exists, declares that capability,
     and the field is legal for its protocol
  3. every non-optional `requires` is bound by `wire:`
  4. every `wire:` key corresponds to a declared requirement
  5. a bound reference satisfies the requirement's declared capability
  6. no dependency cycles (and a printable topological order)
  7. replicas == 1 wherever the component declares `scalable: false`
  8. no two `signingAccount` components share a signing account
  9. fixed ports do not silently cap a `native` provider to one instance
 10. chain versions are pinned in the file the artifact producer makes canonical
 11. a fork's chainSpec references resolve, and are pinned to a commit
 12. a `build` environment only selects paraIds its recipe builds
"""

from __future__ import annotations

import re
import sys
from collections import defaultdict

from _common import (
    INSTANCE_FIELDS,
    ROOT,
    Problem,
    artifact_metadata_keys,
    capabilities_of,
    legal_fields,
    load_components,
    load_environments,
    load_recipes,
    parse_refs,
    report,
)

SIGNER_KEY_RE = re.compile(r"(SURI|SIGNER|SECRET_KEY)", re.IGNORECASE)


def check_environment(
    env_name: str, env: dict, components: dict, recipes: dict
) -> list[Problem]:
    problems: list[Problem] = []
    where = env.get("__path", env_name)
    spec = env.get("spec") or {}
    instances = spec.get("components") or {}
    artifact = spec.get("artifact") or {}
    art_keys = artifact_metadata_keys(env, recipes)

    # A `build` producer must point at a recipe that exists.
    if artifact.get("producer") == "build":
        recipe_name = artifact.get("recipe")
        if recipe_name not in recipes:
            problems.append(
                Problem(
                    where,
                    f"artifact.recipe '{recipe_name}' has no recipes/{recipe_name}/recipe.yaml "
                    f"(have: {sorted(recipes)})",
                )
            )

    # instance name -> component definition
    resolved: dict[str, dict] = {}
    for inst_name, inst in instances.items():
        comp_name = inst.get("component")
        comp = components.get(comp_name)
        if comp is None:
            problems.append(
                Problem(where, f"component '{inst_name}' references unknown component '{comp_name}'")
            )
            continue
        # Bootstrap jobs belong to artifact production, not to an environment.
        # Spawning is restore-then-wire; nothing runs once at spawn time.
        if (comp.get("spec") or {}).get("kind") == "job":
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' is a `job` component. Jobs run during artifact production "
                    f"only — move it to the ArtifactRecipe's `bootstrap` list",
                )
            )
        resolved[inst_name] = comp

    edges: dict[str, set[str]] = defaultdict(set)

    # Structural edge: every parachain depends on the relaychain, even though
    # nothing wires to it. Without it the graph would report that a relay bump
    # does not affect the parachains. zombienet handles spawn ordering itself;
    # this edge is only for the dependency graph.
    relays = [
        n for n, c in resolved.items() if (c.get("spec") or {}).get("kind") == "relaychain"
    ]
    if len(relays) > 1:
        problems.append(
            Problem(where, f"more than one relaychain component: {relays}")
        )
    if relays:
        for inst_name, comp in resolved.items():
            if (comp.get("spec") or {}).get("kind") == "parachain":
                edges[inst_name].add(relays[0])

    for inst_name, inst in instances.items():
        comp = resolved.get(inst_name)
        if comp is None:
            continue
        cspec = comp.get("spec") or {}
        requirements = {r["name"]: r for r in (cspec.get("requires") or [])}
        wire = inst.get("wire") or {}

        # (3) unbound requirements
        for req_name, req in requirements.items():
            if req_name not in wire and not req.get("optional"):
                problems.append(
                    Problem(
                        where,
                        f"'{inst_name}' does not bind required '{req_name}' "
                        f"(capability: {req.get('capability') or 'structured'})",
                    )
                )

        # (4) wire keys that are not declared requirements
        for key in wire:
            if key not in requirements:
                problems.append(
                    Problem(
                        where,
                        f"'{inst_name}' wires '{key}', which component "
                        f"'{comp['metadata']['name']}' does not declare in `requires`",
                    )
                )

        # (2) + (5) reference validity
        for key, value in wire.items():
            req = requirements.get(key)
            for ref in parse_refs(value):
                if ref.is_instance:
                    if ref.field not in INSTANCE_FIELDS:
                        problems.append(
                            Problem(
                                where,
                                f"'{inst_name}.{key}': {ref} — unknown instance field "
                                f"'{ref.field}' (expected one of {sorted(INSTANCE_FIELDS)})",
                            )
                        )
                    continue

                if ref.is_artifact:
                    # Resolves against `spec.artifact.metadata` for a bite
                    # artifact, or the recipe's `publishes` for a built one.
                    if ref.path not in art_keys:
                        problems.append(
                            Problem(
                                where,
                                f"'{inst_name}.{key}': {ref} — '{ref.path}' is not declared in "
                                f"artifact.metadata nor published by the recipe "
                                f"(have: {sorted(art_keys) or 'nothing'})",
                            )
                        )
                    continue

                target = resolved.get(ref.target)
                if target is None:
                    problems.append(
                        Problem(
                            where,
                            f"'{inst_name}.{key}': {ref} — no component '{ref.target}' "
                            f"in this environment",
                        )
                    )
                    continue

                edges[inst_name].add(ref.target)

                caps = capabilities_of(target)
                cap = caps.get(ref.capability)
                if cap is None:
                    problems.append(
                        Problem(
                            where,
                            f"'{inst_name}.{key}': {ref} — component '{ref.target}' does not "
                            f"provide '{ref.capability}' (provides: {sorted(caps) or 'nothing'})",
                        )
                    )
                    continue

                allowed = legal_fields(cap)
                if ref.field is not None and ref.field not in allowed:
                    problems.append(
                        Problem(
                            where,
                            f"'{inst_name}.{key}': {ref} — field '{ref.field}' not legal for "
                            f"protocol '{cap['protocol']}' (allowed: {sorted(allowed) or 'none'})",
                        )
                    )

                # (5) the bound capability must be the one the requirement asked for
                want = (req or {}).get("capability")
                if want and ref.capability != want and not (req or {}).get("structured"):
                    problems.append(
                        Problem(
                            where,
                            f"'{inst_name}.{key}': requires capability '{want}' but is bound to "
                            f"'{ref.capability}' of '{ref.target}'",
                        )
                    )

        # ordering-only edges
        for after in (cspec.get("after") or []):
            if after in resolved:
                edges[inst_name].add(after)

        # (7) scalability is a correctness constraint for some components
        replicas = inst.get("replicas", 1)
        if cspec.get("scalable") is False and replicas > 1:
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' sets replicas={replicas} but component "
                    f"'{comp['metadata']['name']}' declares scalable: false — more than one "
                    f"instance corrupts its nonce lane",
                )
            )

    # (8) signing-account collisions across components
    signers: dict[str, list[str]] = defaultdict(list)
    for inst_name, inst in instances.items():
        comp = resolved.get(inst_name)
        if comp is None or not (comp.get("spec") or {}).get("signingAccount"):
            continue
        merged = dict((comp["spec"].get("config") or {}))
        merged.update(inst.get("config") or {})
        for key, value in merged.items():
            if SIGNER_KEY_RE.search(key) and value:
                signers[str(value)].append(f"{inst_name}.{key}")
    for account, holders in signers.items():
        if len(holders) > 1:
            problems.append(
                Problem(
                    where,
                    f"signing account '{account}' is shared by {holders} — two signers on one "
                    f"account race on the same nonce lane",
                )
            )

    # (7b) chain-component version ownership depends on the producer.
    #
    #   build — the artifact was constructed by those binaries and their versions
    #           are part of its key, so the recipe owns them.
    #   bite  — the artifact is state; the binary replaying it is a spawn-time
    #           choice, so the environment owns it.
    #
    # Services and apps are never baked into an artifact and always pin here.
    producer = artifact.get("producer")
    for inst_name, inst in instances.items():
        comp = resolved.get(inst_name)
        if comp is None:
            continue
        if (comp.get("spec") or {}).get("kind") not in ("relaychain", "parachain"):
            continue
        has_version = inst.get("version") is not None
        if producer == "build" and has_version:
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' pins a version, but this environment builds its artifact from "
                    f"recipe '{artifact.get('recipe')}', which already fixes chain versions — "
                    f"remove it here or change it in the recipe",
                )
            )
        elif producer == "bite" and not has_version:
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' pins no version. For a bite artifact the binary replaying the "
                    f"forked state is chosen here, so it has to be explicit",
                )
            )

    # (7c) a fork's chainspec references must be resolvable.
    #
    # zombie-bite generates specs only for the system chains it knows by name; a
    # `custom` parachain must be handed one. A path that does not exist, or an
    # unpinned URL, only fails hours into a bite — and an unpinned reference makes
    # the artifact non-reproducible, because paritytech/chainspecs tracks
    # development branches and refreshes weekly.
    for para in ((artifact.get("source") or {}).get("parachains") or []):
        chain_spec = para.get("chainSpec")
        name = para.get("name", "?")
        if not chain_spec:
            problems.append(
                Problem(
                    where,
                    f"fork parachain '{name}' has no chainSpec; zombie-bite cannot "
                    f"generate one for a non-built-in parachain",
                )
            )
            continue
        if chain_spec.startswith(("http://", "https://")):
            if "/chainspecs/" in chain_spec and not re.search(r"/[0-9a-f]{40}/", chain_spec):
                problems.append(
                    Problem(
                        where,
                        f"fork parachain '{name}' references paritytech/chainspecs "
                        f"without a commit pin — that repo tracks development "
                        f"branches and refreshes weekly, so the artifact would not "
                        f"be reproducible",
                    )
                )
        elif not (ROOT / chain_spec).exists():
            problems.append(
                Problem(
                    where,
                    f"fork parachain '{name}' chainSpec '{chain_spec}' does not exist",
                )
            )

    # (7d) locally built artifacts, and runtime overrides.
    providers_declared = (spec.get("defaults") or {}).get("providers") or []
    remote = [p for p in providers_declared if p in ("k8s", "docker")]

    def check_local_path(version, what: str) -> None:
        """A path only resolves on the machine that built it."""
        if isinstance(version, dict) and version.get("path") and remote:
            problems.append(
                Problem(
                    where,
                    f"{what} uses a local path '{version['path']}', but this environment "
                    f"enables {remote} — env-manager on a cluster cannot read a "
                    f"developer's filesystem. Publish the build and use `ref`",
                )
            )

    for inst_name, inst in instances.items():
        check_local_path(inst.get("version"), f"'{inst_name}'")

        override = inst.get("runtimeOverride")
        if not override:
            continue

        rname = override.get("component")
        rcomp = components.get(rname)
        if rcomp is None:
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' runtimeOverride references unknown component '{rname}'",
                )
            )
        elif (rcomp.get("spec") or {}).get("kind") != "runtime":
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' runtimeOverride '{rname}' has kind "
                    f"'{(rcomp.get('spec') or {}).get('kind')}' — it must be a `runtime` "
                    f"component",
                )
            )

        comp = resolved.get(inst_name)
        if comp and (comp.get("spec") or {}).get("kind") not in ("relaychain", "parachain"):
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' is not a chain, so a runtimeOverride means nothing",
                )
            )

        check_local_path(override.get("version"), f"'{inst_name}' runtimeOverride")

        # `in-artifact` re-bites, which costs hours. Say so rather than let someone
        # discover it from a stalled spawn.
        if override.get("apply") == "in-artifact" and artifact.get("producer") == "bite":
            problems.append(
                Problem(
                    where,
                    f"'{inst_name}' runtimeOverride uses apply: in-artifact, which changes "
                    f"the artifact key — every spawn re-syncs the source chain instead of "
                    f"hitting the cache. Use at-spawn unless the fork must never run the "
                    f"inherited runtime",
                    error=False,
                )
            )

    # (8b) components sharing a build artifact are one release unit
    groups: dict[str, dict[str, str]] = defaultdict(dict)
    for inst_name, inst in instances.items():
        comp = resolved.get(inst_name)
        if comp is None:
            continue
        group = (comp.get("spec") or {}).get("artifactGroup")
        if not group:
            continue
        version = inst.get("version")
        if isinstance(version, dict):
            # A local path is as much a version as a ref, and reads better than None
            # when the two forms are mixed within a group.
            ref = version.get("resolved") or version.get("ref") or version.get("path")
        else:
            ref = version
        groups[group][inst_name] = str(ref)
    for group, members in groups.items():
        if len(set(members.values())) > 1:
            problems.append(
                Problem(
                    where,
                    f"artifactGroup '{group}' is pinned to differing versions {members} — "
                    f"these components share one build artifact and cannot be versioned "
                    f"independently",
                )
            )

    # (9b) a binary-only component cannot be deployed to k8s
    providers = ((spec.get("defaults") or {}).get("providers") or [])
    if any(p in providers for p in ("k8s", "docker")):
        for inst_name, comp in resolved.items():
            comp_spec = comp.get("spec") or {}
            # A runtime is a wasm blob a chain consumes, not a deployed process, so
            # having no image says nothing about whether it works on k8s.
            if comp_spec.get("kind") == "runtime":
                continue
            comp_artifact = comp_spec.get("artifact") or {}
            if not comp_artifact.get("image") and not comp_artifact.get("bundle"):
                problems.append(
                    Problem(
                        where,
                        f"'{inst_name}' ({comp['metadata']['name']}) has no container image, but "
                        f"this environment enables {[p for p in providers if p in ('k8s','docker')]} "
                        f"— it can only be spawned natively until an image is published",
                        error=False,
                    )
                )

    # (9) fixed ports vs native concurrency
    if "native" in providers:
        for inst_name, inst in instances.items():
            for node in (inst.get("nodes") or []):
                if node.get("ports"):
                    problems.append(
                        Problem(
                            where,
                            f"'{inst_name}.nodes[{node.get('name')}]' pins explicit ports while "
                            f"the environment allows the 'native' provider — this caps the host "
                            f"at one concurrent instance",
                            error=False,
                        )
                    )

    # (10) a built environment's components must exist in its recipe's topology
    if artifact.get("producer") == "build":
        recipe = recipes.get(artifact.get("recipe") or "")
        if recipe:
            rspec = recipe.get("spec") or {}
            recipe_paras = {
                p.get("paraId") for p in (rspec.get("parachains") or [])
            }
            for inst_name, inst in instances.items():
                comp = resolved.get(inst_name)
                if comp is None or (comp.get("spec") or {}).get("kind") != "parachain":
                    continue
                pid = inst.get("paraId") or (
                    (comp["spec"].get("parachain") or {}).get("defaultParaId")
                )
                if pid not in recipe_paras:
                    problems.append(
                        Problem(
                            where,
                            f"'{inst_name}' selects paraId {pid}, which recipe "
                            f"'{artifact.get('recipe')}' does not build "
                            f"(builds: {sorted(x for x in recipe_paras if x is not None)})",
                        )
                    )

    # (6) cycles + topological order
    order, cycle = topo_sort(set(resolved), edges)
    if cycle:
        problems.append(Problem(where, f"dependency cycle: {' -> '.join(cycle)}"))
    else:
        print(f"  {env_name}: start order = {' → '.join(order)}")

    return problems


def topo_sort(nodes: set[str], edges: dict[str, set[str]]):
    """Kahn's algorithm over `consumer -> {producers}`; producers start first."""
    state: dict[str, int] = {}
    order: list[str] = []

    def visit(n: str, path: list[str]):
        if state.get(n) == 2:
            return None
        if state.get(n) == 1:
            return path[path.index(n):] + [n]
        state[n] = 1
        for dep in sorted(edges.get(n, ())):
            if dep not in nodes:
                continue
            cyc = visit(dep, path + [n])
            if cyc:
                return cyc
        state[n] = 2
        order.append(n)
        return None

    for n in sorted(nodes):
        cyc = visit(n, [])
        if cyc:
            return [], cyc
    return order, None


def check_recipe(name: str, recipe: dict, components: dict) -> list[Problem]:
    """Recipes own chain topology and the ordered bootstrap sequence."""
    problems: list[Problem] = []
    where = recipe.get("__path", name)
    spec = recipe.get("spec") or {}

    chains: dict[str, dict] = {}
    relay = spec.get("relaychain") or {}
    if relay.get("component") in components:
        chains["relay"] = components[relay["component"]]
    elif relay.get("component"):
        problems.append(
            Problem(where, f"relaychain references unknown component '{relay.get('component')}'")
        )

    para_ids: set[int] = set()
    for para in spec.get("parachains") or []:
        cname = para.get("component")
        if cname not in components:
            problems.append(
                Problem(where, f"parachain references unknown component '{cname}'")
            )
            continue
        chains[cname] = components[cname]
        if para.get("paraId") is not None:
            if para["paraId"] in para_ids:
                problems.append(
                    Problem(where, f"duplicate paraId {para['paraId']}")
                )
            para_ids.add(para["paraId"])

    # HRMP channels must reference parachains this recipe actually builds.
    for ch in spec.get("hrmpChannels") or []:
        for side in ("sender", "recipient"):
            if ch.get(side) not in para_ids:
                problems.append(
                    Problem(
                        where,
                        f"hrmpChannel {side}={ch.get(side)} is not a parachain this recipe "
                        f"builds (builds: {sorted(para_ids)})",
                    )
                )

    # A chain's `runtime:` must name a component whose kind is actually `runtime`.
    # Pointing it at a node image would silently produce an unbootable artifact.
    chain_entries = [("relaychain", spec.get("relaychain") or {})]
    chain_entries += [("parachain", para) for para in (spec.get("parachains") or [])]
    for label, entry in chain_entries:
        runtime = entry.get("runtime")
        if not runtime:
            continue
        rname = runtime.get("component")
        rcomp = components.get(rname)
        if rcomp is None:
            problems.append(
                Problem(where, f"{label} runtime references unknown component '{rname}'")
            )
        elif (rcomp.get("spec") or {}).get("kind") != "runtime":
            problems.append(
                Problem(
                    where,
                    f"{label} runtime '{rname}' has kind "
                    f"'{(rcomp.get('spec') or {}).get('kind')}' — it must be a `runtime` "
                    f"component, not the node",
                )
            )

    # Bootstrap steps must be `job` components, and `publishes` must point at a
    # capability one of them actually provides.
    step_caps: dict[str, set[str]] = {}
    for step in spec.get("bootstrap") or []:
        cname = step.get("component")
        comp = components.get(cname)
        if comp is None:
            problems.append(
                Problem(where, f"bootstrap step references unknown component '{cname}'")
            )
            continue
        if (comp.get("spec") or {}).get("kind") != "job":
            problems.append(
                Problem(
                    where,
                    f"bootstrap step '{cname}' has kind "
                    f"'{(comp.get('spec') or {}).get('kind')}' — bootstrap steps must be `job` "
                    f"components, which run once and must exit zero",
                )
            )
        step_caps[cname] = set(capabilities_of(comp))

    for key, pub in (spec.get("publishes") or {}).items():
        src = str(pub.get("from", ""))
        if "." not in src:
            problems.append(
                Problem(where, f"publishes.{key}.from '{src}' must be <step>.<capability>")
            )
            continue
        step, cap = src.rsplit(".", 1)
        if step not in step_caps:
            problems.append(
                Problem(
                    where,
                    f"publishes.{key} reads from '{step}', which is not a bootstrap step "
                    f"(steps: {sorted(step_caps)})",
                )
            )
        elif cap not in step_caps[step]:
            problems.append(
                Problem(
                    where,
                    f"publishes.{key} reads '{cap}' from '{step}', which does not provide it "
                    f"(provides: {sorted(step_caps[step]) or 'nothing'})",
                )
            )

    return problems


def main() -> int:
    components = load_components()
    environments = load_environments()
    recipes = load_recipes()
    problems: list[Problem] = []

    for name, recipe in recipes.items():
        problems += check_recipe(name, recipe, components)

    for name, env in environments.items():
        problems += check_environment(name, env, components, recipes)

    return report(problems, "wiring")


if __name__ == "__main__":
    sys.exit(main())
