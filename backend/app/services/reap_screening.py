"""REAP Rural Area Screening: is the site in a USDA-mapped ineligible (non-rural) area?

Go through these from top to bottom and stop at the first match:
  1. USDA data missing, or the site is outside the US      -> not_assessed
  2. 95% or more of the parcel area is inside              -> inside
  3. 5% to 95% of the parcel area is inside                -> partial
  4. some of it is inside, but under 5%                    -> verify
  5. none of it is inside                                  -> outside

A project with several parcels is measured as one area: all its parcels added together.

The report page and the PDF both render what this module returns, so wording and numbers match.
"""

import json
import logging
import math
from typing import Any, Dict, List, Tuple

from sqlalchemy import text

from app.core.database import get_db
from app.services.section_data_source_resolver import section_data_source_resolver

logger = logging.getLogger(__name__)

INSIDE_MIN_PCT = 95.0
PARTIAL_MIN_PCT = 5.0

REAP_URL = (
    "https://www.rd.usda.gov/programs-services/energy-programs/"
    "rural-energy-america-program-renewable-energy-systems-energy-efficiency-improvement-guaranteed-loans#overview"
)

AREA_COLOR = "#CC9900"  # same as the REAP map layer
SQ_M_PER_ACRE = 4046.8564224

RESULTS: Dict[str, Dict[str, str]] = {
    "outside": {
        "label": "Outside",
        "title": "Rural location criterion: likely met",
        "text": (
            "The property lies outside the ineligible areas mapped by USDA Rural Development for OneRD programs, "
            "including REAP. It appears to meet the rural location requirement. This does not establish grant "
            "eligibility, which also depends on the applicant, land use, system type, energy use and project timing."
        ),
    },
    "inside": {
        "label": "Inside",
        "title": "Rural location criterion: not met",
        "text": (
            "The property lies within a USDA-mapped ineligible area. REAP grants require the project to be in a "
            "rural area, so a grant is unlikely at this location. Agricultural producers should ask the USDA State "
            "Energy Coordinator whether the REAP guaranteed loan remains an option."
        ),
    },
    "partial": {
        "label": "Partial",
        "title": "Partially within ineligible area",
        "text": (
            "Approximately {inside_pct}% ({inside_acres} acres) of the property lies within a USDA-mapped ineligible "
            "area, and {outside_pct}% lies outside it. Eligibility may depend on where the system is installed. "
            "Consider siting all project components in the portion outside the ineligible area, and obtain written "
            "confirmation from USDA before relying on REAP funding."
        ),
    },
    "verify": {
        "label": "Verify",
        "title": "Verification required",
        "text": (
            "The property is at or near the boundary of a USDA-mapped ineligible area. Mapping precision is not "
            "sufficient for a determination. Confirm the location with USDA Rural Development."
        ),
    },
    "not_assessed": {
        "label": "Not assessed",
        "title": "Location not assessed",
        "text": "USDA rural area data was unavailable for this location. No conclusion should be drawn.",
    },
}


def classify(covered: bool, inside_pct: float) -> str:
    """The decision order above. A point is 100% inside or 0% inside, so it is never partial."""
    if not covered:
        return "not_assessed"
    if inside_pct >= INSIDE_MIN_PCT:
        return "inside"
    if inside_pct >= PARTIAL_MIN_PCT:
        return "partial"
    if inside_pct > 0:
        return "verify"
    return "outside"


def _geometries(geojson: Any, types: Tuple[str, ...]) -> List[Dict[str, Any]]:
    features = geojson.get("features") if isinstance(geojson, dict) else None
    return [f["geometry"] for f in features or [] if (f.get("geometry") or {}).get("type") in types]


def shape_to_test(site: Any) -> Tuple[str, List[Dict[str, Any]]]:
    """The project's parcel boundary (all its parcels together), or its point when it has no boundary."""
    boundary = _geometries(site, ("Polygon", "MultiPolygon"))
    if boundary:
        return "boundary", boundary
    return "point", _geometries(site, ("Point",))[:1]


# ST_Intersection runs on USDA's exact outlines; only the copy drawn on the map is simplified (about 5 m).
_MEASURE_SQL = """
WITH raw AS MATERIALIZED (
    SELECT ST_MakeValid(ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(:shape), 4326))) AS g
),
shape AS MATERIALIZED (
    SELECT ST_UnaryUnion(ST_CollectionExtract(g, :dimension)) AS g FROM raw
),
overlap AS (
    SELECT ST_Union(ST_Intersection(r.geom, s.g)) AS g
    FROM {areas} r JOIN shape s ON ST_Intersects(r.geom, s.g)
)
SELECT
    EXISTS (SELECT 1 FROM {counties} c JOIN shape s ON ST_Intersects(c.geom, s.g)) AS in_us,
    (SELECT description FROM {areas} LIMIT 1) AS description,
    ST_Area(shape.g::geography) AS total_sq_m,
    COALESCE(ST_Area(overlap.g::geography), 0) AS inside_sq_m,
    overlap.g IS NOT NULL AS touches,
    (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'type', 'Feature',
            'geometry', ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.00005), 6)::jsonb,
            'properties', jsonb_build_object('objectid', r.objectid, 'description', r.description)
        )), '[]'::jsonb)
        FROM {areas} r JOIN shape s ON ST_DWithin(r.geom, s.g, 0.02)
    ) AS features
FROM shape, overlap
"""


def _measure(shape: str, geometries: List[Dict[str, Any]]) -> Dict[str, Any]:
    areas = section_data_source_resolver.get_table_sync("US", "financial_incentives", "reap_ineligible")
    # The county table covers the 50 states, DC, Puerto Rico and the territories, as the USDA data does.
    counties = section_data_source_resolver.get_table_sync("US", "county_sentiment_analysis", "boundary")
    db = next(get_db())
    try:
        row = db.execute(
            text(_MEASURE_SQL.format(areas=areas, counties=counties)),
            {
                "shape": json.dumps({"type": "GeometryCollection", "geometries": geometries}),
                "dimension": 1 if shape == "point" else 3,
            },
        ).mappings().first()
        return dict(row)
    finally:
        db.close()


def _shown_pct(pct: float) -> float:
    """One decimal, rounded down, so a shown 95.0% or 5.0% has really reached that threshold."""
    return math.floor(round(pct, 6) * 10) / 10


def common_content() -> List[Dict[str, Any]]:
    """The REAP content shown under every result, in order. Each item has text, rows, bullets or lines."""
    return [
        {
            "heading": "About REAP (Rural Energy for America Program)",
            "text": (
                "The Rural Energy for America Program (REAP), run by USDA Rural Development, supports renewable energy "
                "and energy efficiency projects for agricultural producers and rural small businesses through grants "
                "and guaranteed loans."
            ),
        },
        {
            "heading": "Current status",  # wording last checked against rd.usda.gov on 2026-12-28
            "text": (
                "Grant applications are currently closed; guaranteed loan applications remain open. "
                "Revised grant rules took effect on October 16, 2026."
            ),
        },
        {
            "heading": "REAP Program Overview",
            "columns": ["Program Criteria", "Eligibility Details"],
            "rows": [
                ["Location", "Outside cities or towns above 50,000 people and their adjoining urbanized areas"],
                ["Applicant", "Agricultural producer, or small business located in a rural area"],
                ["Federal share", "Up to 25% of project cost"],
                ["Renewable energy grant", "$1,500 to $500,000"],
                ["Efficiency grant", "$1,500 to $250,000"],
                ["Timing", "Apply 12 to 24 months after completion (up to 36 months in the first window)"],
                ["Site control", "Owned or leased from 12 months before the project period through application"],
            ],
        },
        {
            "heading": "Solar and storage restrictions",
            "bullets": [
                "Ground-mounted solar on cropland does not qualify for a grant.",
                "Ground-mounted solar needs documented historical energy use commensurate with the system.",
                "Standalone storage and storage retrofits are excluded.",
                "Solar components from designated foreign adversaries are barred, except in systems installed "
                "before the rule.",
                "For guaranteed loans, ground-mounted solar above 50 kW is ineligible.",
            ],
        },
        {
            "heading": "Project fit",
            "text": (
                "REAP is aimed at on-farm and small business energy systems. With the $500,000 cap, the full 25% share "
                "is reached at a project cost of $2 million, so REAP is unlikely to be a significant funding source "
                "for utility-scale projects."
            ),
        },
        {
            "heading": "Source and disclaimer",
            "lines": [
                {"text": (
                    "The information pertaining to the USDA Rural Energy for America Program (REAP) is obtained from "
                    "the official website of the United States Department of Agriculture (USDA), Rural Development."
                )},
                {"text": (
                    "Source: United States Department of Agriculture (USDA) \u2013 "
                    "Rural Energy for America Program (REAP)"
                )},
                {
                    "text": "Official Reference:",
                    "link": {"text": "USDA Rural Energy for America Program (REAP)", "url": REAP_URL},
                },
            ],
        },
    ]


def screen_site(site: Any) -> Dict[str, Any]:
    """Screen a site; returns the report section's ``reapScreening`` and ``reapAreas`` (map shapes).

    Never raises: when the data cannot be read the result is "Not assessed".
    """
    shape, geometries = shape_to_test(site)
    measured: Dict[str, Any] = {}
    if geometries:
        try:
            measured = _measure(shape, geometries)
        except Exception as e:
            # Not the message: a database error quotes the query values, which hold the parcel outline.
            logger.error(f"REAP screening could not read the USDA data: {type(e).__name__}")

    # No description means the USDA table is empty.
    covered = bool(measured.get("in_us") and measured.get("description"))
    values: Dict[str, str] = {}
    status = "not_assessed"

    if covered:
        total, inside = measured["total_sq_m"] or 0.0, measured["inside_sq_m"]
        if shape == "point":
            inside_pct = 100.0 if measured["touches"] else 0.0
        else:
            inside_pct = inside / total * 100 if total else 0.0
            shown = _shown_pct(inside_pct)
            values = {
                "inside_pct": f"{shown:.1f}",
                "outside_pct": f"{100 - shown:.1f}",
                "inside_acres": f"{inside / SQ_M_PER_ACRE:,.2f}",
            }
        status = classify(covered, inside_pct)

    result = RESULTS[status]
    features = [
        {**f, "properties": {**f["properties"], "fillColor": AREA_COLOR, "fillOpacity": 0.45,
                             "strokeColor": "#7A5C00", "strokeWidth": 2}}
        for f in measured.get("features") or []
    ]
    return {
        "reapScreening": {
            "status": status,
            "label": result["label"],
            "title": result["title"],
            "text": result["text"].format(**values),
            "content": common_content(),
        },
        "reapAreas": {"type": "FeatureCollection", "features": features},
    }
