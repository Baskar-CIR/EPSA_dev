from fastapi import APIRouter
from app.api.v1.endpoints import auth, geoprocessing, reports, hurricane_proxy, full_report_data, parcel_analysis, zoning, county_sentiment, county_sentiment_map, contact, user, push_subscription
from app.api.v1.endpoints import admin_notifications
from app.api.v1.endpoints import admin_plan_notices
from app.api.v1.endpoints import admin_usage
from app.api.v1.endpoints import entitlements
from app.api.v1.endpoints import bess_layout
from app.api.v1.endpoints import bess_equipment_datapull
from app.api.v1.endpoints import analytics
from app.api.v1.endpoints import stripe
from app.api.v1.endpoints import plans
from app.api.v1.endpoints import layer_packs
from app.api.v1.endpoints import organizations
from app.api.v1.endpoints import user_guide
from app.api.v1.endpoints import health
from app.api.v1.endpoints import geoserver_proxy
from app.api.v1.endpoints import datacenters
from app.api.v1.endpoints import report_builder
from app.api.v1.endpoints import project_sharing
from app.api.v1.endpoints import admin_users
from app.api.v1.endpoints import state_incentives_map

api_router = APIRouter()
api_router.include_router(health.router, prefix="/health", tags=["health"])
api_router.include_router(auth.router, prefix="/auth", tags=["authentication"])
api_router.include_router(user.router, prefix="/user", tags=["user"])
api_router.include_router(push_subscription.router, prefix="/user", tags=["user"])
api_router.include_router(geoprocessing.router, prefix="/geoprocessing", tags=["geoprocessing"])
api_router.include_router(reports.router, prefix="/reports", tags=["reports"])
api_router.include_router(datacenters.router, prefix="/datacenters", tags=["datacenters"])
# Report Builder (Cleantech Industry Resources users only)
api_router.include_router(report_builder.router, prefix="/report-builder", tags=["report-builder"])
api_router.include_router(full_report_data.router, prefix="/full-report-data", tags=["full-report-data"])
api_router.include_router(parcel_analysis.router, prefix="/parcels", tags=["parcel-analysis"])
api_router.include_router(zoning.router, prefix="/zoning", tags=["zoning"])
api_router.include_router(county_sentiment.router, prefix="/county-sentiment", tags=["county-sentiment"])
api_router.include_router(county_sentiment_map.router, prefix="/county-sentiment", tags=["county-sentiment"])
api_router.include_router(state_incentives_map.router, prefix="/state-incentives", tags=["state-incentives"])

# Organizations management
api_router.include_router(organizations.router, prefix="/organizations", tags=["organizations"])
# Project sharing (moves users-collection lookups off the client)
api_router.include_router(project_sharing.router, prefix="/projects", tags=["projects"])
# Role-scoped user directory (replaces client-side reads of other users)
api_router.include_router(admin_users.router, prefix="/admin/users", tags=["admin-users"])
# api_router.include_router(subscriptions.router, prefix="/subscriptions", tags=["subscriptions"])

api_router.include_router(hurricane_proxy.router, prefix="/hurricane", tags=["hurricane-proxy"])
api_router.include_router(geoserver_proxy.router, prefix="/geoserver", tags=["geoserver"])

# Contact Form
api_router.include_router(contact.router, prefix="/contact", tags=["contact"]) 

# Admin notifications
api_router.include_router(admin_notifications.router, prefix="/admin", tags=["admin"])
api_router.include_router(
    admin_plan_notices.router, prefix="/admin/plan-notices", tags=["admin-plan-notices"]
)
api_router.include_router(
    admin_plan_notices.router, prefix="/admin/in-app-notices", tags=["admin-in-app-notices"]
)
api_router.include_router(entitlements.router, prefix="/entitlements", tags=["entitlements"])

# Admin API usage tracking
api_router.include_router(admin_usage.router, prefix="/admin", tags=["admin-usage"])

# Analytics
api_router.include_router(analytics.router, prefix="/analytics", tags=["analytics"])

api_router.include_router(bess_layout.router, prefix="/bess", tags=["bess"]) 
api_router.include_router(bess_equipment_datapull.router, prefix="/bess", tags=["bess"])

# Stripe payments & billing
api_router.include_router(stripe.router, prefix="/stripe", tags=["stripe"])

# Plan configurations
api_router.include_router(plans.router, prefix="/plans", tags=["plans"])

# Basic-plan layer packs
api_router.include_router(layer_packs.router, prefix="/layer-packs", tags=["layer-packs"])

# User Guide
api_router.include_router(user_guide.router, prefix="/user-guide", tags=["user-guide"])
