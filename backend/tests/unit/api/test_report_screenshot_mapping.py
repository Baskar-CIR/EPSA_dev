from unittest.mock import patch

from app.api.v1.endpoints import reports


def test_financial_incentives_manifest_exposes_state_opportunity_zone_screenshot():
    screenshot_path = "projects/project-1/reports/job-1/state-opportunity-zones.jpg"
    with patch.object(reports.storage_service, "get_signed_url_unchecked", return_value="signed-url") as sign_url:
        main_url, tab_screenshots = reports._resolve_section_screenshots_from_paths(
            {"state-opportunity-zones": screenshot_path},
            "financial_incentives",
        )

    assert main_url == "signed-url"
    assert tab_screenshots == {"state-opportunity-zones": "signed-url"}
    sign_url.assert_called_once_with(
        screenshot_path,
        expiration_seconds=reports.REPORT_VIEW_URL_SECONDS,
    )
