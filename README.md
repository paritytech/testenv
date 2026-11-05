# testenv

Testnet environments that [env-manager](https://github.com/paritytech/testenv-manager) spawns: each file in `environments/` defines one, and env-manager reads them from this repository's `main`.

`schema/environment.schema.json` is a copy of env-manager's JSON Schema for a definition ([`env-types/schema/environment.schema.json`](https://github.com/paritytech/testenv-manager/blob/main/env-types/schema/environment.schema.json)). Each environment file names it on its first line, so editors with YAML language support complete and check fields as you type. A definition env-manager writes back, through a proposal, loses its comments, that line included; put it back when reviewing one.

A change to the schema in env-manager comes with a pull request here that updates the copy:

```sh
gh api repos/paritytech/testenv-manager/contents/env-types/schema/environment.schema.json \
  -H "Accept: application/vnd.github.raw" > schema/environment.schema.json
```

CI checks every environment against the copy; the same check locally:

```sh
pipx run check-jsonschema==0.36.2 --schemafile schema/environment.schema.json environments/*.y*ml
```

The schema covers a definition's shape. env-manager checks the rules across fields, such as tokens naming declared outputs, when it plans an instance or opens a proposal.
