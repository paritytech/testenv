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

The override inputs have the names of polkadot-pop-e2e's release gate inputs, and `action.yml` describes the values they take. Unlike pop-e2e, `environment` is a file name in `environments/`, a build of the calling run (`artifact:`) can't be used, and an image or a release asset URL can be. The runner needs `yq`, which GitHub's hosted runners have.

## Fork gate

On a PR that changes `previewnet-fork`, `paseo-next-v2-fork` or `westend-stack-fork`, [`fork-gate.yml`](.github/workflows/fork-gate.yml) runs one job per changed fork. The job starts the PR's definition of the fork with the `env-manager` action, then runs [polkadot-pop-e2e](https://github.com/paritytech/polkadot-pop-e2e)'s chain tests for the fork's network against its stack. The action deletes the fork at the end of the job, also when the tests fail. A change to `fork-gate.yml` or to the action runs every network. Dependabot's PRs skip the gate, since their runs don't get the `ENV_MANAGER_API_KEY` secret. Every PR gets the `gate result` check, which `main` requires: it passes when each fork's job passed, or when the PR changes no fork.
