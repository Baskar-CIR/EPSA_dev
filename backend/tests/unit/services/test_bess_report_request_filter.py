import pytest

pytest.importorskip("reportlab")

from app.api.v1.endpoints.pdf.bess_mandatory_fields import filter_bess_properties_for_report


def test_filter_bess_properties_for_report_strips_extra_columns():
    props = {
        "owner_name": "Central Hudson",
        "category": "discharging",
        "feeder_id": "F-1",
        "substation_name": "RHINEBECK",
        "discharge_maximum_hosting_capacity_(mw)": 6,
        "distance_from_edge": 0.12,
        "custom_utility_metric": 7,
        "object_id": 99,
    }
    filtered = filter_bess_properties_for_report(props)
    assert "custom_utility_metric" not in filtered
    assert "object_id" not in filtered
    assert "section_id" not in filtered
    assert filtered["feeder_id"] == "F-1"
    assert filtered["distance_from_edge"] == 0.12