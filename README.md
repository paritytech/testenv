# testenv
Testnet Environments 

## Running an environment from a workflow

Two reusable workflows run an environment of `environments/` on [env-manager](https://github.com/paritytech/testenv-manager) for the duration of a test. [`env-manager-start.yml`](.github/workflows/env-manager-start.yml) spawns an instance and waits until it runs. [`env-manager-stop.yml`](.github/workflows/env-manager-stop.yml) saves its logs as an artifact and deletes it. The inputs and outputs are described in the workflow files. Both workflows need the `ENV_MANAGER_API_KEY` secret.

- While testenv is private, only testenv's own workflows can call them.
- The environment must exist on testenv's main, because env-manager looks up the environment there. `ref` selects the definition that is spawned, so a branch can change an existing environment but can't add one.
- When the wait fails, times out or is cancelled, start saves the logs and deletes the instance itself.
- The logs artifact contains the instance's detail, its events and its pods' logs, and is kept 7 days.

Pin `uses:` to a testenv commit SHA:

```yaml
jobs:
  start:
    uses: paritytech/testenv/.github/workflows/env-manager-start.yml@<testenv commit SHA>
    with:
      environment: previewnet-fork
      overrides: '{"images": {"asset-hub-local": "docker.io/parity/polkadot-omni-node:stable2612"}}'
    secrets:
      ENV_MANAGER_API_KEY: ${{ secrets.ENV_MANAGER_API_KEY }}

  test:
    needs: start
    runs-on: ubuntu-latest
    env:
      STACK: ${{ needs.start.outputs.stack_url }}
    steps:
      - run: npm test

  stop:
    needs: [start, test]
    if: always()
    uses: paritytech/testenv/.github/workflows/env-manager-stop.yml@<testenv commit SHA>
    with:
      instance_id: ${{ needs.start.outputs.instance_id }}
    secrets:
      ENV_MANAGER_API_KEY: ${{ secrets.ENV_MANAGER_API_KEY }}
```

`overrides` is JSON with up to three keys. A chain or satellite the definition doesn't have fails the start.

- `images`: `{"<chain>": "<image>:<tag>"}`, keyed by the definition's `relaychain.chain` and `parachains[].chain`. Every node of the chain runs from that image. The tag becomes the program's `version`, so it can't start with `polkadot-`.
- `runtimes`: `{"<chain>": "<runtime>"}` takes the chain's runtime from a GitHub release. The value is either an asset URL (`https://github.com/<owner>/<repo>/releases/download/<tag>/<name>.compact.compressed.wasm`) or a release ref (`<owner>/<repo>@<tag>`), which uses the asset name the chain declares. On a fork the runtime replaces the one the live chain runs. A runtime built in the caller's run can't be used, since env-manager fetches runtimes only from GitHub releases ([testenv-manager#150](https://github.com/paritytech/testenv-manager/issues/150)).
- `services`: `{"<satellite>": "<image>:<tag>"}`, keyed by the definition's `satellites[].name`, sets the satellite's `image` and `image_tag`.

`scripts/env-manager.sh` is the client both workflows run, and can be used on its own: see its header.

## Fork gate

On a PR that changes `previewnet-fork`, `paseo-next-v2-fork` or `westend-stack-fork`, [`fork-gate.yml`](.github/workflows/fork-gate.yml) starts the PR's definition of each changed fork on env-manager. It runs [polkadot-pop-e2e](https://github.com/paritytech/polkadot-pop-e2e)'s chain tests for the fork's network against its stack, then stops the fork, also when the tests fail. A change to the gate's workflows, the start and stop workflows, `scripts/env-manager.sh` or `scripts/overrides.jq` runs every network. Dependabot's PRs skip the gate, since their runs don't get the `ENV_MANAGER_API_KEY` secret.

Retry a failed network with "Re-run all jobs". "Re-run failed jobs" reruns the tests against the stack of the earlier start, which stop has already deleted.
