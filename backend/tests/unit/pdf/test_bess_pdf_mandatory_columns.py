import pytest


def _processor():
    pytest.importorskip("matplotlib")
    pytest.importorskip("plotly")
    pytest.importorskip("reportlab")

    from app.api.v1.endpoints.pdf.pdf_electrical_infrastructure_processor import (
        ElectricalInfrastructureProcessor,
    )
    from app.api.v1.endpoints.pdf.pdf_numbering_manager import DocumentStateManager
    from app.api.v1.endpoints.pdf.pdf_styles import create_pdf_styles

    return ElectricalInfrastructureProcessor(DocumentStateManager(), create_pdf_styles())


def _flowable_text(flowables) -> str:
    parts = []
    for item in flowables:
        plain = getattr(item, "getPlainText", None)
        if callable(plain):
            parts.append(plain())
        elif hasattr(item, "_cellvalues"):
            for row in item._cellvalues:
                for cell in row:
                    cell_plain = getattr(cell, "getPlainText", None)
                    parts.append(cell_plain() if callable(cell_plain) else str(cell))
    return "\n".join(parts)


def test_bess_pdf_hides_distance_from_edge_and_keeps_mandatory_columns():
    proc = _processor()
    lines = [
        {
            "owner_name": "Central Hudson",
            "category": "discharging",
            "feeder_id": "F-1",
            "section_id": "S-1",
            "substation_name": "RHINEBECK",
            "nyiso_load_zone": "G",
            "phases": "ABC",
            "base_voltage_(kvll)": 13.2,
            "discharge_maximum_hosting_capacity_(mw)": 6,
            "distance_to_substation": 0.4,
            "distance_from_edge": 0.12,
            "object_id": 99,
            "custom_utility_metric": 7,
        },
        {
            "owner_name": "Central Hudson",
            "category": "discharging",
            "feeder_id": "F-2",
            "section_id": "S-2",
            "substation_name": "RHINEBECK",
            "nyiso_load_zone": "G",
            "phases": "ABC",
            "base_voltage_(kvll)": 13.2,
            "discharge_maximum_hosting_capacity_(mw)": 6,
            "distance_to_substation": 0.8,
            "distance_from_edge": 0.33,
            "object_id": 100,
            "custom_utility_metric": 8,
        },
    ]
    from app.api.v1.endpoints.pdf.pdf_models import ElectricalInfrastructureData, Section

    electrical = ElectricalInfrastructureData(
        county="Dutchess",
        state="NY",
        bess_distribution_lines=lines,
        total_bess_distribution_lines=2,
    )
    section = Section(
        sectionName="electrical-infrastructure",
        title="Electrical Infrastructure",
        electricalInfrastructureData=electrical,
    )
    request = type("Req", (), {"projectType": "bess", "projectComponents": []})()
    content = proc.process_section(section, request)
    blob = _flowable_text(content)
    assert "Distance From Edge" not in blob
    assert "Custom Utility Metric" not in blob
    assert "Object Id" not in blob
    assert "Hca Refresh Date" not in blob
    assert "Section Id" not in blob
    assert "Thermal Discharging From Load" not in blob
    assert "Feeder ID" in blob or "Feeder Id" in blob
    assert "Base Voltage" in blob or "Discharge Maximum" in blob
    assert "Shared infrastructure attributes" in blob or "Segment attributes" in blob
