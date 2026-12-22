from app.services.cdl_analysis import classes_from_acres, classes_from_code_acres, classes_from_counts, histogram_pairs


def test_histogram_index_is_the_cdl_code():
    pairs = histogram_pairs({"min": -0.5, "max": 3.5, "counts": [0, 4, 0, 2]})
    assert pairs[:4] == [(0, 0), (1, 4), (2, 0), (3, 2)]


def test_shared_codes_roll_up_to_one_crop():
    rows, total = classes_from_counts([(1, 10), (225, 5), (37, 4), (0, 9)], pixel_acres=1)
    by_name = {row["class_name"]: row for row in rows}
    assert by_name["Corn"]["acres"] == 15
    assert by_name["Corn"]["color"] == "#FFD300"
    assert by_name["Other Hay/Non Alfalfa"]["acres"] == 4
    assert total == 19
    assert rows[0]["class_name"] == "Corn"


def test_postgis_codes_roll_up_to_one_crop():
    square = {
        "type": "Polygon",
        "coordinates": [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]],
    }
    rows, total, features = classes_from_code_acres([
        (1, 10, square),
        (225, 5, square),
        (37, 4, square),
        (0, 9, square),
    ])
    by_name = {row["class_name"]: row for row in rows}
    assert by_name["Corn"]["acres"] == 15
    assert by_name["Corn"]["color"] == "#FFD300"
    assert by_name["Other Hay/Non Alfalfa"]["acres"] == 4
    assert total == 19
    assert rows[0]["class_name"] == "Corn"
    assert {feature["properties"]["class_name"] for feature in features} == {"Corn", "Other Hay/Non Alfalfa"}


def test_class_acres_roll_up_without_geometries():
    rows, total = classes_from_acres([(1, 10.4), (225, 4.6), (37, 4.0), (0, 9.0)])
    by_name = {row["class_name"]: row for row in rows}
    assert by_name["Corn"]["acres"] == 15.0
    assert by_name["Other Hay/Non Alfalfa"]["acres"] == 4.0
    assert total == 19.0
    assert rows[0]["class_name"] == "Corn"
