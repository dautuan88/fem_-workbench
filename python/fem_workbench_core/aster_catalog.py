"""Clean-room Code_Aster Catalog Extractor (MIT).

Introspects `code_aster.Cata.Commands` when running inside a Python environment
that has Code_Aster installed (e.g. Ubuntu workstation / Code_Aster Docker container
over VS Code Remote SSH) and emits a structured JSON schema for VS Code
completion, hover, and SignatureHelp.
"""

from __future__ import annotations

import inspect
from typing import Any


def _extract_keywords(definition: Any, max_depth: int = 2) -> list[dict[str, Any]]:
    if max_depth <= 0 or definition is None:
        return []
    entites = getattr(definition, "entities", None)
    if not isinstance(entites, dict):
        entites = getattr(definition, "entites", None)
    if not isinstance(entites, dict):
        return []
    out: list[dict[str, Any]] = []
    for kw_name, kw_def in sorted(entites.items()):
        statut = getattr(kw_def, "statut", None)
        is_mand_fn = getattr(kw_def, "isMandatory", None)
        required = bool(is_mand_fn()) if callable(is_mand_fn) else (str(statut) == "o")
        sub_ent = getattr(kw_def, "entities", None)
        if not isinstance(sub_ent, dict):
            sub_ent = getattr(kw_def, "entites", None)
        is_block = isinstance(sub_ent, dict) and len(sub_ent) > 0
        inner_def = getattr(kw_def, "definition", None) or getattr(kw_def, "_definition", None)
        typ_raw = getattr(kw_def, "typ", None) or getattr(inner_def, "typ", None)
        if isinstance(typ_raw, (tuple, list)):
            type_label = "|".join(getattr(t, "__name__", str(t)) for t in typ_raw[:3])
        elif typ_raw is not None:
            type_label = getattr(typ_raw, "__name__", str(typ_raw))
        else:
            type_label = "_F(...)" if is_block else "any"
        doc_text = (
            getattr(kw_def, "udocstring", None)
            or getattr(kw_def, "docstring", None)
            or getattr(kw_def, "fr", None)
            or getattr(kw_def, "doc", None)
            or ""
        )
        out.append(
            {
                "name": str(kw_name),
                "required": required,
                "isBlock": bool(is_block),
                "type": type_label,
                "doc": str(doc_text)[:160],
            }
        )
        if len(out) >= 32:
            break
    return out


def extract_code_aster_catalog() -> dict[str, Any]:
    """Probe Python `code_aster.Cata.Commands` cleanly without fabricating missing entries."""
    try:
        from code_aster.Cata import Commands as cata_cmds  # type: ignore
    except Exception as exc:
        return {
            "installed": False,
            "source": None,
            "commandCount": 0,
            "commands": [],
            "reason": (
                f"Python module 'code_aster.Cata.Commands' is not installed in the active Python environment ({exc}). "
                "Built-in Code_Aster syntax support remains active; select your Ubuntu/Code_Aster Python environment "
                "over Remote SSH to extract the full version-exact catalog."
            ),
        }

    commands: list[dict[str, Any]] = []
    for attr_name in sorted(dir(cata_cmds)):
        if not attr_name.isupper() or attr_name.startswith("_"):
            continue
        op = getattr(cata_cmds, attr_name, None)
        if op is None:
            continue
        definition = op if isinstance(getattr(op, "entities", None), dict) else getattr(op, "definition", op)
        keywords = _extract_keywords(definition)
        if not keywords and not callable(op):
            continue
        kw_sig = ", ".join(
            f"{kw['name']}=_F(...)" if kw["isBlock"] else f"{kw['name']}=..."
            for kw in keywords[:6]
        )
        doc_raw = (
            getattr(op, "udocstring", None)
            or getattr(op, "docstring", None)
            or getattr(definition, "fr", None)
            or inspect.getdoc(op)
            or ""
        )
        commands.append(
            {
                "name": attr_name,
                "signature": f"{attr_name}({kw_sig})",
                "summary": str(doc_raw).strip().splitlines()[0][:240] if doc_raw else f"Code_Aster operator {attr_name}",
                "keywords": keywords,
            }
        )

    return {
        "installed": True,
        "source": "code_aster.Cata.Commands",
        "commandCount": len(commands),
        "commands": commands,
    }
