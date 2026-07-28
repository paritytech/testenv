"""Derive `web/model.d.ts` from the `TypedDict`s in `shapes.py`.

Introspection rather than a second hand-written declaration: the TypeScript is a
projection of the same types `model.py` is annotated with, so the two cannot drift
apart by construction. The only remaining check is that the committed `.d.ts`
matches what this emits, which `gen-types.py --check` enforces.
"""

from __future__ import annotations

import typing
from typing import Annotated, Literal, get_args, get_origin

# `types.UnionType` only exists from 3.10; on 3.9 every union is typing.Union.
try:  # pragma: no cover - version dependent
    from types import UnionType

    UNION_ORIGINS: tuple[object, ...] = (typing.Union, UnionType)
except ImportError:  # pragma: no cover - Python 3.9
    UNION_ORIGINS = (typing.Union,)

from .shapes import EXPORTED, KEY_OVERRIDES

HEADER = """\
/*
 * GENERATED FILE — do not edit.
 *
 * Derived from the TypedDicts in `scripts/sitegen/shapes.py`, which are also the
 * annotations on the Python that builds this document. Regenerate with
 * `just gen-types`; CI fails if this file is out of date.
 *
 * This is the contract between the Python generator and the Vue app that renders
 * the page.
 */
"""

SCALARS = {str: "string", int: "number", float: "number", bool: "boolean"}


def is_typed_dict(tp: object) -> bool:
    return isinstance(tp, type) and issubclass(tp, dict) and hasattr(tp, "__annotations__")


def render_type(tp: object) -> str:
    """Map a Python annotation onto its TypeScript equivalent."""
    if tp in SCALARS:
        return SCALARS[tp]
    if tp is type(None):
        return "null"

    origin = get_origin(tp)

    # Annotated[X, "doc"] contributes only its underlying type here.
    if origin is Annotated:
        return render_type(get_args(tp)[0])

    if origin is Literal:
        return " | ".join(f'"{value}"' for value in get_args(tp))

    # `X | None` and friends.
    if origin in UNION_ORIGINS:
        parts = [render_type(arg) for arg in get_args(tp)]
        # Keep `null` last; it reads better and matches how the fields are used.
        parts.sort(key=lambda p: p == "null")
        return " | ".join(parts)

    if origin in (list, typing.List):
        inner = render_type(get_args(tp)[0])
        return f"{inner}[]" if inner.isidentifier() else f"({inner})[]"

    if origin in (dict, typing.Dict):
        key, value = get_args(tp)
        return f"Record<{render_type(key)}, {render_type(value)}>"

    if is_typed_dict(tp):
        return tp.__name__

    raise TypeError(f"no TypeScript mapping for {tp!r}")


def field_doc(tp: object) -> str:
    """The `Annotated[..., "doc"]` string, if the field carries one."""
    if get_origin(tp) is Annotated:
        for extra in get_args(tp)[1:]:
            if isinstance(extra, str):
                return extra
    return ""


def wrap(text: str, indent: str = "") -> list[str]:
    """A block comment, wrapped to a readable width."""
    if not text:
        return []
    limit = 74 - len(indent)
    lines: list[str] = []
    current = ""
    for word in text.split():
        if current and len(current) + len(word) + 1 > limit:
            lines.append(current)
            current = word
        else:
            current = f"{current} {word}".strip()
    if current:
        lines.append(current)

    if len(lines) == 1:
        return [f"{indent}/** {lines[0]} */"]
    return [f"{indent}/**", *(f"{indent} * {line}" for line in lines), f"{indent} */"]


def render_interface(shape: type) -> list[str]:
    hints = typing.get_type_hints(shape, include_extras=True)
    out = wrap((shape.__doc__ or "").strip())
    out.append(f"export interface {shape.__name__} {{")
    for name, annotation in hints.items():
        out.extend(wrap(field_doc(annotation), "  "))
        key = KEY_OVERRIDES.get(name, name)
        out.append(f"  {key}: {render_type(annotation)};")
    out.append("}")
    return out


def render_dts() -> str:
    parts = [HEADER]
    for shape in EXPORTED:
        parts.extend(render_interface(shape))
        parts.append("")
    return "\n".join(parts).rstrip() + "\n"
