#!/usr/bin/env python3
"""Write the data document the explorer renders.

    ./gen-data.py            # writes ../web/model.json

The only part of the build that needs Python: it reads the YAML definitions and
produces the document described by `sitegen/shapes.py`. vite takes it from there
(see vite.config.ts), so there is no Python glue around the JavaScript build.

`web/model.json` is generated and git-ignored; `just site` and `just dev` both
refresh it first.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from _common import ROOT, load_components, load_environments, load_recipes
from sitegen import build_model

OUT = ROOT / "web" / "model.json"


def main() -> int:
    out = Path(sys.argv[sys.argv.index("--out") + 1]) if "--out" in sys.argv else OUT

    model = build_model(load_components(), load_environments(), load_recipes())
    # Sorted and separator-tight: deterministic, so an unchanged definition set
    # produces an identical file and no spurious rebuild.
    payload = json.dumps(model, separators=(",", ":"), sort_keys=True)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(payload + "\n", encoding="utf-8")

    print(
        f"data: {out.relative_to(ROOT) if out.is_relative_to(ROOT) else out} "
        f"({len(payload) // 1024} KB) — "
        f"{len(model['components'])} components, {len(model['environments'])} environments"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
