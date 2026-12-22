"""Unit tests for section data source resolver and US table config."""

from pathlib import Path
import re

import pytest

from app.data.countries.us.data_sources import us_section_data_sources
from app.services.section_data_source_resolver import (
    SectionDataSourceError,
    assert_safe_qualified_table,
    section_data_source_resolver,
)

# Expected US logical keys → qualified tables (covers recent migrations).
EXPECTED_US_TABLES = {
    ("executive_summary", "states_summary"): "public.executive_summary",
    ("county_sentiment_analysis", "boundary"): "public.county_boundary",
    ("county_sentiment_analysis", "places"): "public.us_places",
    ("county_sentiment_analysis", "csa"): "public.csa",
    ("land_ownership_details", "parcels"): "public.us_parcels",
    ("constraint_map_analysis", "parcels"): "public.us_parcels",
    ("constraint_map_analysis", "wetland"): "public.wetland",
    ("constraint_map_analysis", "state_wetlands"): "public.state_wetlands",
    ("constraint_map_analysis", "floodland"): "public.floodland",
    ("constraint_map_analysis", "buildings"): "public.us_buildings",
    ("constraint_map_analysis", "roads"): "public.us_roads",
    ("constraint_map_analysis", "tree_canopy"): "public.tree_canopy",
    ("constraint_map_analysis", "usa_tree_canopy"): "public.usa_tree_canopy_v2025",
    ("constraint_map_analysis", "transmission_lines"): "public.transmission_lines",
    ("site_access", "ports"): "public.us_port",
    ("electrical", "transmission_lines"): "public.transmission_lines",
    ("electrical", "distribution_lines"): "public.us_distribution_lines",
    ("electrical", "distribution_lines_leadgen"): "public.us_distribution_lines_leadgen",
    ("electrical", "substations"): "public.us_substations",
    ("electrical", "service_territory"): "public.electric_retail_service_territory",
    ("electrical", "eia_prices"): "public.eia_monthly_average_electricity_price",
    ("electrical", "interconnection_queue"): "public.transmission_interconnection_queue",
    ("iso_procedure_timeline", "independent_system_operators"): "public.independent_system_operators",
    ("battery_sizing", "electrical_database"): "public.bess_electrical_database",
    ("environmental_due_diligence", "critical_habitat"): "public.critical_habitat",
    ("environmental_due_diligence", "endangered_species"): "public.endangered_species_range",
    ("environmental_due_diligence", "nrhp"): "public.nrhp",
    ("environmental_due_diligence", "state_archaeological"): "public.us_s_archaeological",
    ("environmental_due_diligence", "nced"): "public.nced",
    ("environmental_due_diligence", "wetland"): "public.wetland",
    ("environmental_due_diligence", "state_wetlands"): "public.state_wetlands",
    ("environmental_due_diligence", "land_cover"): "public.land_cover",
    ("protected_species_analysis", "critical_habitat"): "public.critical_habitat",
    ("powerplants", "powerplant"): "public.us_powerplant",
    ("gas_pipelines", "pipelines"): "public.us_pipelines",
    ("existing_datacenters", "datacenters"): "public.us_datacenters",
    ("waterbodies", "waterbodies"): "public.waterbodies",
    ("fiber_optics", "fiber"): "public.fiber_optics_data",
    ("aviation_communication_compliance", "faa_obstacles"): "public.us_faa_obstacles",
    ("fcc", "tv_stations"): "public.us_tv_stations",
    ("soil_survey", "soil"): "public.soil_database",
    ("topography", "slope_percentage"): "public.slope_percentage",
    ("fema_nri_analysis", "nri"): "public.us_national_risk_index",
    ("financial_incentives", "energy_community"): "public.energy_community",
    ("financial_incentives", "opportunity_zones"): "public.opportunity_zones",
    ("financial_incentives", "ec_lic"): "public.ec_lic",
    ("financial_incentives", "state_incentives"): "public.statewise_energy_incentives",
    ("permitting", "state_boundary"): "public.state_boundary",
    ("permitting", "permitting"): "public.permitting",
    ("permitting", "permit_test"): "public.permit_test",
    ("zoning", "parcels"): "public.us_parcels",
    ("meteorology_assessment", "earthquake_hazard"): "public.us_earthquake_hazard",
}

# API modules that may still pass table names as optional defaults / docs.
# Keep this list intentional — prefer resolving via sectionDataSources.
_HARDCODED_TABLE_ALLOWLIST: set[str] = set()


@pytest.mark.asyncio
async def test_get_table_us_county_boundary():
    table = await section_data_source_resolver.get_table(
        "US", "county_sentiment_analysis", "boundary"
    )
    assert table == "public.county_boundary"


@pytest.mark.asyncio
async def test_get_table_missing_raises():
    with pytest.raises(SectionDataSourceError):
        await section_data_source_resolver.get_table(
            "US", "nonexistent_section", "foo"
        )


@pytest.mark.asyncio
async def test_get_table_missing_key_optional_returns_none():
    table = await section_data_source_resolver.get_table(
        "US", "hurricanes", "tracks", required=False
    )
    assert table is None


def test_get_table_sync_matches_async_defaults():
    for (section_id, logical_key), expected in EXPECTED_US_TABLES.items():
        assert (
            section_data_source_resolver.get_table_sync("US", section_id, logical_key)
            == expected
        )


def test_get_table_sync_missing_raises():
    with pytest.raises(SectionDataSourceError):
        section_data_source_resolver.get_table_sync("US", "electrical", "missing_key")


def test_get_table_sync_unknown_country_raises():
    with pytest.raises(SectionDataSourceError):
        section_data_source_resolver.get_table_sync("ZZ", "electrical", "substations")


def test_us_section_data_sources_contains_expected_keys():
    sources = us_section_data_sources()
    for section_id, logical_key in EXPECTED_US_TABLES:
        assert section_id in sources, f"missing section {section_id}"
        assert logical_key in sources[section_id].tables, (
            f"missing key {logical_key} in {section_id}"
        )
        assert sources[section_id].tables[logical_key] == EXPECTED_US_TABLES[
            (section_id, logical_key)
        ]


def test_all_configured_tables_are_safe_qualified_names():
    sources = us_section_data_sources()
    for section_id, cfg in sources.items():
        for logical_key, table in cfg.tables.items():
            assert assert_safe_qualified_table(table) == table, (
                f"{section_id}.{logical_key}={table!r}"
            )


@pytest.mark.parametrize(
    "table",
    [
        "public.us_parcels",
        "public.executive_summary",
        "schema_a.table_b",
        "simple_table",
    ],
)
def test_assert_safe_qualified_table_accepts_valid(table):
    assert assert_safe_qualified_table(table) == table


@pytest.mark.parametrize(
    "table",
    [
        "",
        "public.us-parcels",
        "public.us parcels",
        "public.;drop table",
        "public.us_parcels;--",
        "../../etc/passwd",
        None,
    ],
)
def test_assert_safe_qualified_table_rejects_invalid(table):
    with pytest.raises(SectionDataSourceError):
        assert_safe_qualified_table(table)  # type: ignore[arg-type]


def test_no_hardcoded_public_sql_tables_in_api_modules():
    """
    Regression guard: SQL in app/api should not hardcode ``FROM/JOIN public.*``.
    Table names belong in country sectionDataSources and are resolved at runtime.
    """
    api_root = Path(__file__).resolve().parents[3] / "app" / "api"
    pattern = re.compile(
        r"\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+public\.[a-zA-Z_][a-zA-Z0-9_]*",
        re.IGNORECASE,
    )
    # Also catch string literals used as table args: table="public.foo"
    literal_pattern = re.compile(
        r"""(?:table|table_name|schema_table)\s*=\s*["']public\.[a-zA-Z_][a-zA-Z0-9_]*["']"""
    )

    offenders: list[str] = []
    for path in api_root.rglob("*.py"):
        rel = path.relative_to(api_root).as_posix()
        if any(rel.endswith(allowed) or rel == allowed for allowed in _HARDCODED_TABLE_ALLOWLIST):
            continue
        text = path.read_text(encoding="utf-8")
        for i, line in enumerate(text.splitlines(), start=1):
            stripped = line.lstrip()
            if stripped.startswith("#"):
                continue
            if pattern.search(line) or literal_pattern.search(line):
                offenders.append(f"{rel}:{i}: {line.strip()}")

    assert not offenders, (
        "Hardcoded public.* SQL tables found (add to sectionDataSources / resolver):\n"
        + "\n".join(offenders)
    )
