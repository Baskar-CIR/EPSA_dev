import pytest

pytest.importorskip("reportlab")

from app.api.v1.endpoints.pdf.bess_pdf_blue_columns import is_bess_pdf_excluded_display_field


def test_pdf_excludes_distance_and_refresh_dates():
    assert is_bess_pdf_excluded_display_field("distance_from_edge")
    assert is_bess_pdf_excluded_display_field("distance_to_substation")
    assert is_bess_pdf_excluded_display_field("hca_refresh_date")
    assert is_bess_pdf_excluded_display_field("dg_conque_refresh_date")
    assert not is_bess_pdf_excluded_display_field("feeder_id")
    assert not is_bess_pdf_excluded_display_field("base_voltage_(kvll)")