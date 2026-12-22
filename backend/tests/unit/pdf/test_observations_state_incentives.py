"""State Incentives sentence in the Observations & Recommendations financial bullet."""
from types import SimpleNamespace

from app.api.v1.endpoints.pdf.pdf_observations_recommendations_processor import (
    ObservationsRecommendationsProcessor,
)

LIC = [{"name": "Low-Income Community", "qualifies": False}]


def _summary(state_data, incentives=LIC):
    processor = ObservationsRecommendationsProcessor(SimpleNamespace(), {})
    section = SimpleNamespace(financialIncentivesData=incentives, stateIncentivesData=state_data)
    return processor._build_financial_summary(section)


def _state(technologies, solar=0, bess=0, name="Colorado"):
    return {
        "state_name": name,
        "technologies": technologies,
        "programs": {"solar": [{"name": f"s{i}"} for i in range(solar)],
                     "bess": [{"name": f"b{i}"} for i in range(bess)]},
    }


def test_solar_project_counts_solar_programs():
    text = _summary(_state(["solar"], solar=22, bess=8))
    assert "22 state incentive programs for Solar projects" in text
    assert "BESS" not in text
    assert "may open up" in text


def test_hybrid_lists_both_technologies():
    text = _summary(_state(["solar", "bess"], solar=22, bess=8))
    assert "22 state incentive programs for Solar projects" in text
    assert "8 for BESS projects" in text


def test_zero_programs_for_a_technology_is_stated():
    text = _summary(_state(["solar", "bess"], solar=1, bess=0))
    assert "1 state incentive program for Solar projects" in text
    assert "state incentive programs for BESS projects" in text and "were found in" in text


def test_no_programs_at_all_keeps_may_not():
    text = _summary(_state(["bess"], bess=0))
    assert "In addition" not in text
    assert "may not open up" in text


def test_data_center_only_or_old_report_adds_nothing():
    base = _summary(None)
    assert "state incentive" not in base
    assert _summary(_state([])) == base


def test_state_name_is_escaped():
    text = _summary(_state(["solar"], solar=2, name="A&B"))
    assert "A&amp;B" in text


def test_no_federal_data_still_reports_state_programs():
    text = _summary(_state(["solar"], solar=3), incentives=[])
    assert text.startswith("No federal financial incentive designations")
    assert "3 state incentive programs for Solar projects" in text
    assert _summary(None, incentives=[]) == "No financial incentive opportunities were identified for this site."
