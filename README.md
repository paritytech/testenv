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

The override inputs have the names and take the values of polkadot-pop-e2e's release gate inputs. An input for something the environment doesn't have fails the step.

- `binary_polkadot`, `binary_polkadot_omni_node`, `binary_polkadot_parachain` set the program of every chain that runs that binary. A release, `<owner>/<repo>@<tag>` or `<owner>/<repo>@latest`, sets the program's `version` and `repo_url`, and env-manager runs the image the definition names, tagged with the version minus `polkadot-`. An image, `<image>:<tag>`, sets the program's `image` and `version`.
- `runtime_relay`, `runtime_asset_hub`, `runtime_people`, `runtime_bulletin` set the runtime of the relay chain or of the parachain with that role. A release, `<owner>/<repo>@<tag>`, takes the asset pop-e2e takes for the role from that repository; a chain that already takes its runtime from the repository keeps its asset. A release asset URL, `https://github.com/<owner>/<repo>/releases/download/<tag>/<name>.wasm`, takes that asset. On a fork the runtime replaces the one the live chain runs. A runtime built in the calling run can't be used, since env-manager fetches runtimes only from GitHub releases ([testenv-manager#150](https://github.com/paritytech/testenv-manager/issues/150)).
- `service_eth_rpc` sets the `eth-rpc` satellite and `service_device_uniqueness_backend` the `dub`, `dub-chain-writer` and `dub-invite-pool` satellites. A release sets their `version`, `repo_url` and `image_tag`, keeping a suffix the image tag adds to the version, such as `-testnet`. An image sets their `image` and `image_tag`.
- `service_storage_provider_node` sets the release of the `storage-provider` satellite, a `paritytech/web3-storage` provider release such as `v0.5.2-provider`.

## Fork gate

On a PR that changes `previewnet-fork`, `paseo-next-v2-fork` or `westend-stack-fork`, [`fork-gate.yml`](.github/workflows/fork-gate.yml) runs one job per changed fork. The job starts the PR's definition of the fork with the `env-manager` action, then runs [polkadot-pop-e2e](https://github.com/paritytech/polkadot-pop-e2e)'s chain tests for the fork's network against its stack. The action deletes the fork at the end of the job, also when the tests fail. A change to `fork-gate.yml` or to the action runs every network. Dependabot's PRs skip the gate, since their runs don't get the `ENV_MANAGER_API_KEY` secret.
