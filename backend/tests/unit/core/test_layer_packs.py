"""Catalog invariants for the Basic-user layer packs.

The numbers below come from the A3 Plan Matrix of
261006-LAYER PRICING.EPSA.INT.V5_GJ.xlsx. Two Explorer rows carry no state key
("Google Street View", "Archaeological Places (State)"), so Explorer contributes
18 gateable keys against its 20 catalog layers.
"""
from datetime import datetime, timezone, timedelta

import pytest

from app.core import layer_packs as lp


class TestPackComposition:
    def test_layer_counts_match_the_plan_matrix(self):
        assert len(lp.PACK_LAYER_KEYS[lp.FREE_PACK]) == 3
        assert len(lp.PACK_LAYER_KEYS[lp.EXPLORER_PACK]) == 20
        assert len(lp.PACK_LAYER_KEYS[lp.INFRASTRUCTURE_PACK]) == 29
        assert len(lp.PACK_LAYER_KEYS[lp.MARKET_INTELLIGENCE_PACK]) == 17

    def test_every_gateable_layer_belongs_to_exactly_one_pack(self):
        keys = [key for keys in lp.PACK_LAYER_KEYS.values() for key in keys]
        assert len(keys) == 69
        assert len(set(keys)) == 69

    def test_free_layers_resolve_to_the_free_pack(self):
        for key in ("states", "counties", "parcels"):
            assert lp.pack_for_layer_key(key) == lp.FREE_PACK

    def test_unknown_layer_key_has_no_pack(self):
        assert lp.pack_for_layer_key("sentimentAnalysis") is None
        assert lp.pack_for_layer_key("") is None
        assert lp.pack_for_layer_key(None) is None


class TestGeoserverMapping:
    def test_workspace_prefix_is_optional(self):
        assert lp.pack_for_geoserver_layer("epsa:wetland") == lp.EXPLORER_PACK
        assert lp.pack_for_geoserver_layer("wetland") == lp.EXPLORER_PACK

    def test_power_plant_fuel_layers_share_one_paid_type_name(self):
        assert lp.pack_for_geoserver_layer("epsa:us_powerplant") == lp.INFRASTRUCTURE_PACK

    def test_reap_screening_is_gated_with_the_other_incentive_layers(self):
        assert lp.pack_for_layer_key("reapRuralAreaScreening") == lp.MARKET_INTELLIGENCE_PACK
        assert lp.pack_for_geoserver_layer("epsa:usda_reap_ineligible") == lp.MARKET_INTELLIGENCE_PACK

    def test_free_and_unmapped_layers_are_not_gated(self):
        # Free boundary layers, and the sentiment map's own layer, stay open.
        for name in ("epsa:state_boundary", "epsa:county_boundary", "epsa:sentiment_analysis"):
            assert lp.pack_for_geoserver_layer(name) is None

    def test_every_geoserver_layer_maps_to_a_paid_pack(self):
        assert set(lp.GEOSERVER_LAYER_PACK.values()) == set(lp.PAID_PACKS)


class TestPricing:
    @pytest.mark.parametrize(
        "pack,option,cents",
        [
            (lp.EXPLORER_PACK, lp.MONTHLY_COMMITMENT, 900),
            (lp.EXPLORER_PACK, lp.ANNUAL_UPFRONT, 10800),
            (lp.EXPLORER_PACK, lp.MONTHLY_FLEXIBLE, 1200),
            (lp.INFRASTRUCTURE_PACK, lp.MONTHLY_COMMITMENT, 9900),
            (lp.INFRASTRUCTURE_PACK, lp.ANNUAL_UPFRONT, 118800),
            (lp.INFRASTRUCTURE_PACK, lp.MONTHLY_FLEXIBLE, 11900),
            (lp.MARKET_INTELLIGENCE_PACK, lp.MONTHLY_COMMITMENT, 11900),
            (lp.MARKET_INTELLIGENCE_PACK, lp.ANNUAL_UPFRONT, 142800),
            (lp.MARKET_INTELLIGENCE_PACK, lp.MONTHLY_FLEXIBLE, 14900),
        ],
    )
    def test_prices_match_the_plan_matrix(self, pack, option, cents):
        assert lp.pack_price_cents(pack, option) == cents

    def test_every_paid_pack_prices_every_billing_option(self):
        for pack in lp.PAID_PACKS:
            for option in lp.BILLING_OPTIONS:
                assert lp.pack_price_cents(pack, option) is not None

    def test_free_pack_has_no_price(self):
        assert lp.pack_price_cents(lp.FREE_PACK, lp.ANNUAL_UPFRONT) is None


class TestEnforcementWindow:
    def test_gating_applies_to_basic_only(self):
        assert lp.is_gated_plan("basic") is True
        assert lp.is_gated_plan(None) is True  # no subscription reads as Basic
        for plan in ("pro", "premium", "enterprise", "trial"):
            assert lp.is_gated_plan(plan) is False

    def test_enforcement_starts_on_the_announced_date(self):
        # Relative to the catalog, so moving the go-live date does not break this.
        assert lp.is_enforcement_active(lp.ENFORCEMENT_START - timedelta(minutes=1)) is False
        assert lp.is_enforcement_active(lp.ENFORCEMENT_START) is True

    def test_naive_datetimes_are_read_as_utc(self):
        a_day_later = lp.ENFORCEMENT_START + timedelta(days=1)
        assert lp.is_enforcement_active(a_day_later.replace(tzinfo=None)) is True


class TestLayerNameParsing:
    def test_wms_layers_and_bbox(self):
        uri = "/geoserver/epsa/wms?SERVICE=WMS&LAYERS=epsa:wetland&STYLES=&BBOX=1,2,3,4"
        assert lp.layer_names_from_uri(uri) == ["epsa:wetland"]

    def test_comma_separated_layers(self):
        uri = "/geoserver/epsa/wms?LAYERS=epsa:csa_bess,epsa:csa_dc"
        assert lp.layer_names_from_uri(uri) == ["epsa:csa_bess", "epsa:csa_dc"]

    def test_wfs_type_name_is_url_decoded(self):
        uri = "/geoserver/epsa/wfs?service=WFS&typeName=epsa%3Aus_powerplant"
        assert lp.layer_names_from_uri(uri) == ["epsa:us_powerplant"]

    def test_wfs_2_type_names_plural(self):
        assert lp.layer_names_from_uri("/x?typeNames=epsa:nced") == ["epsa:nced"]

    def test_get_legend_graphic_singular_layer(self):
        assert lp.layer_names_from_uri("/x?REQUEST=GetLegendGraphic&LAYER=epsa:nced") == [
            "epsa:nced"
        ]

    def test_duplicate_names_across_params_collapse(self):
        uri = "/x?QUERY_LAYERS=epsa:nced&LAYERS=epsa:nced"
        assert lp.layer_names_from_uri(uri) == ["epsa:nced"]

    def test_requests_that_name_no_layer(self):
        assert lp.layer_names_from_uri("/geoserver/epsa/wms?REQUEST=GetCapabilities") == []
        assert lp.layer_names_from_uri("/geoserver/epsa/wms") == []
        assert lp.layer_names_from_uri("") == []
        assert lp.layer_names_from_uri(None) == []

    def test_params_mapping_form(self):
        assert lp.layer_names_from_params({"typeName": "epsa:brownfields"}) == [
            "epsa:brownfields"
        ]
        assert lp.layer_names_from_params({"SERVICE": "WMS", "BBOX": "1,2,3,4"}) == []

    def test_wfs_feature_ids_name_their_type(self):
        uri = "/geoserver/epsa/wfs?service=WFS&request=GetFeature&featureId=wetland.1,us_powerplant.7"
        assert lp.layer_names_from_uri(uri) == ["wetland", "us_powerplant"]
        assert lp.layer_names_from_params({"RESOURCEID": "nced.12"}) == ["nced"]
        assert lp.pack_for_geoserver_layer(lp.layer_names_from_params({"featureid": "wetland.1"})[0]) == "explorer"


class TestRefusedParams:
    def test_sld_and_stored_queries_are_refused(self):
        assert lp.refused_params_from_uri("/x?LAYERS=epsa:states&SLD_BODY=<x/>") == ["sld_body"]
        assert lp.refused_params_from_uri("/x?sld=http%3A%2F%2Fevil%2Fa.sld") == ["sld"]
        assert lp.refused_params_from_params(
            {"STOREDQUERY_ID": "urn:ogc:def:query:OGC-WFS::GetFeatureById", "ID": "wetland.1"}
        ) == ["storedquery_id"]

    def test_filter_or_bare_feature_id_without_a_type_is_refused(self):
        assert lp.refused_params_from_uri("/x?request=GetFeature&FILTER=<Filter/>") == ["filter"]
        assert lp.refused_params_from_params({"featureId": "42"}) == ["featureid"]

    def test_ordinary_frontend_requests_pass(self):
        getmap = ("/geoserver/epsa/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=epsa:wetland"
                  "&STYLES=&FORMAT=image/png&TRANSPARENT=true&BBOX=1,2,3,4&CQL_FILTER=a%3D1")
        info = "/geoserver/epsa/wms?REQUEST=GetFeatureInfo&LAYERS=epsa:nced&QUERY_LAYERS=epsa:nced&I=1&J=2"
        wfs = "/geoserver/epsa/wfs?service=WFS&request=GetFeature&typeName=epsa:nced&FILTER=<Filter/>"
        for uri in (getmap, info, wfs, "/geoserver/epsa/wms?REQUEST=GetCapabilities", None):
            assert lp.refused_params_from_uri(uri) == []
        assert lp.refused_params_from_params({"featureId": "wetland.1"}) == []
