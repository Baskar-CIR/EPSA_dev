"""Distribution Interconnection Procedure PDF subsection."""

import re

import pytest
from reportlab.lib.pagesizes import letter
from reportlab.platypus import Paragraph, SimpleDocTemplate, Table

from tests.unit.pdf.helpers import paragraph_blob
from tests.unit.pdf.test_electrical_pdf_empty_subsections import _processor

PROCEDURE = {
    "operator_id": "comed_il",
    "operator_name": "ComEd",
    "state": "IL",
    "summary_of_findings": "Export < 25 kW & inverter based\nSecond line",
    "process_flow": [
        {"order": 1, "step": "Apply", "actor": "customer", "actor_inferred": True,
         "source_document": "Manual", "source_page": None, "source_url": "https://example.com/a?b=1&c=2"},
    ] * 60,
    "timeline": [{"level": "Level 1", "review_days": "22 business days", "fee": None}],
}


def _render(**electrical):
    from app.api.v1.endpoints.pdf.pdf_models import ElectricalInfrastructureData, Section

    processor = _processor()
    section = Section(
        sectionName="electrical-infrastructure",
        title="Electrical Infrastructure",
        electricalInfrastructureData=ElectricalInfrastructureData(**electrical),
    )
    return processor.process_section(section)


def test_procedure_block(tmp_path):
    flowables = _render(
        interconnection_status="ok",
        interconnection_procedures=[PROCEDURE],
    )
    blob = paragraph_blob(flowables)

    assert "Distribution Interconnection Procedure: ComEd (IL)" in blob
    assert "overlaps more than one utility" not in blob
    assert "Export < 25 kW & inverter based" in blob
    assert "Not stated" in blob
    captions = paragraph_blob([f for flow in flowables for f in getattr(flow, "_content", [])])
    assert "Interconnection review levels ComEd" in captions
    assert not [f for f in flowables if isinstance(f, Table)]  # the figures replace the step and level tables

    # Long tables must split across pages instead of failing the build.
    SimpleDocTemplate(str(tmp_path / "out.pdf"), pagesize=letter).build(
        [f for f in flowables if isinstance(f, (Paragraph, Table))]
    )


@pytest.mark.parametrize(
    "electrical, message",
    [
        ({"interconnection_status": "error"}, "could not be loaded"),
        ({"interconnection_status": "not_generated"}, "was not generated"),
        ({}, "was not generated"),
        ({"interconnection_status": "ok", "interconnection_procedures": []}, "No interconnection procedure is on file for the utility serving this site"),
    ],
)
def test_empty_states(electrical, message):
    assert message in paragraph_blob(_render(**electrical))


def test_figures_split_long_flows_and_skip_charts_without_days():
    from app.api.v1.endpoints.pdf.pdf_interconnection_figures import review_days_number, review_levels_drawing

    captions = [
        f.getPlainText() for flow in _render(interconnection_status="ok", interconnection_procedures=[PROCEDURE])
        for f in getattr(flow, "_content", []) if isinstance(f, Paragraph)
    ]

    assert sum("Interconnection process ComEd (part" in c for c in captions) == 6  # 60 steps, ten per figure
    assert review_days_number("ten (10) Business Days") == 10
    assert review_days_number("2 weeks") is None
    assert review_levels_drawing([{"level": "Level 1"}], "Helvetica", "Helvetica-Bold") is None


def test_bullets_start_with_a_capital_and_levels_without_days_keep_a_table():
    procedure = {**PROCEDURE, "summary_of_findings": "export is limited\nkVA ratings apply",
                 "timeline": [{"level": "Level 1", "fee": "$50"}]}
    flowables = _render(interconnection_status="ok", interconnection_procedures=[procedure])

    blob = paragraph_blob(flowables)
    assert "Export is limited" in blob
    assert "kVA ratings apply" in blob
    assert len([f for f in flowables if isinstance(f, Table)]) == 1


def test_web_link_list_is_left_out():
    procedure = {**PROCEDURE, "online_application_and_documentation":
                 "Apply online.\n1. FAQs, https://example.com/faq; 2. Apply Now, https://example.com/apply"}
    blob = paragraph_blob(_render(interconnection_status="ok", interconnection_procedures=[procedure]))

    assert "Apply online." in blob
    assert "FAQs" not in blob and "Apply Now" not in blob


def test_operator_id_cannot_add_markup_to_link_keys():
    procedure = {**PROCEDURE, "operator_id": 'x"></a><img src="secret.png"/><a href="',
                 "application_and_fees": "Level 1: $50; Level 2: $60", "contacts": [{"type": "Email", "detail": "a@b.com"}]}
    charted = _render(interconnection_status="ok", interconnection_procedures=[procedure])
    tabled = _render(interconnection_status="ok", interconnection_procedures=[
        {**procedure, "timeline": [{"level": "Level 1"}]}])  # no review days, so the levels table is drawn

    flowables = [f for flow in charted + tabled for f in [flow, *getattr(flow, "_content", [])]]
    keys = [f._bookmark_key for f in flowables if "interconnection" in getattr(f, "_bookmark_key", "")]

    for kind in ("flow", "levels_chart", "levels", "fees", "contacts"):
        assert any(f"interconnection_{kind}_" in key for key in keys), kind
    assert all(re.fullmatch(r"[A-Za-z0-9_]+", key) for key in keys), keys


def test_every_matched_utility_is_listed_when_the_site_overlaps_two():
    other = {**PROCEDURE, "operator_id": "x", "operator_name": "Other Utility"}
    blob = paragraph_blob(_render(interconnection_status="ok", interconnection_procedures=[PROCEDURE, other]))

    assert "overlaps more than one utility" in blob
    assert "Procedure: ComEd (IL)" in blob and "Procedure: Other Utility (IL)" in blob


@pytest.mark.parametrize(
    "source, procedures, message",
    [
        ("coverage_map", [PROCEDURE], "identified from the coverage map"),
        ("unidentified", [], "could not be identified"),
        ("coverage_map", [], "No interconnection procedure is on file"),
    ],
)
def test_source_of_the_site_utility_is_stated(source, procedures, message):
    blob = paragraph_blob(_render(
        interconnection_status="ok", interconnection_procedures=procedures, interconnection_source=source))

    assert message in blob
