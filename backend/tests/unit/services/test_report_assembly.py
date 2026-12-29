"""What generation prepares for the export: external images and print-ready Claude text."""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from app.services import ai_report_writer, report_assembly


def test_image_urls_finds_external_images_once():
    sections = {
        "iso_procedure_timeline": {"data": {"items": [{"image_url": "https://iso.example/a.png"},
                                                      {"image_url": "https://iso.example/a.png"}]}},
        "existing_datacenters": {"data": {"rows": [{"map_image_firebase_url": "projects/p/dc.png"},
                                                   {"map_image_firebase_url": "https://cdn.example/dc.png"}]}},
        "protected_species_analysis": {"data": [{"image_url": None}, {"image_url": "http://fws.example/s.jpg"}]},
    }
    assert report_assembly.image_urls(sections) == [
        "https://iso.example/a.png", "https://cdn.example/dc.png", "http://fws.example/s.jpg",
    ]


def test_image_bytes_prefers_the_stored_copy():
    token = report_assembly.use_assets({"https://iso.example/a.png": b"STORED"})
    try:
        with patch.object(report_assembly, "fetch_image") as fetch:
            assert report_assembly.image_bytes("https://iso.example/a.png") == b"STORED"
            fetch.assert_not_called()
            fetch.return_value = (b"LIVE", "image/png")
            assert report_assembly.image_bytes("https://other.example/b.png") == b"LIVE"
    finally:
        report_assembly.reset_assets(token)
    assert report_assembly.image_bytes("") is None


def test_pdf_ready_text_is_stored_with_its_template():
    insights = {"project_overview": ["The <b>Bee</b> project."], "observations": ["<b>Site:</b> ok"]}
    ready = ai_report_writer.pdf_ready(insights, ["t1"])
    assert ready["template_observations"] == ["t1"]
    assert ready["observations_pdf"] == [ai_report_writer.to_pdf_bold("<b>Site:</b> ok")]
    assert ready["project_overview_pdf"] == [ai_report_writer.to_pdf_bold("The <b>Bee</b> project.")]


@pytest.mark.parametrize("saved, county, state", [
    ({"county": "Sangamon", "state_code": "IL"}, "Sangamon", "IL"),
    (None, "Sangamon", "IL"),  # nothing saved: the values the report was generated with
    ("123 Main St, Springfield, IL 62701", None, None),  # free text was not looked up on the map
])
def test_project_details_keep_the_looked_up_county_and_state(saved, county, state):
    read = AsyncMock(return_value={"projectName": "P", "projectLocation": saved})
    with patch("app.services.fb_db_service.DatabaseService.get_document", read):
        details = asyncio.run(report_assembly.project_details("p", "Sangamon", "IL"))
    assert (details["county"], details["state_code"]) == (county, state)
