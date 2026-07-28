"""Definitions in, one data document out.

Split deliberately: this package knows nothing about HTML, CSS or SVG. It turns
the YAML definitions into a plain dict; `gen-data.py` writes it to
`web/model.json`, and vite injects that into the page. All view logic lives in the
Vue app under `web/`.
"""

from .model import build_model

__all__ = ["build_model"]
