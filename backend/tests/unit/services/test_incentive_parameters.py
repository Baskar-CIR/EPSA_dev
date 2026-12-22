"""Python port of frontend incentiveParameters.ts: the same cases as src/test/incentiveParameters.test.ts."""

import pytest

from app.services.incentive_parameters import format_amount, format_parameters, format_with_units, parameter_rows


def _param(amount, units, qualifier="", source="Incentive"):
    return {"amount": amount, "units": units, "qualifier": qualifier, "source": source}


@pytest.mark.parametrize("amount, expected", [("3000.0000", "3,000"), ("0.2635", "0.2635"), ("6.9900", "6.99"),
                                              ("varies", "varies"), ("1234567.5", "1,234,567.5")])
def test_format_amount(amount, expected):
    assert format_amount(amount) == expected


@pytest.mark.parametrize(
    "amount, units, expected",
    [
        ("3000.0000", "$", "$3,000"),
        ("0.3000", "$/kWh", "$0.3/kWh"),
        ("0.0500", "$/kWh (20 years)", "$0.05/kWh (20 years)"),
        ("50.0000", "%", "50%"),
        ("50.0000", "% of cost", "50% of cost"),
        ("25.0000", "kW-DC", "25 kW-DC"),
        ("15.0000", "Years", "15 years"),
        ("1.0000", "Years", "1 year"),
        ("12.0000", "", "12"),
    ],
)
def test_format_with_units(amount, units, expected):
    assert format_with_units(amount, units) == expected


def test_max_and_min_are_worded_and_system_is_system_size():
    rows = format_parameters([_param("5000.0000", "$", "max"), _param("25.0000", "kW", "max", "System"),
                              _param("10.0000", "kW", "min", "System")])
    assert rows == [{"label": "Incentive", "value": "Up to $5,000"},
                    {"label": "System size", "value": "10 kW – 25 kW"}]


def test_a_lone_min_and_max_become_a_range():
    rows = format_parameters([_param("6.9900", "%", "min"), _param("10.9900", "%", "max"), _param("15.0000", "Years", "max")])
    assert rows == [{"label": "Incentive", "value": "6.99% – 10.99%"},
                    {"label": "Incentive", "value": "Up to 15 years"}]


def test_a_group_that_is_not_one_min_max_pair_keeps_its_rows():
    assert len(format_parameters([_param("1.0000", "$/W"), _param("2.0000", "$/W", "max"), _param("0.5000", "$/W", "min")])) == 3


def test_parameter_rows_flatten_sets_without_repeats():
    sets = [
        {"sectors": [{"name": "Residential"}], "parameters": [
            {"id": 1, "units": "$", "amount": "3000.0000", "source": "Incentive", "qualifier": ""}]},
        {"sectors": [{"name": "Commercial"}], "parameters": [
            {"id": 2, "units": "$", "amount": "3000.0000", "source": "Incentive", "qualifier": ""},
            {"id": 3, "units": "kW", "amount": "25", "source": "System", "qualifier": "max"},
            {"id": 4, "units": "kW", "amount": "", "source": "System", "qualifier": "min"}]},
    ]
    assert parameter_rows(sets) == [{"label": "Incentive", "value": "$3,000"},
                                    {"label": "System size", "value": "Up to 25 kW"}]


@pytest.mark.parametrize("value", [None, [], {}, "x", [None, 1, {"parameters": "bad"}, {"parameters": [None]}]])
def test_parameter_rows_tolerate_malformed_data(value):
    assert parameter_rows(value) == []
