/*
 * GENERATED FILE — do not edit.
 *
 * Derived from the TypedDicts in `scripts/sitegen/shapes.py`, which are also the
 * annotations on the Python that builds this document. Regenerate with
 * `just gen-types`; CI fails if this file is out of date.
 *
 * This is the contract between the Python generator and the Vue app that renders
 * the page.
 */

/** An endpoint a component offers, addressable through wiring. */
export interface Capability {
  name: string;
  protocol: string;
  /** Absent for `artifact` and `value` protocols. */
  port: number | null;
  /** Needs a public ingress with TLS. */
  browser: boolean;
}

/** A capability a component needs, bound by the environment. */
export interface Requirement {
  /** Binding key; for `inject: env`, the variable name. */
  name: string;
  /** Null when `structured` is true. */
  capability: string | null;
  /** A config document rather than one endpoint. */
  structured: boolean;
  inject: string;
}

/** Where a component is used, and at which version. */
export interface Usage {
  env: string;
  /** Name within that environment or recipe. */
  as: string;
  version: string;
  /**
   * `recipe` covers chains and runtimes referenced while BUILDING an
   * artifact rather than instantiated in an environment — a runtime is only
   * ever the former.
   */
  source: "environment" | "recipe";
}

/** How an environment's chain-state artifact is produced and cached. */
export interface ArtifactInfo {
  producer: "bite" | "build";
  /** require-cached | allow-produce | always-produce. */
  policy: string;
  maxAge: string;
  /** One-line description of the source. */
  detail: string;
  /** Bootstrap steps; `build` only. */
  steps: string[];
  /** HRMP channels the recipe opens; `build` only. */
  hrmp: number;
}

/** Governs the automated env-update pull request, not running instances. */
export interface UpgradeInfo {
  cadence: string;
  enactor: string;
  blockers: string[];
  /** Policy only; per-component feasibility is `Node.hotswap`. */
  applyToRunningInstances: boolean;
}

/** One component instance inside an environment. */
export interface Node {
  /** Name within the environment. */
  id: string;
  /** Which component definition this instantiates. */
  component: string;
  kind: "relaychain" | "parachain" | "runtime" | "service" | "app" | "job";
  version: string;
  /**
   * True when a `build` artifact's recipe fixes this version, so the
   * environment does not pin it.
   */
  fromRecipe: boolean;
  /** Null when a respawn is required. */
  hotswap: "runtime-upgrade" | "redeploy" | "restart" | "none" | null;
  /** artifactGroup: components that bump together. */
  group: string | null;
  paraId: number | null;
  owners: string[];
  repo: string;
  description: string;
  image: string | null;
  binary: string | null;
  bundle: boolean;
  /** False means replicas must be 1 for correctness. */
  scalable: boolean;
  /** Signs chain extrinsics from a configured account. */
  signing: boolean;
  provides: Capability[];
  requires: Requirement[];
  /** Capabilities given a public route. */
  expose: string[];
}

/** A pinned composition of components plus the wiring between them. */
export interface Environment {
  name: string;
  description: string;
  purpose: string;
  stability: string;
  cadence: string;
  qaGate: string[];
  providers: string[];
  artifact: ArtifactInfo;
  upgrade: UpgradeInfo;
  nodes: Record<string, Node>;
  /**
   * consumer -> producers. Includes the structural parachain -> relaychain
   * edge, which no wiring declares.
   */
  edges: Record<string, string[]>;
}

/** A reusable component definition, version-agnostic. */
export interface Component {
  name: string;
  kind: "relaychain" | "parachain" | "runtime" | "service" | "app" | "job";
  description: string;
  owners: string[];
  repo: string;
  image: string | null;
  binary: string | null;
  bundle: boolean;
  group: string | null;
  scalable: boolean;
  signing: boolean;
  hotswap: "runtime-upgrade" | "redeploy" | "restart" | "none" | null;
  provides: Capability[];
  requires: Requirement[];
  usage: Usage[];
}

/** The whole document inlined into the page as #data. */
export interface Model {
  /** Sorted by name. */
  environments: Environment[];
  /** Sorted by name. */
  components: Component[];
}
