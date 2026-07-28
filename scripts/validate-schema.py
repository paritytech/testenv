#!/usr/bin/env python3
"""JSON Schema conformance for every component and environment definition.

Unknown fields are reported as WARNINGS, not errors: a newer definition must not
break an older env-manager, so adding a schema field never requires a lockstep
deploy. Everything else is a hard error.
"""

from __future__ import annotations

import sys

from jsonschema import Draft202012Validator

from _common import (
    SCHEMAS_DIR,
    Problem,
    load_components,
    load_environments,
    load_recipes,
    load_yaml,
    report,
)


def known_keys(schema: dict, node: dict) -> set[str]:
    """Property names declared at this level of the schema."""
    return set((schema.get("properties") or {}).keys())


def warn_unknown(where: str, doc: dict, schema: dict, defs: dict, problems: list[Problem]):
    """Walk the top two levels and warn on fields the schema does not declare."""
    for key in doc:
        if key.startswith("__"):
            continue
        if key not in known_keys(schema, doc):
            problems.append(Problem(where, f"unknown top-level field '{key}'", error=False))

    spec_schema = defs.get("spec", {})
    for key in (doc.get("spec") or {}):
        if key not in known_keys(spec_schema, doc.get("spec")):
            problems.append(Problem(where, f"unknown spec field 'spec.{key}'", error=False))


def validate(kind: str, schema_file: str, docs: dict) -> list[Problem]:
    schema = load_yaml(SCHEMAS_DIR / schema_file)
    validator = Draft202012Validator(schema)
    defs = schema.get("$defs", {})
    problems: list[Problem] = []

    for name, doc in docs.items():
        where = doc.get("__path", name)
        payload = {k: v for k, v in doc.items() if not k.startswith("__")}

        for err in sorted(validator.iter_errors(payload), key=lambda e: list(e.path)):
            path = "/".join(str(p) for p in err.path) or "<root>"
            problems.append(Problem(where, f"{path}: {err.message}"))

        warn_unknown(where, payload, schema, defs, problems)

    if not docs:
        problems.append(Problem(kind, "no definitions found"))

    return problems


def main() -> int:
    components = load_components()
    environments = load_environments()
    recipes = load_recipes()

    problems = validate("Component", "component.schema.json", components)
    problems += validate("Environment", "environment.schema.json", environments)
    if recipes:
        problems += validate("ArtifactRecipe", "recipe.schema.json", recipes)

    print(
        f"schema: {len(components)} component(s), {len(environments)} environment(s), "
        f"{len(recipes)} recipe(s)",
        file=sys.stderr,
    )
    return report(problems, "schema")


if __name__ == "__main__":
    sys.exit(main())
