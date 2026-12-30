"""Interconnection procedure lookup and its path into the PDF payload (no database)."""

from contextlib import contextmanager

import pytest

from app.api.v1 import electric_infra
from app.services.report_request_builder import _normalize_electrical_payload


def _territories(*items):
    return {
        "type": "FeatureCollection",
        "features": [
            {"properties": {"service_territory_name": n, "state": s, "coverage_percent": c}}
            for n, s, c in items
        ],
    }


@pytest.fixture
def db(monkeypatch):
    """Fake connection: set `db.rows` or `db.error`; `db.params` records the query."""

    class Fake:
        rows: list = []
        error = None
        params = None

        def execute(self, _sql, params):
            if self.error:
                raise self.error
            self.params = params
            return self

        def mappings(self):
            return self

        def all(self):
            return self.rows

    fake = Fake()

    @contextmanager
    def connection():
        yield fake

    monkeypatch.setattr(electric_infra, "get_db_connection_with_retry", connection)
    return fake


def test_filters_by_project_state(db):
    db.rows = [{"operator_id": "comed_il", "application_and_fees": " ", "timeline": [{"fee": ""}]}]

    result = electric_infra.get_interconnection_procedures(" il ", _territories(("COMMONWEALTH EDISON CO", "IL", 100)))

    assert db.params == {"state": "IL"}
    assert result == [{"operator_id": "comed_il", "operator_name": "Commonwealth Edison",
                       "application_and_fees": None, "timeline": [{"fee": None}], "contacts": [], "contacts_format": 2,
                       "matched_territory": "COMMONWEALTH EDISON CO", "matched_by": "service_territory",
                       "pre_application_report": None, "online_application_and_documentation": None}]


def test_nothing_on_file_for_state(db):
    assert electric_infra.get_interconnection_procedures("AK", _territories()) == []


def test_no_state_skips_the_database(db):
    assert electric_infra.get_interconnection_procedures("", _territories()) == []
    assert db.params is None


def test_database_error_is_not_reported_as_no_match(db):
    db.error = RuntimeError("permission denied")

    assert electric_infra.get_interconnection_procedures("IL", _territories()) is None


def test_failed_territory_lookup_is_not_reported_as_no_match(db):
    assert electric_infra.get_interconnection_procedures("IL", None) is None


def test_only_the_utilities_serving_the_site_largest_first(db):
    db.rows = [{"operator_id": i} for i in
               ("central_hudson_gas_electric_ny", "national_grid_ny", "nyseg_and_rg_e_ny")]
    site = _territories(("NIAGARA MOHAWK POWER CORP.", "NY", 4), ("NEW YORK STATE ELEC & GAS CORP", "NY", 96),
                        ("VILLAGE OF GREENE - (NY)", "NY", 1))

    result = electric_infra.get_interconnection_procedures("NY", site)

    assert [p["operator_id"] for p in result] == ["nyseg_and_rg_e_ny", "national_grid_ny"]


def test_utility_with_no_procedure_on_file_gets_none(db):
    db.rows = [{"operator_id": "comed_il"}]

    assert electric_infra.get_interconnection_procedures("IL", _territories(("AMEREN ILLINOIS CO", "IL", 100))) == []


@pytest.mark.parametrize(
    "payload, status",
    [
        ({}, "not_generated"),
        ({"interconnection_procedures": None}, "error"),
        ({"interconnection_procedures": []}, "ok"),
    ],
)
def test_pdf_payload_status(payload, status):
    out = _normalize_electrical_payload(dict(payload))

    assert out["interconnection_status"] == status


def test_contact_lines_become_a_table(db):
    db.rows = [{"operator_id": "x", "online_application_and_documentation":
                "Apply online.\nMailing address and contact: mail forms to 2 Main St, Oakbrook, IL 60181; "
                "phone - 1-630-576-8158; email - ic@example.com"}]

    db.rows[0]["operator_id"] = "comed_il"
    result = electric_infra.get_interconnection_procedures("IL", _territories(("COMMONWEALTH EDISON CO", "IL", 100)))[0]

    assert result["online_application_and_documentation"] == "Apply online."
    assert result["contacts"] == [
        {"type": "Email", "detail": "ic@example.com"},
        {"type": "Phone", "detail": "1-630-576-8158"},
        {"type": "Mail", "detail": "2 Main St, Oakbrook, IL 60181"},
    ]


def test_contacts_keep_only_the_address_or_number():
    procedure = {"online_application_and_documentation": "\n".join([
        "Distributed generation contact dg@avangrid.com for NYSEG and RG&E",
        "Energy storage interconnection questions go to DG@avangrid.com.",
        "Fax (207) 990-6990 for net metering; call (808) 871-8461 ext. 2445 for Maui",
        "Applications are sent to: Tyler Dornquast, Avista, PO Box 3727, Spokane, WA 99220-3727",
        "Applications are sent to Avista at PO Box 3727, Spokane, WA 99220-3727",
        "Mail to ComEd, Attn: Services, 2 Lincoln Center, Oakbrook Terrace, IL 60181",
        "Contact form at https://example.com or see the mailing address page",
    ])}

    electric_infra._split_contacts(procedure)

    assert [(c["type"], c["detail"]) for c in procedure["contacts"]] == [
        ("Email", "dg@avangrid.com"),
        ("Phone", "(808) 871-8461 ext. 2445"),
        ("Fax", "(207) 990-6990"),
        ("Mail", "Tyler Dornquast, Avista, PO Box 3727, Spokane, WA 99220-3727"),
        ("Mail", "ComEd, Attn: Services, 2 Lincoln Center, Oakbrook Terrace, IL 60181"),
    ]


@pytest.mark.parametrize(
    "territories, coverage, source",
    [
        ([("AMEREN ILLINOIS COMPANY", "IL", 100)], {}, "service_territory"),
        ([], {"Pacific Gas & Electric Company": 100}, "coverage_map"),
        ([("WAPA-- WESTERN AREA POWER ADMINISTRATION", "CO", 100)], {"Xcel_energy": 100}, "coverage_map"),
        ([], {}, "unidentified"),
    ],
)
def test_where_the_site_utility_comes_from(territories, coverage, source):
    assert electric_infra.interconnection_source(_territories(*territories), coverage) == source


def test_failed_lookups_have_no_source():
    assert electric_infra.interconnection_source(None, {}) is None
    assert electric_infra.interconnection_source(_territories(), None) is None


def test_coverage_map_is_used_only_when_no_territory_has_a_utility(db):
    db.rows = [{"operator_id": "pacific_gas_electric_ca"}, {"operator_id": "southern_california_edison_ca"}]
    coverage = {"Pacific Gas & Electric Company": 100}

    found = electric_infra.get_interconnection_procedures("CA", _territories(), coverage)
    other_utility = electric_infra.get_interconnection_procedures(
        "CA", _territories(("MODESTO IRRIGATION DISTRICT", "CA", 100)), coverage
    )

    assert [(p["operator_id"], p["matched_by"]) for p in found] == [("pacific_gas_electric_ca", "coverage_map")]
    assert other_utility == []


def test_failed_coverage_lookup_is_not_reported_as_no_match(db):
    assert electric_infra.get_interconnection_procedures("CA", _territories(), None) is None


def test_coverage_is_queried_only_when_needed(monkeypatch):
    calls = []

    def lookup(wkb):
        calls.append(wkb)
        raise RuntimeError("timeout")

    monkeypatch.setattr(electric_infra, "get_coverage_utilities", lookup)
    served = _territories(("COMMONWEALTH EDISON CO", "IL", 100))

    assert electric_infra.find_coverage_utilities(served, "00") == {} and calls == []
    assert electric_infra.find_coverage_utilities(_territories(), "00") is None and calls == ["00"]
