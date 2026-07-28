# testenv — Test Environment Definitions

Versioned definitions of Parity's test environments and the components they are
built from.

This repository is data, not code. It records which components are deployed
where, at which versions, wired to what — the role a `Cargo.lock` plays for a
crate graph. It is read by:

- **env-manager** ([`paritytech/testenv-manager`](https://github.com/paritytech/testenv-manager)) — spawns instances from these definitions
- **Omni Tester** — decides which tests to run for a release candidate
- **zombienet** — receives the chain topology derived from an environment

Technical design: [testenv-manager `docs/design/technical-design.md`](https://github.com/paritytech/testenv-manager/blob/main/docs/design/technical-design.md)

---

## Explorer

[View the explorer →](https://paritytech.github.io/testenv/)

A browsable view of every component, environment, version pin and dependency
edge, generated from the definitions in this repo and republished on every push to
`main`, so it stays in step with what is merged.

Hovering a component in the dependency graph highlights everything a version bump
would require re-testing. Click to pin, Esc to clear.

```sh
bun install      # once
just dev         # dev server with hot reload
just site        # build it -> site/index.html
```

A Vue app in [`web/`](web/), built by vite and inlined into a single
self-contained page — no CDN and no external requests, so it works offline and
under a strict CSP.

The only part of the build that needs Python is the data: `scripts/gen-data.py`
turns the YAML definitions into `web/model.json`, and vite does the rest.
`site/` and `web/model.json` are generated and git-ignored. The
[CI workflow](.github/workflows/ci.yml) runs `just check` and will not deploy
unless it passes.

The TypeScript reads a data document produced by
[`scripts/sitegen/`](scripts/sitegen/). Its type,
[`web/model.d.ts`](web/model.d.ts), is **generated** from the `TypedDict`s in
`scripts/sitegen/shapes.py` — the same annotations the Python builders carry — so
the contract has one declaration rather than two. `just gen-types` regenerates it
and CI fails if it drifts.

> First-time setup: **Settings → Pages → Source = "GitHub Actions"**.

## Layout

```
schemas/
  component.schema.json       JSON Schema — editor completion + CI validation
  environment.schema.json
  build.schema.json
components/
  <name>.yaml                 reusable, version-agnostic component definitions
environments/
  paseo-next-v2/env.yaml      a pinned composition of components (the MVP target)
  previewnet/env.yaml
builds/
  previewnet/build.yaml       how to construct a genesis artifact
scripts/                      validators, graph, impact, data generator
web/                          the explorer: Vue app, styles, generated types
justfile                      check | validate | test | site | impact
```

## These are not Kubernetes manifests

The `apiVersion` / `kind` / `metadata` / `spec` envelope is borrowed from
Kubernetes because it is familiar, maps onto JSON Schema, and is versioned by
construction. The resemblance stops there.

| | |
| --- | --- |
| Not CRDs | Nothing is `kubectl apply`ed. There is no controller and no reconcile loop. |
| No k8s semantics | No label selectors, no `status` subresource, no owner references. |
| Not k8s-only | The same definition spawns natively on a laptop, where no cluster exists. |

`provides`/`requires`/`wire`, `origin` as an artifact producer,
`version: {ref, resolved}` and test-impact analysis have no Kubernetes
equivalent.

If the platform later moves to Backstage + Crossplane as the PRD suggests, this
envelope converts close to 1:1. Until then these stay plain YAML in git, so they
are reviewable as data in a PR and usable without a cluster.

## The three nouns

| | What it is | Changes when |
| --- | --- | --- |
| **Component** | A reusable description of one deployable thing: how to obtain it, what endpoints it offers, what it needs. Version-agnostic. | The software's shape changes — a new port, a new required env var |
| **Environment** | A pinned set of components plus how they wire to each other. | A version is bumped or wiring changes |
| **Instance** | One spawned environment, with concrete URLs. Lives in env-manager, never here. | Continuously |

A component says that identity-api listens on one HTTP port and needs a People
Chain RPC URL and a Postgres URL. An environment says that previewnet runs
identity-api at `v2.3.0` with its People RPC coming from the `people` component.

## Component kinds

| Kind | Spawned by | Examples |
| --- | --- | --- |
| `relaychain` | zombienet | `polkadot-validator` |
| `parachain` | zombienet | `asset-hub-next`, `people-next`, `bulletin`, `web3-storage` |
| `runtime` | nothing — it is a wasm blob a chain consumes | `bulletin-runtime`, `asset-hub-next-runtime` |
| `service` | env-manager | `identity-api`, `eth-rpc`, `kubo-ipfs`, `postgres` |
| `app` | env-manager | `dotli` |
| `job` | artifact producer, not at spawn | `force-open-hrmp`, `dotns-deploy` |

Chains are not special: a relaychain is a component whose kind is `relaychain`.
Jobs appear only in a build spec's `bootstrap` list; validation rejects a `job` inside
an environment.

### The node and the runtime are separate components

A chain component is the **node process**; its runtime wasm is a separate component
released from a different repository on its own cadence. `bulletin` is
`parity/polkadot-omni-node` out of polkadot-sdk; `bulletin-runtime` is a wasm asset
on `polkadot-bulletin-chain` releases.

Keeping them apart is what makes three things work:

- **"Bump only the runtime" is expressible** — which is the Upgrade Integration Test.
- **`hotswapMethod` is truthful.** `set_code` replaces a runtime with no respawn, so
  the runtime is `runtime-upgrade`; a node version change needs a restart, so the
  chain is `restart`.
- **A node bump fans out correctly.** All four parachain nodes are the same image, so
  they share `artifactGroup: polkadot-omni-node` and cannot move independently.

A runtime is named by a build spec, not instantiated in an environment: a `build`
artifact is constructed with it, so its version is part of the artifact key. A
`bite` artifact inherits whatever the live chain was running — wiring a runtime on a
forked environment means deliberately overriding it, which is the upgrade test.

## Wiring

Components declare what they provide and what they require. Environments bind the
two:

```yaml
# components/identity-api.yaml
requires:
  - {name: PEOPLE_RPC_URL, capability: rpc,      inject: env}
  - {name: DATABASE_URL,   capability: postgres, inject: env}
```

```yaml
# environments/previewnet/env.yaml
identity-api:
  component: identity-api
  version: {ref: v2.3.0}
  wire:
    PEOPLE_RPC_URL: "${people.rpc.url}"
    DATABASE_URL: "${identity-db.postgres.url}"
```

Reference syntax:

```
${<component>.<capability>}            default rendering (usually a URL)
${<component>.<capability>.<field>}    field ∈ {url, host, port, scheme, path, publicUrl}
${instance.<field>}                    field ∈ {id, name, namespace, baseDir, domain}
${artifact.<path>}                     a value the artifact producer stored
```

References need quoting — inside a flow sequence `{` is an indicator, so `[${x}]`
is a parse error but `["${x}"]` parses.

`url` is how other components inside the instance reach it (pod DNS on k8s,
`127.0.0.1` natively). `publicUrl` is how a browser or an engineer outside the
cluster reaches it (ingress). They are not interchangeable.

Since `provides` is declared rather than discovered, every `${…}` reference is
validated in CI before anything spawns.

## Where dependencies come from

There is no dependency file. The graph is derived, from two places:

**`wire:` blocks in an environment** — every `${producer.capability}` reference
creates `consumer → producer`. The wiring *is* the dependency, so there is no
separate graph to keep in sync:

```yaml
identity-api:
  wire:
    PEOPLE_RPC_URL: "${people.rpc.url}"            # identity-api → people
    DATABASE_URL: "${identity-db.postgres.url}"    # identity-api → identity-db
```

**A structural rule, written in no file** — every parachain depends on the
relaychain. Nothing wires them together, but a relay bump plainly affects them, and
without that edge impact analysis would report that the most expensive change in the
stack affects nothing.

Both live in one place, [`scripts/_common.py`](scripts/_common.py) `build_edges()`,
shared by the validator, `just impact` and the explorer so they cannot disagree.

Two things that are *not* edges:

- **`provides` / `requires`** on a component are the capability *contract* — what it
  offers and needs. A dependency only exists once an environment binds them.
- **`artifactGroup`** is coupling, not direction: it expands the impact *seed*, which
  is how bumping `identity-api` also bumps the two binaries sharing its image.

## Component granularity

`eth-rpc` and `kubo-ipfs` are separate components rather than sub-processes of the
chains they serve, so their versions can move independently and so a bump can be
attributed to them:

```
impacted(C) = {C} ∪ artifactGroup(C) ∪ {X : X transitively depends on C}
retest(C)   = {T : T exercises any component in impacted(C)}
```

| Bump | Impacted | Result |
| --- | --- | --- |
| `eth-rpc` | `{eth-rpc}` — nothing wires to it | only eth-rpc tests re-run |
| `asset-hub` | `{asset-hub, eth-rpc, dotli, dotns-deploy}` | eth-rpc and dotli tests re-run |
| `relay` | everything | full integration test |

The rule is reverse reachability: changing a dependency is expensive, changing a
leaf consumer is cheap. Bundling a component into its host chain expands the
impact set to the whole subtree — see design doc §5.4.

`artifactGroup` marks components that cannot be versioned independently.
`identity-api`, `identity-chain-writer` and `username-indexer` are nine binaries
in one image, so bumping one bumps all three; validation rejects an environment
that pins them differently.

## Environments and artifacts

| Environment | Producer | Purpose | Cadence |
| --- | --- | --- | --- |
| [`paseo-next-v2`](environments/paseo-next-v2/env.yaml) | `bite` of live paseo | Rehearsal space close to production. The MVP target. | Weekly + manual |
| [`previewnet`](environments/previewnet/env.yaml) | `build` from [a build spec](builds/previewnet/build.yaml) | Newest versions of everything, incl. chains not live anywhere | Nightly |

Spawning means restoring a cached artifact and wiring components to it. Where the
artifact came from is a property of its producer, not a branch in the spawn path:

```yaml
artifact:                     # paseo-next-v2
  producer: bite
  policy: require-cached
  source: {relay: {network: paseo, at: latest}, ...}

artifact:                     # previewnet
  producer: build
  build: previewnet
  policy: allow-produce
```

| | `bite` | `build` |
| --- | --- | --- |
| Source | Live network state | An `ArtifactRecipe` |
| State | Real | Empty |
| Cost to produce | Hours of sync | Minutes |
| Bootstrap steps | 0 — inherited | 10, ordered, offline |
| Spawn cost | Restore + wire | Restore + wire |
| Serves | Realistic testing | Chains not live yet; laptop dev |

`bite` runs `sync → bite → pack` via
[`zombie-bite`](https://github.com/paritytech/zombie-bite). Because the sync takes
hours, `policy: require-cached` fails rather than making an interactive caller
wait. `allow-produce` opts into the slow path.

Two spawns from the same artifact key are bit-identical, so a bug report can cite
an artifact key. That applies to `build` too, which makes previewnet reproducible
rather than dependent on what the bootstrap scripts did on a given night.

### Why genesis is a producer rather than removed

A chain that is not live anywhere cannot be forked. previewnet carries
`web3-storage` (para 1600), which is deployed nowhere; a new chain cannot be
tested until it is live, and it becomes live by being deployed. Removing genesis
would also remove local development, since a forked Paseo's databases do not fit
on a laptop while an empty-state artifact does.

Modelling it as a second producer keeps both cases while leaving env-manager one
spawn path.

### What lives where

Topology, genesis config, HRMP channels and bootstrap steps are artifact-production
concerns, so they live in a build spec rather than an environment:

| | Environment | Build spec |
| --- | --- | --- |
| Which components, at which versions | ✅ | |
| Wiring between them | ✅ | |
| Public exposure, observability, upgrade policy | ✅ | |
| Node/collator lists | | ✅ |
| `genesisOverrides`, `hrmpChannels` | | ✅ |
| `bootstrap` jobs and what they `publishes` | | ✅ |

A build spec's `publishes` block captures deploy outputs into the artifact's metadata,
addressable as `${artifact.<path>}`. DotNS addresses are a deploy output for
`build` and inherited state for `bite`, so dotli's config block is identical
across both environments.

## Running a locally built binary or runtime

The everyday loop: you built something and want a fork running it.

```yaml
# a node you built — LOCAL SPAWNS ONLY
people:
  component: people-next
  version: {path: ./target/release/polkadot-omni-node}

# a runtime you built, swapped in after the chains are up
people:
  component: people-next
  version: {ref: stable2606}
  runtimeOverride:
    component: people-next-runtime
    version: {path: ./target/release/wbuild/…/next_people_paseo_runtime.compact.compressed.wasm}
    apply: at-spawn        # default
```

Two rules make this cheap or expensive:

| Override | Mechanism | Cost |
| --- | --- | --- |
| Node binary | the artifact is *state*; you pick the binary that replays it | free — cache hit |
| Runtime, `apply: at-spawn` | chains boot on the inherited runtime, then `set_code` | free — cache hit |
| Runtime, `apply: in-artifact` | baked in during the bite, so the fork *starts* on it | **cache miss — full re-sync, hours** |

`at-spawn` is the default and is also what the Upgrade Integration Test wants: start
on the old runtime, upgrade, verify nothing broke. Reach for `in-artifact` only when
the chain must never run the inherited runtime — testing a migration from block zero,
say. Validation warns when you do.

`version: {path: …}` resolves on the machine that built it, so validation **rejects
it in an environment that enables k8s or docker** — env-manager on a cluster cannot
read your filesystem. For CI, publish the build and reference it with `ref`.

## Versions are locks

```yaml
version:
  ref: v2.3.0                # human intent
  resolved: sha256:9c1f…     # exact image digest / commit — filled in by automation
```

`ref` is what a person writes. `resolved` is populated by the env-update PR
automation once a component's release gate passes.

### Who owns a chain version

Not every version is a free choice in the environment, and validation enforces
which file owns it:

| Component kind | `build` artifact | `bite` artifact |
| --- | --- | --- |
| `relaychain`, `parachain` | the **build spec** owns it — the artifact was built by those binaries, and their versions are part of its key | the **environment** owns it — the artifact is state, and the binary replaying it is a spawn-time choice |
| `service`, `app` | environment | environment |

For a fork, changing the chain version means running a different node against the
same state, which is the upgrade test. For a build, it means a different artifact,
so re-pinning in the environment would contradict what was built.

## Updating an environment

Two different things get called "upgrade":

**The definition** — bumping `version:` via PR. `upgradePolicy` governs that PR
and nothing else:

```yaml
upgradePolicy:
  cadence: nightly                  # how often automation proposes a bump
  enactor: automated                # auto-merge, or a person
  blockers: [component-release-gate] # what must pass first
  applyToRunningInstances: false
```

previewnet is nightly and auto-merged on the component gate; paseo-next-v2 is
weekly and manual, additionally needing the environment gate and approval. That
difference is the progressive-promotion ladder.

**A running instance** — applying a change without respawning. Feasibility is per
*component*, not per environment, so each component declares it:

```yaml
hotswappable: true
hotswapMethod: runtime-upgrade      # runtime-upgrade | redeploy | restart | none
```

A parachain runtime upgrades on-chain via `set_code`; a node binary needs a
restart, one node at a time; `identity-api` is a redeploy; Postgres cannot be
swapped without a data migration. A component that is not hotswappable forces a
respawn regardless of `applyToRunningInstances`.

> `upgradePolicy` and `rollbackPolicy` are declarative today — nothing reads them
> yet. They record intent for the env-update automation.

## Contributing

Branch-protected; changes land by PR only.

```sh
pip install -r scripts/requirements.txt   # validators (required)
bun install                               # explorer only

just check                          # everything CI runs
just validate                       # schema + wiring + graph + invariants
just impact paseo-next-v2 eth-rpc   # which components a bump would affect
just graph paseo-next-v2            # dependency graph (Graphviz DOT on stdout)
just site                           # build the explorer
```

Editing definitions needs only Python. `bun` is required for the explorer.

`just validate` runs in CI on every PR and checks, without spawning anything:

- unknown components; dangling `${…}` references; capability typos
- fields illegal for a capability's protocol; unknown `instance`/`artifact` paths
- unbound `requires`; `wire:` keys that are not declared requirements
- dependency cycles
- `replicas > 1` on a component declaring `scalable: false`
- two `signingAccount` components sharing an account (nonce-lane collision)
- `artifactGroup` members pinned to differing versions
- `job` components placed in an environment instead of a build spec
- a `build` environment selecting a paraId its build spec does not build
- build-spec `publishes` reading a capability its step does not provide
- HRMP channels naming parachains the build spec does not build

Warnings rather than failures: a binary-only component in a k8s-enabled
environment, and pinned ports that would cap a `native` provider to one instance.

### Forward compatibility

`apiVersion: testenv.parity.io/v1alpha1` is explicit so the format can change.
Unknown fields warn rather than fail, so adding a field to the schema does not
require a lockstep env-manager deploy.

### Editor support

The schemas are in-repo for completion and inline validation:

```yaml
# yaml-language-server: $schema=../../schemas/environment.schema.json
```
