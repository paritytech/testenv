#!/usr/bin/env python3
"""Write `web/model.d.ts` from the contract declared in `sitegen/types.py`.

    ./gen-types.py            # regenerate
    ./gen-types.py --check    # fail if the committed file is out of date (CI)

The generated file is committed so editors and `tsc` work on a fresh clone
without running Python first.
"""

from __future__ import annotations

import sys

from _common import ROOT
from sitegen.types import render_dts

OUT = ROOT / "web" / "model.d.ts"


def main() -> int:
    expected = render_dts()

    if "--check" in sys.argv:
        current = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
        if current != expected:
            print(
                f"{OUT.relative_to(ROOT)} is out of date — run `just gen-types`",
                file=sys.stderr,
            )
            return 1
        print(f"types: {OUT.relative_to(ROOT)} up to date")
        return 0

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(expected, encoding="utf-8")
    print(f"types: wrote {OUT.relative_to(ROOT)} ({len(expected.splitlines())} lines)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
