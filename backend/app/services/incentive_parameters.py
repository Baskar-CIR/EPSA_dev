"""Readable amounts from a state incentive program's ``raw_data.parameter_sets``.

A Python port of frontend/src/components/map/incentiveParameters.ts, so the PDF prints an
amount the same way the map popup shows it: "$3,000", "Up to 50% of cost",
"6.99% – 10.99%", "System size: Up to 25 kW-DC". Keep the two in step.
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List

_YEARS = re.compile(r"^years?$", re.IGNORECASE)


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def format_amount(amount: Any) -> str:
    """'3000.0000' -> '3,000'; '0.2635' -> '0.2635'; anything non-numeric is returned as written."""
    raw = _text(amount)
    try:
        number = float(raw)
    except ValueError:
        return raw
    if not math.isfinite(number):
        return raw
    out = f"{number:,.4f}".rstrip("0").rstrip(".")
    return "0" if out in ("-0", "") else out


def format_with_units(amount: Any, units: Any) -> str:
    """An amount with its units where people expect them: '$3,000', '50% of cost', '$0.3/kWh', '25 kW'."""
    a = format_amount(amount)
    u = _text(units)
    if not u:
        return a
    if u == "$":
        return f"${a}"
    if u.startswith("$/"):
        return f"${a}/{u[2:]}"
    if u.startswith("$"):
        return f"${a} {u[1:].strip()}"
    if u == "%":
        return f"{a}%"
    if u.startswith("%"):
        return f"{a}% {u[1:].strip()}"
    if _YEARS.match(u):
        try:
            one = float(_text(amount)) == 1
        except ValueError:
            one = False
        return f"{a} {'year' if one else 'years'}"
    return f"{a} {u}"


def _with_qualifier(text: str, qualifier: str) -> str:
    q = qualifier.lower()
    if q == "max":
        return f"Up to {text}"
    if q == "min":
        return f"At least {text}"
    return f"{text} ({qualifier})" if q else text


def _label_for(source: str) -> str:
    if source.lower() == "system":
        return "System size"
    return source or "Value"


def format_parameters(params: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Parameters as ``{label, value}`` rows; a lone min + max with the same source and units become one range."""
    groups: Dict[tuple, List[Dict[str, str]]] = {}
    for p in params:
        groups.setdefault((p["source"], p["units"]), []).append(p)
    rows: List[Dict[str, str]] = []
    for group in groups.values():
        label = _label_for(group[0]["source"])
        mins = [p for p in group if p["qualifier"].lower() == "min"]
        maxs = [p for p in group if p["qualifier"].lower() == "max"]
        if len(group) == 2 and len(mins) == 1 and len(maxs) == 1:
            lo = format_with_units(mins[0]["amount"], mins[0]["units"])
            hi = format_with_units(maxs[0]["amount"], maxs[0]["units"])
            rows.append({"label": label, "value": f"{lo} – {hi}"})
            continue
        for p in group:
            rows.append({"label": label, "value": _with_qualifier(format_with_units(p["amount"], p["units"]), p["qualifier"])})
    return rows


def parameter_rows(parameter_sets: Any) -> List[Dict[str, str]]:
    """Every readable amount across a program's parameter sets, in order, without repeats.

    Sets usually repeat the same amounts once per sector, so equal rows are listed once.
    Anything unexpected is skipped, never raised.
    """
    rows: List[Dict[str, str]] = []
    seen = set()
    for item in parameter_sets if isinstance(parameter_sets, list) else []:
        if not isinstance(item, dict):
            continue
        params = [
            {
                "amount": _text(p.get("amount")),
                "units": _text(p.get("units")),
                "qualifier": _text(p.get("qualifier")),
                "source": _text(p.get("source")),
            }
            for p in (item.get("parameters") if isinstance(item.get("parameters"), list) else [])
            if isinstance(p, dict)
        ]
        for row in format_parameters([p for p in params if p["amount"]]):
            key = (row["label"], row["value"])
            if key not in seen:
                seen.add(key)
                rows.append(row)
    return rows


__all__ = ["format_amount", "format_parameters", "format_with_units", "parameter_rows"]
