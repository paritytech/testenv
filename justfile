# testenv — environment definition maintenance
#
# `just check` is the CI gate: CI runs this recipe rather than its own copy of the
# commands, so the two cannot drift.
#
# Setup:
#   pip install -r scripts/requirements.txt   # validators (required)
#   bun install                               # explorer only

default: check

# Everything CI runs.
check: validate test typecheck fmt-check

# ─── definitions ────────────────────────────────────────────────────────────

# Schema conformance + wiring + graph + invariants.
validate: schema wiring

# JSON Schema conformance for every component, environment and build spec.
# Unknown fields warn rather than fail, so schema additions never require a
# lockstep env-manager deploy.
schema:
    cd scripts && ./validate-schema.py

# Wiring, graph and cross-component invariants:
#   - every ${component.capability} target exists and declares that capability
#   - the field is legal for that capability's protocol
#   - every `requires` entry is bound, and every `wire:` key is a real requirement
#   - no dependency cycles (prints the resulting start order)
#   - chain versions are pinned in the file the artifact producer makes canonical
#   - replicas == 1 wherever a component declares `scalable: false`
#   - no two `signingAccount` components share an account (nonce-lane collision)
#   - components sharing an `artifactGroup` are pinned to the same version
#   - warns when a binary-only component appears in a k8s-enabled environment
wiring:
    cd scripts && ./validate-wiring.py

# Render an environment's dependency graph (Graphviz DOT on stdout).
#   just graph paseo-next-v2 | dot -Tsvg > paseo-next-v2.svg
graph env:
    cd scripts && ./graph.py {{env}}

# Which components a version bump would affect, and therefore which tests.
#   just impact paseo-next-v2 eth-rpc
#
# impacted(C) = {C} ∪ artifactGroup(C) ∪ {X : X transitively depends on C}
#
# Note the direction: bumping a DEPENDENCY is expensive, bumping a LEAF CONSUMER
# is cheap.
impact env component:
    cd scripts && ./impact.py {{env}} {{component}}

# ─── explorer ───────────────────────────────────────────────────────────────

# The data document the explorer renders: the only part of the build that needs
# Python. vite does the rest.
data:
    cd scripts && ./gen-data.py

# Build the page published to GitHub Pages -> site/index.html
site: gen-types data
    bun run vite build

# Dev server with hot reload, at http://localhost:5173.
# Re-run `just data` in another shell after editing definitions.
dev: gen-types data
    bun run vite dev


# Regenerate web/model.d.ts from the TypedDicts in scripts/sitegen/shapes.py.
# Those same types annotate the Python that builds the data, so the contract has
# one declaration rather than two.
gen-types:
    cd scripts && ./gen-types.py

# ─── tests ──────────────────────────────────────────────────────────────────

test: test-py test-js

# The data document, its contract with the TypeScript, and the built page.
# Depends on `site` because the page assertions read the real vite output.
test-py: site
    cd scripts && python3 -m unittest discover -p 'test_*.py'

# Graph algorithms (no DOM) and the built page rendered in happy-dom, which is
# what catches a blank page.
test-js: site
    bun test web/

typecheck:
    cd scripts && ./gen-types.py --check
    bun run vue-tsc --noEmit

fmt:
    bun run prettier --write 'web/**/*.{html,css,ts,vue}' '*.json' '*.ts'

fmt-check:
    bun run prettier --check 'web/**/*.{html,css,ts,vue}' '*.json' '*.ts'
