"""State incentives endpoints: login required, parameters validated before any query.

Anonymous / bad-token refusal for both routes is also covered by
tests/unit/api/authz/test_authz_anonymous.py through route_registry.py.
"""
import threading
from unittest.mock import MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.endpoints import state_incentives_map as endpoint
from app.core.auth import get_current_user
from app.core.database import get_db
from app.core import layer_packs as lp
from app.services.cache_service import LRUCache, CacheService
from app.services.layer_pack_service import layer_pack_service


@pytest.fixture(autouse=True)
def geojson_cache(monkeypatch):
    """A fresh in-memory cache per test: no Redis, and nothing carried over between tests."""
    cache = CacheService.__new__(CacheService)
    cache.redis_client, cache.redis_available, cache.default_ttl = None, False, 3600
    cache.fallback_cache = LRUCache()
    monkeypatch.setattr(endpoint, "cache_service", cache)
    return cache


@pytest.fixture
def app():
    app = FastAPI()
    app.include_router(endpoint.router, prefix="/api/v1/state-incentives")
    app.dependency_overrides[get_db] = lambda: MagicMock()
    return app


@pytest.fixture
def client(app):
    app.dependency_overrides[get_current_user] = lambda: MagicMock(uid="uid-a", organizationId="org-a")
    with patch.object(layer_pack_service, "denied_packs_for_layer_keys", return_value=[]):
        yield TestClient(app)


@pytest.mark.parametrize("path", ["/api/v1/state-incentives/map/geojson?technology=solar",
                                  "/api/v1/state-incentives/map/programs?state=TX&technology=solar"])
def test_refuses_an_org_without_the_market_intelligence_pack(app, path):
    app.dependency_overrides[get_current_user] = lambda: MagicMock(uid="uid-a", organizationId="org-a")
    with patch.object(layer_pack_service, "denied_packs_for_layer_keys", return_value=["market_intelligence"]) as gate,          patch.object(endpoint, "fetch_incentives_geojson") as geojson,          patch.object(endpoint, "fetch_state_programs") as programs:
        response = TestClient(app).get(path)
    assert response.status_code == 403
    detail = response.json()["detail"]
    assert detail["error"] == "layer_pack_required"
    assert detail["requiredPacks"] == ["market_intelligence"]
    assert detail["packNames"] == ["Market Intelligence"]
    assert gate.call_args.kwargs == {"organization_id": "org-a", "layer_keys": ["incentives"]}
    geojson.assert_not_called()
    programs.assert_not_called()


def test_incentives_layer_is_in_the_market_intelligence_pack():
    assert lp.pack_for_layer_key(endpoint.INCENTIVES_LAYER_KEY) == lp.MARKET_INTELLIGENCE_PACK


@pytest.mark.parametrize("path", ["/api/v1/state-incentives/map/geojson?technology=solar",
                                  "/api/v1/state-incentives/map/programs?state=TX&technology=solar"])
def test_requires_login(app, path):
    response = TestClient(app).get(path)
    assert response.status_code in (401, 403)


def test_geojson_uses_technology(client):
    with patch.object(endpoint, "fetch_incentives_geojson", return_value={"type": "FeatureCollection", "features": []}) as fetch:
        response = client.get("/api/v1/state-incentives/map/geojson", params=[("technology", "bess"), ("technology", "SOLAR")])
    assert response.status_code == 200
    assert fetch.call_args.args[1] == ["solar", "bess"]


def test_geojson_uses_project_type(client):
    with patch.object(endpoint, "fetch_incentives_geojson", return_value={}) as fetch:
        response = client.get(
            "/api/v1/state-incentives/map/geojson",
            params=[("project_type", "datacenter"), ("project_components", "bess")],
        )
    assert response.status_code == 200
    assert fetch.call_args.args[1] == ["bess"]


def test_geojson_is_cached_per_technology_set(client):
    url = "/api/v1/state-incentives/map/geojson"
    with patch.object(endpoint, "fetch_incentives_geojson",
                      side_effect=lambda _db, techs: {"features": [], "technologies": techs}) as fetch:
        first = client.get(url, params=[("technology", "solar"), ("technology", "bess")])
        again = client.get(url, params=[("technology", "bess"), ("technology", "solar")])
        assert fetch.call_count == 1
        solar = client.get(url, params={"technology": "solar"})
        assert fetch.call_count == 2
    assert first.json() == again.json() == {"features": [], "technologies": ["solar", "bess"]}
    assert solar.json()["technologies"] == ["solar"]


def test_a_failed_geojson_query_is_not_cached(client):
    url = "/api/v1/state-incentives/map/geojson?technology=solar"
    with patch.object(endpoint, "fetch_incentives_geojson", side_effect=[RuntimeError("db down"), {"features": []}]):
        with pytest.raises(RuntimeError):
            client.get(url)
        assert client.get(url).json() == {"features": []}


def test_a_cached_geojson_is_still_refused_without_the_pack(app, client):
    url = "/api/v1/state-incentives/map/geojson?technology=solar"
    with patch.object(endpoint, "fetch_incentives_geojson", return_value={"features": []}):
        assert client.get(url).status_code == 200
    with patch.object(layer_pack_service, "denied_packs_for_layer_keys", return_value=["market_intelligence"]):
        assert client.get(url).status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize("route, fetch_name, kwargs", [
    ("get_incentives_geojson", "fetch_incentives_geojson", {}),
    ("get_state_programs", "fetch_state_programs", {"state": "TX"}),
])
async def test_queries_run_off_the_event_loop(route, fetch_name, kwargs):
    ran_in = []
    with patch.object(endpoint, fetch_name, side_effect=lambda *_: ran_in.append(threading.get_ident()) or {}):
        await getattr(endpoint, route)(technology=["solar"], project_type=None, project_components=None,
                                       db=MagicMock(), current_user=MagicMock(), **kwargs)
    assert ran_in and ran_in[0] != threading.get_ident()


@pytest.mark.parametrize("query", ["technology=wind", "", "technology=solar%27--"])
def test_geojson_rejects_bad_technology(client, query):
    with patch.object(endpoint, "fetch_incentives_geojson") as fetch:
        response = client.get(f"/api/v1/state-incentives/map/geojson?{query}")
    assert response.status_code == 400
    fetch.assert_not_called()


@pytest.mark.parametrize("state", ["Texas", "T", "TX'"])
def test_programs_rejects_bad_state(client, state):
    with patch.object(endpoint, "fetch_state_programs") as fetch:
        response = client.get("/api/v1/state-incentives/map/programs", params={"state": state, "technology": "solar"})
    assert response.status_code == 400
    fetch.assert_not_called()


def test_programs_returns_programs(client):
    payload = {
        "state_code": "TX",
        "state_name": "Texas",
        "technologies": ["bess"],
        "programs": [{"name": "GVEC rebates", "technology": "BESS", "incentive_type": "Rebate Program"}],
        "message": None,
    }
    with patch.object(endpoint, "fetch_state_programs", return_value=payload) as fetch:
        response = client.get("/api/v1/state-incentives/map/programs", params={"state": "tx", "technology": "bess"})
    assert response.status_code == 200
    assert fetch.call_args.args[1:] == ("TX", ["bess"])
    assert response.json()["programs"][0]["name"] == "GVEC rebates"


# Packs only gate Basic organisations (layer_packs.py): every other plan keeps full access.
@pytest.mark.parametrize("plan, owned, expected", [
    ("pro", [], 200),
    ("premium", [], 200),
    ("enterprise", [], 200),
    ("trial", [], 200),
    ("basic", [], 403),
    ("basic", ["market_intelligence"], 200),
])
def test_only_basic_orgs_without_the_pack_are_refused(app, plan, owned, expected):
    app.dependency_overrides[get_current_user] = lambda: MagicMock(uid="uid-a", organizationId=f"org-{plan}")
    layer_pack_service._access_cache.clear()
    with patch.object(layer_pack_service, "_plan_type_for_org", return_value=plan), \
         patch.object(layer_pack_service, "_owned_packs", return_value=owned), \
         patch.object(lp, "is_enforcement_active", return_value=True), \
         patch.object(endpoint, "fetch_state_programs", return_value={
             "state_code": "CO", "state_name": "Colorado", "technologies": ["solar"], "programs": [], "message": None}), \
         patch.object(endpoint, "fetch_incentives_geojson", return_value={"type": "FeatureCollection", "features": []}):
        client = TestClient(app)
        programs = client.get("/api/v1/state-incentives/map/programs", params={"state": "CO", "technology": "solar"})
        geojson = client.get("/api/v1/state-incentives/map/geojson", params={"technology": "solar"})
    layer_pack_service._access_cache.clear()
    assert programs.status_code == expected
    assert geojson.status_code == expected
