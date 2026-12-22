"""State energy incentives map: state polygons with program counts, and per-state program lists.

Geometry comes from the permitting ``state_boundary`` table (resolved through
``section_data_source_resolver``, like ``report_builder/boundaries.py``); attributes
come from the financial_incentives ``state_incentives`` table (resolved the same way),
joined on ``state_name = name``.

The incentives table holds one row per program per technology, so every count here
is a count of distinct programs (``raw_data->>'program_id'``, falling back to the
program name), never of rows. Only Solar, BESS and NULL ("Solar + BESS") rows are
used; Wind rows, federal rows (no state) and territories without a polygon
(Guam, Puerto Rico, US Virgin Islands) never reach the map.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Dict, Iterable, List, Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.services.incentive_parameters import parameter_rows
from app.services.project_types import project_types
from app.services.section_data_source_resolver import assert_safe_qualified_table, section_data_source_resolver

logger = logging.getLogger(__name__)

# Allow-list: API value -> value stored in the "Technology" column.
TECHNOLOGY_VALUES = {"solar": "Solar", "bess": "BESS"}
TECHNOLOGY_ORDER = ("solar", "bess")
COMBINED_LABEL = "Solar + BESS"
DATACENTER_ONLY_MESSAGE = "No state incentives for Data Center projects"
STATE_UNKNOWN_MESSAGE = (
    "The project's state could not be determined, so its state incentive programs could not be looked up."
)

# Degrees. The layer is drawn nationwide, so this is coarser than the 0.002 boundaries.py
# uses for a single state: ~1 km, invisible at country scale, and keeps all 52 polygons
# to ~475 KB (0.002 would be ~1.7 MB).
_STATE_TOLERANCE = 0.01
# One state drawn on the report map / screenshot: the finer tolerance boundaries.py uses.
_REPORT_STATE_TOLERANCE = 0.002
_COORD_DECIMALS = 4

# Fill colour by number of programs. Mirrors INCENTIVE_COLOR_STEPS in
# frontend/src/components/map/stateIncentives.ts (the map layer and its legend).
INCENTIVE_COLOR_STEPS = (
    (0, "#E5E7EB", "No programs"),
    (1, "#C7E9C0", "1–2 programs"),
    (3, "#74C476", "3–5 programs"),
    (6, "#31A354", "6–10 programs"),
    (11, "#006D2C", "11+ programs"),
)


def incentive_color(count: Any) -> str:
    """The map layer's fill colour for a state with ``count`` programs."""
    try:
        value = int(count or 0)
    except (TypeError, ValueError):
        value = 0
    color = INCENTIVE_COLOR_STEPS[0][1]
    for minimum, step_color, _ in INCENTIVE_COLOR_STEPS:
        if value >= minimum:
            color = step_color
    return color
_STATE_CODE = re.compile(r"^[A-Za-z]{2}$")


class StateIncentivesParamError(ValueError):
    """Invalid technology, project type or state parameter."""


def normalize_technologies(values: Optional[Iterable[str]]) -> List[str]:
    """Validate technology values against the allow-list; canonical order, no duplicates."""
    wanted = set()
    for value in values or []:
        key = str(value or "").strip().lower()
        if key not in TECHNOLOGY_VALUES:
            raise StateIncentivesParamError(f"Invalid technology '{value}'. Use solar or bess.")
        wanted.add(key)
    return [t for t in TECHNOLOGY_ORDER if t in wanted]


def technologies_for_project(project_type: Any, components: Optional[Iterable[Any]] = None) -> List[str]:
    """Incentive technologies that apply to a project: its Solar and BESS parts (none for a data center alone)."""
    types = set(project_types(project_type, components))
    return [t for t in TECHNOLOGY_ORDER if t in types]


def resolve_technologies(
    technology: Optional[Iterable[str]] = None,
    project_type: Optional[str] = None,
    project_components: Optional[Iterable[str]] = None,
) -> List[str]:
    """Explicit ``technology`` values win; otherwise derive them from the project type."""
    explicit = [t for t in (technology or []) if str(t or "").strip()]
    if explicit:
        return normalize_technologies(explicit)
    if project_type:
        return technologies_for_project(project_type, project_components)
    raise StateIncentivesParamError("Pass technology (solar, bess) or project_type.")


def normalize_state_code(value: Optional[str]) -> str:
    code = (value or "").strip()
    if not _STATE_CODE.match(code):
        raise StateIncentivesParamError(f"Invalid state '{value}'. Use a two-letter state code.")
    return code.upper()


def _state_table(country_code: str = "US") -> str:
    table = section_data_source_resolver.get_table_sync(country_code, "permitting", "state_boundary")
    return assert_safe_qualified_table(table)


def incentives_table(country_code: str = "US") -> str:
    table = section_data_source_resolver.get_table_sync(country_code, "financial_incentives", "state_incentives")
    return assert_safe_qualified_table(table)


def resolve_report_state(db: Session, value: Any) -> Optional[Dict[str, str]]:
    """``{"state_code", "state_name"}`` for a project location's state, or None when unknown.

    Projects store their state either as a code ("CO") or as a full name ("Colorado"),
    so both are looked up in the state boundary table, ignoring case and spacing.
    """
    raw = " ".join(str(value or "").split())
    if not raw:
        return None
    sql = text(
        f"""
        SELECT UPPER(state_code) AS state_code, name
        FROM {_state_table()}
        WHERE UPPER(state_code) = :code OR LOWER(name) = LOWER(:name)
        ORDER BY (UPPER(state_code) = :code) DESC
        LIMIT 1
        """
    )
    row = db.execute(sql, {"code": raw.upper(), "name": raw}).first()
    if not row or not row[0]:
        return None
    return {"state_code": str(row[0]), "state_name": str(row[1]) if row[1] else None}


def _db_values(technologies: List[str]) -> List[str]:
    return [TECHNOLOGY_VALUES[t] for t in technologies]


def fetch_incentives_geojson(db: Session, technologies: List[str]) -> Dict[str, Any]:
    """One simplified polygon per state with ``incentive_count``: the number of distinct
    programs that apply to ``technologies`` (rows for one of them, or NULL-technology rows
    that cover both). With no technologies (a data-center-only project) every count is 0.
    """
    state_table = _state_table()
    sql = text(
        f"""
        WITH agg AS (
          SELECT state_name,
                 count(DISTINCT COALESCE(raw_data->>'program_id', "Name"))::int AS incentive_count
          FROM {incentives_table()}
          WHERE state_name IS NOT NULL
            AND cardinality(CAST(:techs AS text[])) > 0
            AND ("Technology" IS NULL OR "Technology" = ANY(CAST(:techs AS text[])))
          GROUP BY state_name
        )
        SELECT b.name, b.state_code,
               ST_AsGeoJSON(ST_SimplifyPreserveTopology(b.geometry, :tol), :decimals) AS geojson,
               COALESCE(a.incentive_count, 0)
        FROM {state_table} b
        LEFT JOIN agg a ON a.state_name = b.name
        WHERE b.geometry IS NOT NULL
        ORDER BY b.name
        """
    )
    rows = db.execute(sql, {"techs": _db_values(technologies), "tol": _STATE_TOLERANCE, "decimals": _COORD_DECIMALS}).fetchall()
    features = [
        {
            "type": "Feature",
            "id": code,
            "properties": {"name": name, "state_code": code, "incentive_count": int(count)},
            "geometry": json.loads(geojson),
        }
        for name, code, geojson, count in rows
        if geojson
    ]
    collection: Dict[str, Any] = {"type": "FeatureCollection", "technologies": technologies, "features": features}
    if not technologies:
        collection["message"] = DATACENTER_ONLY_MESSAGE
    return collection


def _technology_label(values: Iterable[Optional[str]]) -> str:
    present = set(values)
    if None in present or {"Solar", "BESS"} <= present:
        return COMBINED_LABEL
    return "Solar" if "Solar" in present else "BESS"


def _safe_url(value: Any) -> Optional[str]:
    url = str(value or "").strip()
    return url if url.lower().startswith(("http://", "https://")) else None


# Display order of the table's columns in the popup. Any column added to the table
# later is still shown, after these. ``state_name`` is the join key and is left out.
PROGRAM_COLUMNS = (
    "Name",
    "State/Territory",
    "Category",
    "Policy/Incentive Type",
    "Description",
    "Applicable Sector",
    "Implementing Jurisdiction",
    "Technology",
    "Validity",
    "Status",
)
# Bookkeeping fields from the source data that are not shown to users. They stay in
# the table: ``raw_data->>'program_id'`` is still the key that counts and merges programs.
_HIDDEN_COLUMNS = ("state_name", "raw_data", "Created", "Last Updated")
_HIDDEN_RAW_KEYS = ("program_id", "created", "last_updated")


def _visible_raw_data(raw: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in raw.items() if k not in _HIDDEN_RAW_KEYS}


def _ordered_columns(columns: Dict[str, Any], technology_label: str) -> Dict[str, Any]:
    ordered = {k: columns.get(k) for k in PROGRAM_COLUMNS if k in columns}
    ordered.update({k: v for k, v in columns.items() if k not in ordered and k not in _HIDDEN_COLUMNS})
    if "Technology" in ordered:
        ordered["Technology"] = technology_label  # merged across the program's technology rows
    return ordered


def fetch_state_programs(db: Session, state_code: str, technologies: List[str]) -> Dict[str, Any]:
    """Programs in one state that apply to ``technologies``, one entry per program.

    Each program carries every column of the incentives table except ``state_name``
    (``columns``, table order) and the full ``raw_data`` object, so the popup can show
    all of it. A program stored as several technology rows is returned once, with
    ``Technology`` merged ("Solar + BESS" when it covers both).
    """
    state_table = _state_table()
    sql = text(
        f"""
        SELECT b.name AS state_name,
               COALESCE(i.raw_data->>'program_id', i."Name") AS program_key,
               i."Technology" AS technology,
               to_jsonb(i) - 'state_name' - 'raw_data' AS columns,
               i.raw_data AS raw_data
        FROM {state_table} b
        JOIN {incentives_table()} i ON i.state_name = b.name
        WHERE UPPER(b.state_code) = :state
          AND cardinality(CAST(:techs AS text[])) > 0
          AND (i."Technology" IS NULL OR i."Technology" = ANY(CAST(:techs AS text[])))
        ORDER BY i."Name"
        """
    )
    rows = db.execute(sql, {"state": state_code, "techs": _db_values(technologies)}).mappings().all()

    first_rows: Dict[str, Any] = {}
    tech_values: Dict[str, set] = {}
    state_name: Optional[str] = None
    for row in rows:
        state_name = row["state_name"]
        key = row["program_key"]
        tech_values.setdefault(key, set()).add(row["technology"])
        first_rows.setdefault(key, row)

    results = []
    for key, row in first_rows.items():
        columns = dict(row["columns"] or {})
        raw = dict(row["raw_data"] or {})
        label = _technology_label(tech_values[key])
        results.append(
            {
                "name": columns.get("Name") or raw.get("program_name"),
                "technology": label,
                "incentive_type": columns.get("Policy/Incentive Type"),
                "status": columns.get("Status"),
                "website": _safe_url(raw.get("website")),
                "columns": _ordered_columns(columns, label),
                "raw_data": _visible_raw_data(raw),
            }
        )
    return {
        "state_code": state_code,
        "state_name": state_name,
        "technologies": technologies,
        "programs": results,
        "message": None if technologies else DATACENTER_ONLY_MESSAGE,
    }


def _report_program(program: Dict[str, Any]) -> Dict[str, Any]:
    """One program for the report: summary fields for the PDF/Word table, plus the full
    ``columns`` and ``raw_data`` the map popup shows (hidden bookkeeping fields already removed),
    so the report's State Incentives tab shows the same Program and Program Details tables."""
    columns = program.get("columns") or {}
    raw = program.get("raw_data") or {}
    details = raw.get("details") if isinstance(raw.get("details"), dict) else {}
    return {
        "name": program.get("name"),
        "technology": program.get("technology"),
        "incentive_type": program.get("incentive_type"),
        "category": columns.get("Category"),
        "status": program.get("status"),
        "applicable_sector": columns.get("Applicable Sector"),
        "implementing_jurisdiction": columns.get("Implementing Jurisdiction"),
        "description": columns.get("Description") or raw.get("summary"),
        "details": {str(k): v for k, v in details.items() if str(v or "").strip()},
        # The amounts in raw_data.parameter_sets, worded as the map popup shows them.
        "parameters": parameter_rows(raw.get("parameter_sets")),
        "website": program.get("website"),
        "columns": columns,
        "raw_data": raw,
    }


def fetch_report_state_geojson(db: Session, state_code: str, technologies: List[str]) -> Optional[Dict[str, Any]]:
    """The project's state as one feature for the report map and screenshot.

    ``incentive_count`` counts the distinct programs for all of ``technologies`` (as the map
    layer does), and ``fillColor`` is the map layer's colour for that count.
    """
    state_table = _state_table()
    sql = text(
        f"""
        SELECT b.name, b.state_code,
               ST_AsGeoJSON(ST_SimplifyPreserveTopology(b.geometry, :tol), :decimals) AS geojson,
               (SELECT count(DISTINCT COALESCE(i.raw_data->>'program_id', i."Name"))::int
                  FROM {incentives_table()} i
                 WHERE i.state_name = b.name
                   AND cardinality(CAST(:techs AS text[])) > 0
                   AND (i."Technology" IS NULL OR i."Technology" = ANY(CAST(:techs AS text[])))) AS incentive_count
        FROM {state_table} b
        WHERE UPPER(b.state_code) = :state AND b.geometry IS NOT NULL
        LIMIT 1
        """
    )
    row = db.execute(
        sql,
        {"state": state_code, "techs": _db_values(technologies), "tol": _REPORT_STATE_TOLERANCE, "decimals": _COORD_DECIMALS},
    ).fetchone()
    if not row or not row[2]:
        return None
    name, code, geojson, count = row
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "name": name,
                    "state_code": code,
                    "incentive_count": int(count or 0),
                    "fillColor": incentive_color(count),
                },
                "geometry": json.loads(geojson),
            }
        ],
    }


def fetch_report_state_incentives(
    db: Session, state_code: Optional[str], project_type: Any, components: Optional[Iterable[Any]] = None
) -> Dict[str, Any]:
    """State incentives for a project report, listed per technology of the project.

    A Solar project gets ``solar``, a BESS project ``bess``, a hybrid with both gets both
    (a program that covers Solar and BESS is listed under each). A data-center-only
    project has no incentive technologies: ``technologies`` is empty and ``message`` says so.
    """
    technologies = technologies_for_project(project_type, components)
    result: Dict[str, Any] = {
        "state_code": None,
        "state_name": None,
        "technologies": technologies,
        "programs": {},
        "state_geojson": None,
        "message": None if technologies else DATACENTER_ONLY_MESSAGE,
    }
    if not technologies:
        return result
    state = resolve_report_state(db, state_code)
    if state is None:
        logger.info("State incentives: project state %r could not be resolved", state_code)
        result["message"] = STATE_UNKNOWN_MESSAGE
        return result
    result["state_code"] = state["state_code"]
    result["state_name"] = state["state_name"]
    for technology in technologies:
        data = fetch_state_programs(db, result["state_code"], [technology])
        result["state_name"] = result["state_name"] or data.get("state_name")
        result["programs"][technology] = [_report_program(p) for p in data["programs"]]
    if technologies:
        try:
            result["state_geojson"] = fetch_report_state_geojson(db, result["state_code"], technologies)
        except Exception as exc:  # the programs still go in the report; only the map is lost
            logger.warning("State incentives polygon for %s failed: %s", result["state_code"], exc)
    return result


__all__ = [
    "COMBINED_LABEL",
    "DATACENTER_ONLY_MESSAGE",
    "INCENTIVE_COLOR_STEPS",
    "PROGRAM_COLUMNS",
    "STATE_UNKNOWN_MESSAGE",
    "StateIncentivesParamError",
    "fetch_incentives_geojson",
    "fetch_report_state_geojson",
    "fetch_report_state_incentives",
    "incentive_color",
    "fetch_state_programs",
    "resolve_report_state",
    "normalize_state_code",
    "normalize_technologies",
    "resolve_technologies",
    "technologies_for_project",
]
