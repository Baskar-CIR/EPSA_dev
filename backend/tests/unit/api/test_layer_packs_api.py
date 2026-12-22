"""Unit tests for the layer pack catalog endpoint."""

from unittest.mock import patch

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.v1.endpoints.layer_packs import router as layer_packs_router
from app.core import layer_packs as lp
from tests.conftest import _apply_auth_and_db_overrides

GET_ACCESS = "app.api.v1.endpoints.layer_packs.layer_pack_service.get_access"


@pytest.fixture
def packs_app(mock_current_user, db_session):
    app = FastAPI(title="Layer Packs Test")
    app.include_router(layer_packs_router, prefix="/api/v1/layer-packs")
    _apply_auth_and_db_overrides(app, mock_current_user, db_session)
    yield app
    app.dependency_overrides.clear()


@pytest.fixture
async def packs_client(packs_app):
    transport = ASGITransport(app=packs_app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


@pytest.fixture
def packs_client_no_auth(db_session):
    from app.core.database import get_db

    app = FastAPI(title="Layer Packs Unauth Test")
    app.include_router(layer_packs_router, prefix="/api/v1/layer-packs")

    def _override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = _override_get_db
    return app


def _access(**overrides):
    return {
        "organizationId": "test-org-id",
        "planType": "basic",
        "isGated": True,
        "ownedPacks": [],
        "enforcementActive": True,
        **overrides,
    }


@pytest.mark.asyncio
async def test_requires_authentication(packs_client_no_auth):
    transport = ASGITransport(app=packs_client_no_auth)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.get("/api/v1/layer-packs/me")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_returns_the_three_paid_packs_with_plan_matrix_prices(packs_client):
    with patch(GET_ACCESS, return_value=_access()):
        response = await packs_client.get("/api/v1/layer-packs/me")

    assert response.status_code == 200
    body = response.json()

    assert body["planType"] == "basic"
    assert body["isGated"] is True
    assert body["enforcementStart"] == lp.ENFORCEMENT_START.isoformat()
    assert body["freeLayerKeys"] == ["states", "counties", "parcels"]

    packs = {pack["packId"]: pack for pack in body["packs"]}
    assert set(packs) == {"explorer", "infrastructure", "market_intelligence"}
    assert packs["explorer"]["layerCount"] == 22
    assert packs["infrastructure"]["layerCount"] == 30
    assert packs["market_intelligence"]["layerCount"] == 16

    prices = {p["billingOption"]: p for p in packs["explorer"]["prices"]}
    assert prices["monthly_commitment"]["amountCents"] == 900
    assert prices["monthly_commitment"]["commitmentMonths"] == 12
    assert prices["annual_upfront"]["amountCents"] == 10800
    assert prices["annual_upfront"]["interval"] == "year"
    assert prices["monthly_flexible"]["amountCents"] == 1200
    # Only the commitment option carries a minimum term.
    assert "commitmentMonths" not in prices["monthly_flexible"]


@pytest.mark.asyncio
async def test_marks_owned_packs(packs_client):
    with patch(GET_ACCESS, return_value=_access(ownedPacks=["explorer"])):
        response = await packs_client.get("/api/v1/layer-packs/me")

    packs = {pack["packId"]: pack for pack in response.json()["packs"]}
    assert packs["explorer"]["owned"] is True
    assert packs["infrastructure"]["owned"] is False


@pytest.mark.asyncio
async def test_paid_plan_is_reported_as_ungated(packs_client):
    with patch(GET_ACCESS, return_value=_access(planType="premium", isGated=False)):
        response = await packs_client.get("/api/v1/layer-packs/me")

    body = response.json()
    assert body["isGated"] is False
    assert body["planType"] == "premium"
    # The catalog is still returned so the page can explain the plan covers it all.
    assert len(body["packs"]) == 3


@pytest.mark.asyncio
async def test_layer_keys_match_the_catalog(packs_client):
    with patch(GET_ACCESS, return_value=_access()):
        response = await packs_client.get("/api/v1/layer-packs/me")

    for pack in response.json()["packs"]:
        assert pack["layerKeys"] == list(lp.PACK_LAYER_KEYS[pack["packId"]])
