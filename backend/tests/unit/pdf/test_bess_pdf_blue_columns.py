import pytest

pytest.importorskip("reportlab")

from app.api.v1.endpoints.pdf.bess_pdf_blue_columns import (
    BESS_PDF_MAX_SEGMENT_COLUMNS,
    filter_bess_properties_for_pdf,
    is_bess_pdf_excluded_display_field,
    plan_bess_pdf_segment_column_keys,
    resolve_bess_pdf_report_columns,
)
from app.api.v1.endpoints.pdf.pdf_electrical_infrastructure_processor import (
    ElectricalInfrastructureProcessor,
)
from app.api.v1.endpoints.pdf.pdf_numbering_manager import DocumentStateManager
from app.api.v1.endpoints.pdf.pdf_styles import create_pdf_styles


def test_central_hudson_pdf_blue_omits_section_id_and_hca_refresh():
    row = {
        "owner_name": "Central Hudson",
        "category": "discharging",
        "feeder_id": "7053",
        "section_id": "PR10H_5 2907",
        "substation_name": "RHINEBECK",
        "nyiso_load_zone": "G",
        "base_voltage_(kvll)": 13.2,
        "phases": "ABC",
        "discharge_maximum_hosting_capacity_(mw)": 6,
        "hca_refresh_date": "2026-04-01",
        "thermal_discharging_from_load_(mw)": 4.1,
        "distance_from_edge": 0.12,
        "object_id": 1,
    }
    cols = resolve_bess_pdf_report_columns(row.keys(), [row])
    assert "section_id" not in cols
    assert "hca_refresh_date" not in cols
    assert "thermal_discharging_from_load_(mw)" not in cols
    assert "feeder_id" in cols
    assert "base_voltage_(kvll)" in cols
    assert "distance_from_edge" not in cols

    filtered = filter_bess_properties_for_pdf(row)
    # Row payload may keep wide mandatory keys for PDF filler columns; display uses blue resolver.
    assert filtered["feeder_id"] == "7053"
    assert filtered["distance_from_edge"] == 0.12


def test_plan_bess_pdf_segment_table_caps_at_nine_and_fills_by_name():
    proc = ElectricalInfrastructureProcessor(
        DocumentStateManager(),
        create_pdf_styles(),
    )
    lines = [
        {
            "owner_name": "Central Hudson",
            "category": "discharging",
            "feeder_id": "F-1",
            "substation_name": "RHINEBECK",
            "nyiso_load_zone": "G",
            "phases": "ABC",
            "base_voltage_(kvll)": 13.2,
            "discharge_maximum_hosting_capacity_(mw)": 6,
            "discharge_minimum_hosting_capacity_(mw)": 1,
            "distance_to_substation": 0.4,
        },
        {
            "owner_name": "Central Hudson",
            "category": "charging",
            "feeder_id": "F-2",
            "substation_name": "RHINEBECK",
            "nyiso_load_zone": "G",
            "phases": "ABC",
            "base_voltage_(kvll)": 13.2,
            "discharge_maximum_hosting_capacity_(mw)": 8,
            "discharge_minimum_hosting_capacity_(mw)": 2,
            "distance_to_substation": 0.9,
        },
    ]

    def line_to_dict(line):
        return line

    display_rows = [proc._flatten_bess_row(line) for line in lines]
    keys = set()
    for row in display_rows:
        keys.update(row.keys())

    segment_cols = plan_bess_pdf_segment_column_keys(
        lines,
        line_to_dict,
        keys,
        display_rows,
        proc._partition_constant_vs_varying_fields,
    )
    assert len(segment_cols) <= BESS_PDF_MAX_SEGMENT_COLUMNS
    assert "feeder_id" in segment_cols
    assert "distance_to_substation" not in segment_cols
    assert not any(is_bess_pdf_excluded_display_field(k) for k in segment_cols)


def test_national_grid_feeder_pdf_blue_excludes_urls():
    row = {
        "owner_name": "national_grid",
        "category": "charging",
        "sub_category": "feeder_level",
        "feeder_circuit_designation_file": 796,
        "feeder_voltage_kv": 13.2,
        "feeder_maximum_hosting_capacity_mw": 8,
        "gridforce_feeder_url": "https://example.com",
        "nyiso_transmission_subzone": "zone",
        "distance_from_edge": 0.0,
    }
    cols = resolve_bess_pdf_report_columns(row.keys(), [row])
    assert "feeder_maximum_hosting_capacity_mw" in cols
    assert "gridforce_feeder_url" not in cols
    assert "nyiso_transmission_subzone" not in cols
    assert "distance_from_edge" not in cols