"""Turn the YAML definitions into the data document the page consumes.

Pure functions over already-loaded documents, so this is unit-testable without
touching the filesystem or producing any markup. Nothing here emits markup.

Return types come from `shapes.py`, which is also what `web/model.d.ts` is derived
from — one declaration serving both sides. The annotations are documentation until
a type checker is wired up; `test_sitegen.py` enforces the same contract at
runtime by comparing emitted keys against the declarations.
"""

from __future__ import annotations

from collections import defaultdict

from _common import parse_refs

from .shapes import (
    ArtifactInfo,
    Capability,
    Component,
    Environment,
    Model,
    Node,
    Requirement,
)


def version_ref(spec: dict) -> str:
    """Render a `version:` value.

    Prefers the resolved digest, then the human ref, then a local path — a locally
    built artifact has no version but is still what is running.
    """
    v = spec.get("version")
    if isinstance(v, dict):
        if v.get("path"):
            return f"local:{v['path'].rsplit('/', 1)[-1]}"
        return str(v.get("resolved") or v.get("ref") or "—")
    return str(v or "—")


def recipe_chain_versions(env: dict, recipes: dict) -> dict:
    """Chain versions a `build` environment inherits from its recipe.

    For `build`, chain components carry no `version:` — the recipe owns it, since
    the artifact was constructed by those binaries. Keyed by paraId, with `None`
    for the relaychain.
    """
    art = (env.get("spec") or {}).get("artifact") or {}
    if art.get("producer") != "build":
        return {}
    rspec = (recipes.get(art.get("recipe") or "") or {}).get("spec") or {}
    out = {None: version_ref(rspec.get("relaychain") or {})}
    for para in rspec.get("parachains") or []:
        out[para.get("paraId")] = version_ref(para)
    return out


def artifact_summary(env: dict, recipes: dict) -> ArtifactInfo:
    """Producer, caching policy, and a one-line description of the source."""
    art = (env.get("spec") or {}).get("artifact") or {}
    producer = art.get("producer", "?")
    out = {
        "producer": producer,
        "policy": art.get("policy", "—"),
        "maxAge": art.get("maxAge", "—"),
        "detail": "",
        "steps": [],
        "hrmp": 0,
    }
    if producer == "bite":
        src = art.get("source") or {}
        relay = src.get("relay") or {}
        paras = src.get("parachains") or []
        out["detail"] = (
            f"{relay.get('network', '?')} @ {relay.get('at', 'latest')} "
            f"+ {len(paras)} parachain(s)"
        )
    else:
        name = art.get("recipe", "?")
        out["detail"] = f"recipe: {name}"
        rspec = (recipes.get(name) or {}).get("spec") or {}
        out["steps"] = [s.get("component") for s in (rspec.get("bootstrap") or [])]
        out["hrmp"] = len(rspec.get("hrmpChannels") or [])
    return out


def capability_list(specs: list) -> list[Capability]:
    return [
        {
            "name": c["name"],
            "protocol": c["protocol"],
            "port": c.get("port"),
            "browser": bool(c.get("browserReachable")),
        }
        for c in (specs or [])
    ]


def requirement_list(specs: list) -> list[Requirement]:
    return [
        {
            "name": r["name"],
            "capability": r.get("capability"),
            "structured": bool(r.get("structured")),
            "inject": r.get("inject", "env"),
        }
        for r in (specs or [])
    ]


def build_edges(env: dict, resolved: dict) -> dict:
    """`consumer -> [producers]`, from wiring references plus structural edges.

    Three sources, matching the validator:
      * every ${producer.capability} in a `wire:` block
      * every parachain depends on the relaychain, though nothing wires to it
      * explicit `after:` entries
    """
    instances = (env.get("spec") or {}).get("components") or {}
    edges: dict[str, set[str]] = defaultdict(set)

    relays = [
        n for n, c in resolved.items()
        if (c.get("spec") or {}).get("kind") == "relaychain"
    ]
    if relays:
        for name, comp in resolved.items():
            if (comp.get("spec") or {}).get("kind") == "parachain":
                edges[name].add(relays[0])

    for name, inst in instances.items():
        if name not in resolved:
            continue
        for value in (inst.get("wire") or {}).values():
            for ref in parse_refs(value):
                if not ref.is_instance and not ref.is_artifact and ref.target in resolved:
                    edges[name].add(ref.target)
        for after in ((resolved[name].get("spec") or {}).get("after") or []):
            if after in resolved:
                edges[name].add(after)

    return {k: sorted(v) for k, v in edges.items()}


def build_nodes(env: dict, resolved: dict, recipes: dict) -> dict[str, Node]:
    """One entry per component instance in this environment."""
    instances = (env.get("spec") or {}).get("components") or {}
    inherited = recipe_chain_versions(env, recipes)
    nodes = {}

    for name, comp in resolved.items():
        cspec = comp.get("spec") or {}
        art = cspec.get("artifact") or {}
        inst = instances[name]
        kind = cspec.get("kind", "?")
        para_id = inst.get("paraId") or (cspec.get("parachain") or {}).get("defaultParaId")

        # Chain versions come from the recipe for a `build` artifact.
        chain_kind = kind in ("relaychain", "parachain")
        from_recipe = chain_kind and inst.get("version") is None
        if from_recipe:
            version = inherited.get(None if kind == "relaychain" else para_id, "—")
        else:
            version = version_ref(inst)

        nodes[name] = {
            "id": name,
            "component": comp["metadata"]["name"],
            "kind": kind,
            "version": version,
            "fromRecipe": from_recipe,
            "hotswap": cspec.get("hotswapMethod") if cspec.get("hotswappable") else None,
            "group": cspec.get("artifactGroup"),
            "paraId": para_id,
            "owners": comp["metadata"].get("owners") or [],
            "repo": comp["metadata"].get("repo", ""),
            "description": (comp["metadata"].get("description") or "").strip(),
            "image": art.get("image"),
            "binary": art.get("binary"),
            "bundle": bool(art.get("bundle")),
            "scalable": cspec.get("scalable", True),
            "signing": bool(cspec.get("signingAccount")),
            "provides": capability_list(cspec.get("provides")),
            "requires": requirement_list(cspec.get("requires")),
            "expose": sorted((inst.get("expose") or {}).keys()),
        }

    return nodes


def build_environment(env: dict, components: dict, recipes: dict) -> Environment:
    spec = env.get("spec") or {}
    instances = spec.get("components") or {}
    resolved = {
        n: components[i["component"]]
        for n, i in instances.items()
        if i.get("component") in components
    }
    upgrade = spec.get("upgradePolicy") or {}

    return {
        "name": env["metadata"]["name"],
        "description": (env["metadata"].get("description") or "").strip(),
        "purpose": env["metadata"].get("purpose", ""),
        "stability": env["metadata"].get("stability", "—"),
        "cadence": env["metadata"].get("updateCadence", "—"),
        "qaGate": env["metadata"].get("qaGate") or [],
        "providers": (spec.get("defaults") or {}).get("providers") or [],
        "artifact": artifact_summary(env, recipes),
        "upgrade": {
            "cadence": upgrade.get("cadence", "—"),
            "enactor": upgrade.get("enactor", "—"),
            "blockers": upgrade.get("blockers") or [],
            "applyToRunningInstances": bool(upgrade.get("applyToRunningInstances")),
        },
        "nodes": build_nodes(env, resolved, recipes),
        "edges": build_edges(env, resolved),
    }


def recipe_usage(recipes: dict) -> dict[str, list[dict]]:
    """Components a recipe references while building an artifact.

    Runtimes and the chains they belong to are named by the recipe, not
    instantiated in an environment, so without this they would look unused.
    """
    out: dict[str, list[dict]] = defaultdict(list)

    def record(recipe_name: str, role: str, entry: dict) -> None:
        name = entry.get("component")
        if not name:
            return
        out[name].append(
            {
                "env": recipe_name,
                "as": role,
                "version": version_ref(entry),
                "source": "recipe",
            }
        )

    for recipe_name, recipe in recipes.items():
        rspec = recipe.get("spec") or {}
        relay = rspec.get("relaychain") or {}
        record(recipe_name, "relaychain", relay)
        if relay.get("runtime"):
            record(recipe_name, "relaychain runtime", relay["runtime"])
        for para in rspec.get("parachains") or []:
            role = f"para {para.get('paraId', '?')}"
            record(recipe_name, role, para)
            if para.get("runtime"):
                record(recipe_name, f"{role} runtime", para["runtime"])
        for step in rspec.get("bootstrap") or []:
            record(recipe_name, "bootstrap", step)
    return out


def build_catalogue(
    components: dict, environments: list, recipes: dict
) -> list[Component]:
    """Every component, with the environments and recipes that use it."""
    usage: dict[str, list[dict]] = defaultdict(list)
    for env in environments:
        for name, node in env["nodes"].items():
            usage[node["component"]].append(
                {
                    "env": env["name"],
                    "as": name,
                    "version": node["version"],
                    "source": "environment",
                }
            )
    for name, entries in recipe_usage(recipes).items():
        usage[name].extend(entries)

    out = []
    for cname in sorted(components):
        comp = components[cname]
        cspec = comp.get("spec") or {}
        art = cspec.get("artifact") or {}
        out.append({
            "name": cname,
            "kind": cspec.get("kind", "?"),
            "description": (comp["metadata"].get("description") or "").strip(),
            "owners": comp["metadata"].get("owners") or [],
            "repo": comp["metadata"].get("repo", ""),
            "image": art.get("image"),
            "binary": art.get("binary"),
            "bundle": bool(art.get("bundle")),
            "group": cspec.get("artifactGroup"),
            "scalable": cspec.get("scalable", True),
            "signing": bool(cspec.get("signingAccount")),
            "hotswap": cspec.get("hotswapMethod") if cspec.get("hotswappable") else None,
            "provides": capability_list(cspec.get("provides")),
            "requires": requirement_list(cspec.get("requires")),
            "usage": usage.get(cname, []),
        })
    return out


def build_model(components: dict, environments: dict, recipes: dict) -> Model:
    """The whole data document. Deterministic: no timestamps, sorted throughout."""
    envs = [
        build_environment(environments[name], components, recipes)
        for name in sorted(environments)
    ]
    return {
        "environments": envs,
        "components": build_catalogue(components, envs, recipes),
    }
