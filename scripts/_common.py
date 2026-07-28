"""Shared loading and reference-parsing helpers for the testenv validators.

Requires: pyyaml, jsonschema  (pip install pyyaml jsonschema)
"""

from __future__ import annotations

import re
import sys
from collections import defaultdict
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
COMPONENTS_DIR = ROOT / "components"
ENVIRONMENTS_DIR = ROOT / "environments"
BUILDS_DIR = ROOT / "builds"
SCHEMAS_DIR = ROOT / "schemas"

# ${component.capability[.field]} | ${instance.field} | ${artifact.<path>}
REF_RE = re.compile(r"\$\{([A-Za-z0-9_.-]+)\}")

INSTANCE_FIELDS = {"id", "name", "namespace", "baseDir", "domain"}

# `artifact` and `instance` are reserved reference targets, not components.
RESERVED_TARGETS = {"instance", "artifact"}

# Fields legal on a socket-shaped capability.
SOCKET_FIELDS = {"url", "publicUrl", "host", "port", "scheme", "path"}
# Fields legal on an `artifact` capability (a generated file env-manager serves).
ARTIFACT_FIELDS = {"url", "publicUrl", "path"}
# A `value` capability renders to a bare string; it takes no field.
VALUE_FIELDS: set[str] = set()

SOCKET_PROTOCOLS = {"ws", "wss", "http", "https", "p2p", "postgres", "ipfs"}


class Problem:
    """A validation finding. `error=False` means warn-only (forward compat)."""

    def __init__(self, where: str, message: str, error: bool = True):
        self.where = where
        self.message = message
        self.error = error

    def __str__(self) -> str:
        tag = "error" if self.error else "warn "
        return f"  {tag}  {self.where}: {self.message}"


class Ref:
    """One parsed ${...} reference."""

    def __init__(self, raw: str, target: str, capability: str | None, field: str | None):
        self.raw = raw
        self.target = target
        self.capability = capability
        self.field = field

    @property
    def is_instance(self) -> bool:
        return self.target == "instance"

    @property
    def is_artifact(self) -> bool:
        return self.target == "artifact"

    @property
    def path(self) -> str:
        """Dotted path after the target, for `${artifact.<path>}` lookups."""
        return self.raw.split(".", 1)[1] if "." in self.raw else ""

    def __repr__(self) -> str:
        return f"${{{self.raw}}}"


def parse_refs(value) -> list[Ref]:
    """Collect every ${...} reference in a scalar, list, or dict, recursively.

    References may be embedded in a larger string (e.g. "previewnet @ ${instance.id}"),
    so this scans rather than matching whole values.
    """
    refs: list[Ref] = []

    def walk(v):
        if isinstance(v, str):
            for raw in REF_RE.findall(v):
                parts = raw.split(".")
                if parts[0] in RESERVED_TARGETS:
                    refs.append(
                        Ref(raw, parts[0], None, parts[1] if len(parts) > 1 else None)
                    )
                elif len(parts) == 2:
                    refs.append(Ref(raw, parts[0], parts[1], None))
                elif len(parts) >= 3:
                    refs.append(Ref(raw, parts[0], parts[1], ".".join(parts[2:])))
                else:
                    refs.append(Ref(raw, parts[0], None, None))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    walk(value)
    return refs


def load_yaml(path: Path):
    with path.open() as fh:
        return yaml.safe_load(fh)


def load_components() -> dict[str, dict]:
    """name -> component document."""
    out: dict[str, dict] = {}
    for path in sorted(COMPONENTS_DIR.glob("*.yaml")):
        doc = load_yaml(path)
        name = (doc.get("metadata") or {}).get("name") or path.stem
        doc["__path"] = str(path.relative_to(ROOT))
        out[name] = doc
    return out


def load_environments() -> dict[str, dict]:
    """name -> environment document."""
    out: dict[str, dict] = {}
    for path in sorted(ENVIRONMENTS_DIR.glob("*/env.yaml")):
        doc = load_yaml(path)
        name = (doc.get("metadata") or {}).get("name") or path.parent.name
        doc["__path"] = str(path.relative_to(ROOT))
        out[name] = doc
    return out


def load_builds() -> dict[str, dict]:
    """name -> artifact-build document."""
    out: dict[str, dict] = {}
    if not BUILDS_DIR.exists():
        return out
    for path in sorted(BUILDS_DIR.glob("*/build.yaml")):
        doc = load_yaml(path)
        name = (doc.get("metadata") or {}).get("name") or path.parent.name
        doc["__path"] = str(path.relative_to(ROOT))
        out[name] = doc
    return out


def artifact_metadata_keys(env: dict, builds: dict[str, dict]) -> set[str]:
    """Dotted keys a `${artifact.<path>}` reference may resolve to.

    Two producers, one namespace: a `bite` artifact declares inherited values
    under `spec.artifact.metadata`, a `build` artifact declares them in its
    build spec's `publishes`. Consumers cannot tell the difference, which is the
    whole point of modelling origin as an artifact producer.
    """
    artifact = ((env.get("spec") or {}).get("artifact")) or {}
    keys: set[str] = set()

    def flatten(node, prefix=""):
        if isinstance(node, dict):
            for k, v in node.items():
                key = f"{prefix}{k}"
                keys.add(key)
                flatten(v, f"{key}.")

    flatten(artifact.get("metadata") or {})

    build_spec = builds.get(artifact.get("build") or "")
    if build_spec:
        for key in ((build_spec.get("spec") or {}).get("publishes") or {}):
            keys.add(key)
            # `dotns.registry` also makes `dotns` a valid prefix.
            parts = key.split(".")
            for i in range(1, len(parts)):
                keys.add(".".join(parts[:i]))

    return keys


def capabilities_of(component: dict) -> dict[str, dict]:
    """capability name -> capability spec, for one component definition."""
    return {c["name"]: c for c in (component.get("spec", {}).get("provides") or [])}


def legal_fields(capability: dict) -> set[str]:
    """Which `.field` suffixes this capability accepts."""
    protocol = capability.get("protocol")
    extra = set(capability.get("fields") or [])
    if protocol in SOCKET_PROTOCOLS:
        return SOCKET_FIELDS | extra
    if protocol == "artifact":
        return ARTIFACT_FIELDS | extra
    if protocol == "value":
        return VALUE_FIELDS | extra
    return SOCKET_FIELDS | extra


def report(problems: list[Problem], subject: str) -> int:
    """Print findings; return process exit code."""
    errors = [p for p in problems if p.error]
    warns = [p for p in problems if not p.error]

    for p in problems:
        print(str(p), file=sys.stderr)

    if errors:
        print(f"\n{subject}: {len(errors)} error(s), {len(warns)} warning(s)", file=sys.stderr)
        return 1
    if warns:
        print(f"\n{subject}: ok ({len(warns)} warning(s))")
        return 0
    print(f"{subject}: ok")
    return 0


def resolve_instances(env: dict, components: dict) -> dict[str, dict]:
    """Instance name -> its component definition, skipping unknown components.

    Callers that need to report an unknown `component:` do that themselves; this
    just gives the resolvable subset so graph building never has to guard.
    """
    instances = (env.get("spec") or {}).get("components") or {}
    return {
        name: components[inst["component"]]
        for name, inst in instances.items()
        if inst.get("component") in components
    }


def build_edges(env: dict, resolved: dict[str, dict]) -> dict[str, list[str]]:
    """The dependency graph for one environment: `consumer -> [producers]`.

    The single definition of what a dependency is, shared by the validator, the
    impact tool and the explorer — three copies used to derive this separately, and
    a rule change had to be found in all of them.

    Two sources:

      * data edges — every ${producer.capability} in a `wire:` block. The wiring is
        the dependency, so there is no separate graph to keep in sync.
      * the structural edge — every parachain depends on the relaychain. Nothing
        wires them, but a relay bump plainly affects them, and without this edge
        impact analysis reports that the most expensive change in the stack affects
        nothing.
    """
    instances = (env.get("spec") or {}).get("components") or {}
    edges: dict[str, set[str]] = defaultdict(set)

    relays = [
        name
        for name, comp in resolved.items()
        if (comp.get("spec") or {}).get("kind") == "relaychain"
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

    return {name: sorted(targets) for name, targets in edges.items()}
