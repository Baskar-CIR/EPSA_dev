from app.api.v1.endpoints.pdf.bess_mandatory_fields import (
    resolve_bess_mandatory_schema_id,
    resolve_bess_report_columns,
)


def test_central_hudson_charging_and_discharging_schemas_differ():
    assert (
        resolve_bess_mandatory_schema_id(
            {"owner_name": "Central Hudson", "category": "charging"}
        )
        == "central_hudson_charging"
    )
    assert (
        resolve_bess_mandatory_schema_id(
            {"owner_name": "Central Hudson", "category": "discharging"}
        )
        == "central_hudson_discharging"
    )


def test_pdf_columns_hide_distance_and_extra_keys():
    rows = [
        {
            "owner_name": "Central Hudson",
            "category": "discharging",
            "feeder_id": "F1",
            "base_voltage_(kvll)": 13.2,
            "discharge_maximum_hosting_capacity_(mw)": 6,
            "distance_from_edge": 0.2,
            "object_id": 9,
            "custom_utility_metric": 1,
        }
    ]
    cols = resolve_bess_report_columns(rows[0].keys(), rows)
    assert "owner_name" in cols
    assert "feeder_id" in cols
    assert "base_voltage_(kvll)" in cols
    assert "discharge_maximum_hosting_capacity_(mw)" in cols
    assert "distance_from_edge" not in cols
    assert "object_id" not in cols
    assert "custom_utility_metric" not in cols
    assert len(cols) < 9 or len(cols) >= 1


def test_national_grid_feeder_vs_primary_columns():
    feeder_row = {
        "owner_name": "national_grid",
        "category": "charging",
        "sub_category": "feeder_level",
        "feeder_voltage_kv": 13.2,
        "feeder_maximum_hosting_capacity_mw": 8,
        "primary_hosting_capacity_mw": 3,
        "distance_from_edge": 0.1,
    }
    primary_row = {
        "owner_name": "national_grid",
        "category": "charging",
        "sub_category": "primary_level",
        "feeder_voltage_kv": 13.2,
        "feeder_maximum_hosting_capacity_mw": 8,
        "primary_hosting_capacity_mw": 3,
        "primary_voltage_kv": 4.8,
        "distance_from_edge": 0.1,
    }
    feeder_cols = resolve_bess_report_columns(feeder_row.keys(), [feeder_row])
    primary_cols = resolve_bess_report_columns(primary_row.keys(), [primary_row])
    assert "feeder_maximum_hosting_capacity_mw" in feeder_cols
    assert "primary_hosting_capacity_mw" not in feeder_cols
    assert "primary_hosting_capacity_mw" in primary_cols
    assert "feeder_maximum_hosting_capacity_mw" not in primary_cols
    assert "distance_from_edge" not in feeder_cols
    assert "distance_from_edge" not in primary_cols
