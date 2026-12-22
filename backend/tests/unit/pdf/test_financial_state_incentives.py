"""State Incentives subsection of the Financial Incentives PDF section."""

from reportlab.platypus import Table

from tests.unit.pdf.helpers import make_state_manager, make_styles, paragraph_blob


def _tables(flowables):
    found, stack = [], list(flowables)
    while stack:
        item = stack.pop()
        if isinstance(item, Table):
            found.append(item)
        inner = getattr(item, "_content", None)
        if inner:
            stack.extend(inner if isinstance(inner, list) else [inner])
    return found


def _program(name, **extra):
    return {
        "name": name,
        "incentive_type": "Rebate Program",
        "applicable_sector": "Commercial, Residential",
        "details": {"Incentive Amount": "$0.95/W", "Equipment Requirements": ""},
        "website": "https://example.org/p",
        **extra,
    }


def _render(state_incentives):
    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import FinancialIncentivesProcessor
    from app.api.v1.endpoints.pdf.pdf_models import Section

    state = make_state_manager()
    proc = FinancialIncentivesProcessor(state, make_styles())
    section = Section(sectionName="financial-incentives", title="Financial Incentives",
                      financialIncentivesData=[], stateIncentivesData=state_incentives)
    flowables = proc.process_section(section)
    return flowables, state


def test_solar_project_gets_one_solar_table():
    flowables, state = _render({
        "state_name": "South Carolina",
        "technologies": ["solar"],
        "programs": {"solar": [_program("Santee Cooper Rebate"), _program("Tax Credit & Exemption")]},
    })
    blob = paragraph_blob(flowables)
    assert "State Incentives" in blob
    assert "2 state incentive programs in South Carolina apply to Solar projects." in blob
    assert "BESS" not in blob
    tables = _tables(flowables)
    assert len(tables) == 1
    cells = [[c.getPlainText() for c in row] for row in tables[0]._cellvalues]
    assert cells[0] == ["Program", "Incentive Type", "Applicable Sector", "Key Terms"]
    assert cells[2][0] == "Tax Credit & Exemption"  # escaped for ReportLab, shown as typed
    assert cells[2][3] == "Incentive Amount: $0.95/W"
    assert any("Solar incentive programs in South Carolina" in t.title for t in state.tables)


def test_hybrid_project_gets_solar_and_bess_tables():
    flowables, _ = _render({
        "state_name": "South Carolina",
        "technologies": ["solar", "bess"],
        "programs": {"solar": [_program("A")], "bess": []},
    })
    blob = paragraph_blob(flowables)
    assert "1 state incentive program in South Carolina applies to Solar projects." in blob
    assert "No state incentive programs for BESS projects were found in South Carolina." in blob
    assert len(_tables(flowables)) == 1


def test_no_subsection_for_datacenter_only_or_older_reports():
    for data in (None, {"technologies": [], "programs": {}}):
        flowables, _ = _render(data)
        assert "State Incentives" not in paragraph_blob(flowables)
        assert "CDFI Opportunity Zones" in paragraph_blob(flowables)


def test_key_terms_skip_empty_details_and_fall_back_to_website_note():
    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import _key_terms

    assert _key_terms({"Equipment Requirements": "", "Incentive Amount": "100%\nexemption"}) == (
        "<b>Incentive Amount:</b> 100%<br/>exemption"
    )
    assert _key_terms({}) == ""


def test_state_map_screenshot_becomes_a_figure():
    import base64
    from io import BytesIO
    from PIL import Image as PILImage
    from reportlab.platypus import Image

    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import FinancialIncentivesProcessor
    from app.api.v1.endpoints.pdf.pdf_models import Section

    buf = BytesIO()
    PILImage.new("RGB", (16, 9), "green").save(buf, format="PNG")
    png = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

    state = make_state_manager()
    proc = FinancialIncentivesProcessor(state, make_styles())
    section = Section(
        sectionName="financial-incentives", title="Financial Incentives", financialIncentivesData=[],
        stateIncentivesData={"state_name": "Colorado", "technologies": ["solar"], "programs": {"solar": []}},
        stateIncentivesScreenshot=png,
    )
    flowables = proc.process_section(section)
    assert "State incentive programs in Colorado" in paragraph_blob(flowables)
    assert any(f.title == "State incentive programs in Colorado" for f in state.figures)
    assert sum(isinstance(f, Image) for f in flowables) == 1  # no LIC/EC/OZ screenshots given


def test_unknown_project_state_says_so_instead_of_no_programs():
    message = "The project's state could not be determined, so its state incentive programs could not be looked up."
    flowables, _ = _render(
        {"state_code": None, "state_name": None, "technologies": ["solar"], "programs": {}, "message": message}
    )
    blob = paragraph_blob(flowables)
    assert "State Incentives" in blob and message in blob
    assert "No state incentive programs" not in blob
    assert not _tables(flowables[-3:])


def _key_terms_cell(flowables):
    table = _tables(flowables)[0]
    return str(table._cellvalues[1][3].text if hasattr(table._cellvalues[1][3], "text") else table._cellvalues[1][3])


def test_key_terms_use_parameter_set_amounts_when_details_are_empty():
    flowables, _ = _render({
        "state_name": "Colorado",
        "technologies": ["solar"],
        "programs": {"solar": [_program("Loan", details={}, parameters=[
            {"label": "Incentive", "value": "6.99% – 10.99%"}, {"label": "Incentive", "value": "Up to 15 years"}])]},
    })
    cell = _key_terms_cell(flowables)
    assert "6.99% – 10.99%" in cell and "Up to 15 years" in cell
    assert "Refer to program website" not in cell


def test_key_terms_read_parameter_sets_from_raw_data_of_older_reports():
    raw = {"parameter_sets": [{"parameters": [{"units": "$", "amount": "3000.0000", "source": "Incentive", "qualifier": "max"}]}]}
    flowables, _ = _render({
        "state_name": "Colorado",
        "technologies": ["solar"],
        "programs": {"solar": [_program("Rebate", details={}, raw_data=raw)]},
    })
    assert "Up to $3,000" in _key_terms_cell(flowables)


def test_key_terms_put_details_first_and_fill_up_to_three_with_amounts():
    flowables, _ = _render({
        "state_name": "Colorado",
        "technologies": ["solar"],
        "programs": {"solar": [_program("Rebate", details={"Incentive Amount": "$0.95/W", "Terms": "Until funds run out"},
                                        parameters=[{"label": "Incentive", "value": "$0.95/W"},
                                                    {"label": "System size", "value": "Up to 25 kW"}])]},
    })
    cell = _key_terms_cell(flowables)
    assert cell.index("Incentive Amount") < cell.index("Terms") < cell.index("Incentive:")
    assert "System size" not in cell  # only three terms


def test_key_terms_fall_back_to_the_website_when_there_is_nothing():
    flowables, _ = _render({
        "state_name": "Colorado",
        "technologies": ["solar"],
        "programs": {"solar": [_program("Rebate", details={}, parameters=[])]},
    })
    assert "Refer to program website" in _key_terms_cell(flowables)
