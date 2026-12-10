# testenv
Testnet Environments 

## Running an environment from a workflow

The [`env-manager`](.github/actions/env-manager/action.yml) action runs an environment of `environments/` on [env-manager](https://github.com/paritytech/testenv-manager) for the rest of the job. It spawns an instance, waits until it runs and exports its stack descriptor URL as `STACK`. At the end of the job, also after a failure or a cancel, it prints the instance's events and logs in collapsed groups, writes the events to the job summary and deletes the instance. Its inputs and outputs are described in `action.yml`.

- While testenv is private, only testenv's own workflows can use it.
- The definition spawned is the one at the action's commit. The environment must also exist on testenv's main, because env-manager looks up the environment there, so a branch can change an existing environment but can't add one.

Pin `uses:` to a testenv commit SHA:

```yaml
steps:
  - uses: paritytech/testenv/.github/actions/env-manager@<testenv commit SHA>
    with:
      environment: previewnet-fork
      binary_polkadot_omni_node: paritytech/polkadot-sdk@polkadot-stable2612
      runtime_people: paritytech/individuality-community@v0.3.7
      api_key: ${{ secrets.ENV_MANAGER_API_KEY }}

  - run: npm test # reads STACK
```

The override inputs have the names of polkadot-pop-e2e's release gate inputs, and `action.yml` describes the values they take. Unlike pop-e2e, `environment` is a file name in `environments/`, an image or a release asset URL can be used, and a build of the calling run (`artifact:`) can be used for a runtime only. The runner needs `yq`, which GitHub's hosted runners have.

A runtime `artifact:<name>` runs the wasm of the calling run's newest artifact with that name, where each `*` matches zero or more characters, as `runtime_people: artifact:e2e-runtime-wasm` or `runtime_relay: artifact:*-runtime`. The wasm is the chain's declared runtime, or else the one srtool builds for the chain's role in the calling repository, e.g. `asset_hub_westend_runtime` from release-automation, so a chain without a declared runtime takes artifacts only from a repository the action knows the runtimes of. Exactly one matching artifact must contain the wasm, in any directory. On a public repository, reading the run's artifacts needs no extra permission; on a private one, `github_token` requires `actions: read`. env-manager downloads the artifact with its own GitHub token, so that token must read the repository, and the artifact must not have expired when the environment starts.

## Fork gate

On a PR that changes `previewnet-fork`, `paseo-next-v2-fork` or `westend-stack-fork`, [`fork-gate.yml`](.github/workflows/fork-gate.yml) runs one job per changed fork. The job starts the PR's definition of the fork with the `env-manager` action, then runs [polkadot-pop-e2e](https://github.com/paritytech/polkadot-pop-e2e)'s chain tests for the fork's network against its stack. The action deletes the fork at the end of the job, also when the tests fail. A change to `fork-gate.yml` or to the action runs every network. Dependabot's PRs skip the gate, since their runs don't get the `ENV_MANAGER_API_KEY` secret. Every PR gets the `gate result` check, which `main` requires: it passes when each fork's job passed, or when the PR changes no fork.

## Baseline sync

Every 6 hours, [`baseline-sync.yml`](.github/workflows/baseline-sync.yml) moves the pins in `environments/` to what the networks run and the newest releases, through PRs whose bodies report each pinned item. The pins that move are the nodes, the runtimes of genesis environments, and the eth-rpc, DUB and storage provider satellites; third-party satellites such as kubo, postgres and node stay as pinned. A fork follows its live network: its nodes and eth-rpc move to the polkadot-sdk stable release at the commit the live ones report, DUB to the release the live DUB reports, and the storage provider to the `-provider` release of web3-storage whose tag is at the commit the live provider reports. Forks with `stack.fork_of` find the network in that stack descriptor, the other Westend forks use public Westend RPCs. A genesis environment follows the newest upstream releases: each of those pins moves to the newest release with a tag of the same shape, such as `v0.0.30-paseo` after `v0.0.26-paseo`. A program moves only to a stable release whose image is on Docker Hub, and the storage provider only to a release with its Linux x86_64 tarball, so a fork's pin doesn't change while its network runs a weekly or untagged build.

Changes to the forks that `fork-gate.yml` tests go on `baseline/tested`, whose PR merges itself after the fork gate. All other changes go on `baseline/untested`, whose PR waits for a review. Each PR closes when its files match again. A source the scan can't read after a retry doesn't block the other changes: the report lists it and the job fails after the PR steps. The job opens the PRs as a GitHub App with the repository secrets `TESTENV_BOT_APP_ID` and `TESTENV_BOT_APP_KEY`, and the repository allows auto-merge.

`node .github/baseline-sync/main.js` prints the reports locally, and `--write` also writes the changes. It needs `yq`; a `GITHUB_TOKEN` in the environment raises the GitHub API rate limit.
