"""The data contract, declared once.

Note `Optional[X]` rather than `X | None`: these annotations are evaluated at
runtime by `get_type_hints`, and PEP 604 unions only became evaluatable in 3.10.

These `TypedDict`s are the single source of truth for the document `model.py`
produces and `web/` consumes:

  * `model.py` annotates its builders with them, so a type checker sees the Python
    side;
  * `gen-types.py` introspects them to emit `web/model.d.ts`, so TypeScript sees
    the same shape.

Adding a field means editing this file and the builder that fills it — not a
third, parallel declaration. `Doc[...]` attaches the comment that ends up in the
generated `.d.ts`.
"""

from __future__ import annotations

from typing import Annotated, Literal, Optional, TypedDict, TypeVar

T = TypeVar("T")

#: Field documentation, carried through to the generated TypeScript.
Doc = Annotated

Kind = Literal["relaychain", "parachain", "runtime", "service", "app", "job"]
HotswapMethod = Literal["runtime-upgrade", "redeploy", "restart", "none"]
Producer = Literal["bite", "build"]


class Capability(TypedDict):
    """An endpoint a component offers, addressable through wiring."""

    name: str
    protocol: str
    port: Annotated[Optional[int], "Absent for `artifact` and `value` protocols."]
    browser: Annotated[bool, "Needs a public ingress with TLS."]


class Requirement(TypedDict):
    """A capability a component needs, bound by the environment."""

    name: Annotated[str, "Binding key; for `inject: env`, the variable name."]
    capability: Annotated[Optional[str], "Null when `structured` is true."]
    structured: Annotated[bool, "A config document rather than one endpoint."]
    inject: str


class Usage(TypedDict):
    """Where a component is used, and at which version."""

    env: str
    as_: Annotated[str, "Name within that environment or recipe."]
    version: str
    source: Annotated[
        Literal["environment", "recipe"],
        "`recipe` covers chains and runtimes referenced while BUILDING an artifact "
        "rather than instantiated in an environment — a runtime is only ever the "
        "former.",
    ]


class ArtifactInfo(TypedDict):
    """How an environment's chain-state artifact is produced and cached."""

    producer: Producer
    policy: Annotated[str, "require-cached | allow-produce | always-produce."]
    maxAge: str
    detail: Annotated[str, "One-line description of the source."]
    steps: Annotated[list[str], "Bootstrap steps; `build` only."]
    hrmp: Annotated[int, "HRMP channels the recipe opens; `build` only."]


class UpgradeInfo(TypedDict):
    """Governs the automated env-update pull request, not running instances."""

    cadence: str
    enactor: str
    blockers: list[str]
    applyToRunningInstances: Annotated[
        bool, "Policy only; per-component feasibility is `Node.hotswap`."
    ]


class Node(TypedDict):
    """One component instance inside an environment."""

    id: Annotated[str, "Name within the environment."]
    component: Annotated[str, "Which component definition this instantiates."]
    kind: Kind
    version: str
    fromRecipe: Annotated[
        bool,
        "True when a `build` artifact's recipe fixes this version, so the "
        "environment does not pin it.",
    ]
    hotswap: Annotated[Optional[HotswapMethod], "Null when a respawn is required."]
    group: Annotated[Optional[str], "artifactGroup: components that bump together."]
    paraId: Optional[int]
    owners: list[str]
    repo: str
    description: str
    image: Optional[str]
    binary: Optional[str]
    bundle: bool
    scalable: Annotated[bool, "False means replicas must be 1 for correctness."]
    signing: Annotated[bool, "Signs chain extrinsics from a configured account."]
    provides: list[Capability]
    requires: list[Requirement]
    expose: Annotated[list[str], "Capabilities given a public route."]


class Environment(TypedDict):
    """A pinned composition of components plus the wiring between them."""

    name: str
    description: str
    purpose: str
    stability: str
    cadence: str
    qaGate: list[str]
    providers: list[str]
    artifact: ArtifactInfo
    upgrade: UpgradeInfo
    nodes: dict[str, Node]
    edges: Annotated[
        dict[str, list[str]],
        "consumer -> producers. Includes the structural parachain -> relaychain "
        "edge, which no wiring declares.",
    ]


class Component(TypedDict):
    """A reusable component definition, version-agnostic."""

    name: str
    kind: Kind
    description: str
    owners: list[str]
    repo: str
    image: Optional[str]
    binary: Optional[str]
    bundle: bool
    group: Optional[str]
    scalable: bool
    signing: bool
    hotswap: Optional[HotswapMethod]
    provides: list[Capability]
    requires: list[Requirement]
    usage: list[Usage]


class Model(TypedDict):
    """The whole document inlined into the page as #data."""

    environments: Annotated[list[Environment], "Sorted by name."]
    components: Annotated[list[Component], "Sorted by name."]


#: Emitted in this order, so dependencies appear before their users.
EXPORTED: list[type] = [
    Capability,
    Requirement,
    Usage,
    ArtifactInfo,
    UpgradeInfo,
    Node,
    Environment,
    Component,
    Model,
]

#: Python field names that differ from the emitted JSON key. `as` is a keyword.
KEY_OVERRIDES = {"as_": "as"}
