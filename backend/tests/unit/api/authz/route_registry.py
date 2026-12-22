"""Every API route, classified by how it must be protected.

`test_registry.py` fails the build when the app has a route that is not listed
here (or this lists a route the app no longer has), so adding an endpoint forces
a decision about who may call it. When you add a route:

* PUBLIC / WEBHOOK / TOKEN_URL — reachable without a login. Keep this list short
  and justify every entry; the tests freeze it.
* ADMIN_ONLY — must depend on `check_superadmin`; a member gets 403.
* AUTH_NO_RESOURCE — needs a login, but acts only on the caller's own data
  (derived from the token, never from an id in the request) or on shared,
  non-tenant data.
* OWNER_SCOPED — takes an id (path, query or body) of something that belongs to
  a user or organization. It MUST also get a case in `test_owner_scoped.py`
  proving user B is refused user A's resource; the registry test checks that.

If in doubt between AUTH_NO_RESOURCE and OWNER_SCOPED, it's OWNER_SCOPED.
"""

PUBLIC = "public"
WEBHOOK = "webhook"
TOKEN_URL = "token_url"
ADMIN_ONLY = "admin_only"
AUTH_NO_RESOURCE = "auth_no_resource"
OWNER_SCOPED = "owner_scoped"

# Reachable without an Authorization header. Changing this set is a security
# decision; test_registry.py pins it.
UNAUTHENTICATED_KINDS = {PUBLIC, WEBHOOK, TOKEN_URL}

_V1 = "/api/v1"

ROUTES = {
    # ── public ────────────────────────────────────────────────────────────
    ("GET", "/"): (PUBLIC, "API banner"),
    ("GET", f"{_V1}/health/"): (PUBLIC, "health check"),
    ("POST", f"{_V1}/auth/register"): (PUBLIC, "sign-up; creates the caller's own account"),
    ("POST", f"{_V1}/auth/sync-email-verification"): (PUBLIC, "verifies body.idToken itself"),
    ("POST", f"{_V1}/auth/phone-send-verification"): (PUBLIC, "phone OTP send"),
    ("POST", f"{_V1}/auth/phone-verify"): (PUBLIC, "phone OTP verify"),
    ("POST", f"{_V1}/auth/google"): (PUBLIC, "verifies body.idToken itself"),
    ("POST", f"{_V1}/auth/microsoft"): (PUBLIC, "verifies body.idToken itself"),
    ("POST", f"{_V1}/auth/details"): (PUBLIC, "verifies body.idToken itself"),
    ("POST", f"{_V1}/contact/submit"): (PUBLIC, "public contact form"),
    ("GET", f"{_V1}/plans/plans"): (PUBLIC, "public pricing"),
    ("GET", f"{_V1}/plans/plans/{{plan_id}}"): (PUBLIC, "public pricing"),
    ("POST", f"{_V1}/stripe/webhook"): (WEBHOOK, "Stripe-Signature verified"),
    ("GET", f"{_V1}/reports/file/{{token}}"): (TOKEN_URL, "single-use 5-minute download token"),

    # ── authenticated, caller's own or shared data ────────────────────────
    ("GET", f"{_V1}/user/me/push-subscription"): (AUTH_NO_RESOURCE, "keyed by caller uid"),
    ("PUT", f"{_V1}/user/me/push-subscription"): (AUTH_NO_RESOURCE, "keyed by caller uid"),
    ("PATCH", f"{_V1}/user/me/push-subscription"): (AUTH_NO_RESOURCE, "keyed by caller uid"),
    ("DELETE", f"{_V1}/user/me/push-subscription"): (AUTH_NO_RESOURCE, "keyed by caller uid"),
    ("GET", f"{_V1}/geoprocessing/secure-parcel-search"): (AUTH_NO_RESOURCE, "third-party parcel data"),
    ("GET", f"{_V1}/geoprocessing/secure-parcel-details/{{robust_id}}"): (AUTH_NO_RESOURCE, "third-party parcel data"),
    ("GET", f"{_V1}/geoprocessing/parcel-exact-geometry/{{objectid}}"): (AUTH_NO_RESOURCE, "third-party parcel data"),
    ("GET", f"{_V1}/geoprocessing/secure-parcel-point"): (AUTH_NO_RESOURCE, "third-party parcel data"),
    ("GET", f"{_V1}/geoprocessing/secure-reportall-tiles/{{z}}/{{x}}/{{y}}"): (AUTH_NO_RESOURCE, "map tiles"),
    ("GET", f"{_V1}/geoprocessing/secure-zoneomics-tiles/{{z}}/{{x}}/{{y}}"): (AUTH_NO_RESOURCE, "map tiles"),
    ("GET", f"{_V1}/geoprocessing/asce-wind-regions"): (AUTH_NO_RESOURCE, "shared reference data"),
    ("GET", f"{_V1}/geoprocessing/filter-availability"): (AUTH_NO_RESOURCE, "shared reference data"),
    ("POST", f"{_V1}/geoprocessing/parcel-search/jobs"): (AUTH_NO_RESOURCE, "creates a job owned by the caller"),
    ("POST", f"{_V1}/geoprocessing/search-parcels-geojson"): (AUTH_NO_RESOURCE, "third-party parcel data"),
    ("GET", f"{_V1}/reports/jobs/mine"): (AUTH_NO_RESOURCE, "query pinned to the caller's user id"),
    ("POST", f"{_V1}/reports/generate-screenshots-pdf"): (AUTH_NO_RESOURCE, "renders the request body only"),
    ("GET", f"{_V1}/datacenters/signed-image-url"): (AUTH_NO_RESOURCE, "prefix-locked to shared images"),
    ("POST", f"{_V1}/parcels/bulk-parcel-analyze"): (AUTH_NO_RESOURCE, "no project id"),
    ("POST", f"{_V1}/zoning/analyze"): (AUTH_NO_RESOURCE, "shared zoning data"),
    ("GET", f"{_V1}/zoning/zone-screenshot"): (AUTH_NO_RESOURCE, "shared zoning data"),
    ("GET", f"{_V1}/county-sentiment/map/stats"): (AUTH_NO_RESOURCE, "shared county data"),
    ("GET", f"{_V1}/county-sentiment/map/state-rankings"): (AUTH_NO_RESOURCE, "shared county data"),
    ("GET", f"{_V1}/county-sentiment/map/search"): (AUTH_NO_RESOURCE, "shared county data"),
    ("GET", f"{_V1}/county-sentiment/map/county"): (AUTH_NO_RESOURCE, "shared county data"),
    ("GET", f"{_V1}/county-sentiment/map/geojson"): (AUTH_NO_RESOURCE, "shared county data"),
    ("GET", f"{_V1}/county-sentiment/map/identify"): (AUTH_NO_RESOURCE, "shared county data"),
    ("GET", f"{_V1}/state-incentives/map/geojson"): (AUTH_NO_RESOURCE, "shared state incentive data"),
    ("GET", f"{_V1}/state-incentives/map/programs"): (AUTH_NO_RESOURCE, "shared state incentive data"),
    ("GET", f"{_V1}/hurricane/tiles/{{z}}/{{x}}/{{y}}.pbf"): (AUTH_NO_RESOURCE, "map tiles"),
    ("GET", f"{_V1}/geoserver/verify"): (AUTH_NO_RESOURCE, "entitlement-gated proxy"),
    ("GET", f"{_V1}/geoserver/epsa/wfs"): (AUTH_NO_RESOURCE, "entitlement-gated proxy"),
    ("GET", f"{_V1}/geoserver/epsa/wms"): (AUTH_NO_RESOURCE, "entitlement-gated proxy"),
    ("GET", f"{_V1}/geoserver/epsa/ows"): (AUTH_NO_RESOURCE, "entitlement-gated proxy"),
    ("GET", f"{_V1}/entitlements/me"): (AUTH_NO_RESOURCE, "caller's own entitlements"),
    ("POST", f"{_V1}/entitlements/notices/{{notice_id}}/dismiss"): (AUTH_NO_RESOURCE, "global notice id; written under caller uid"),
    ("POST", f"{_V1}/bess/layout/point"): (AUTH_NO_RESOURCE, "pure computation"),
    ("POST", f"{_V1}/bess/equipment/datapull"): (AUTH_NO_RESOURCE, "shared equipment data"),
    ("POST", f"{_V1}/stripe/layer-pack-checkout"): (AUTH_NO_RESOURCE, "org taken from caller's user doc"),
    ("POST", f"{_V1}/stripe/activate-basic"): (AUTH_NO_RESOURCE, "org taken from caller's user doc"),
    ("GET", f"{_V1}/stripe/my-wallet"): (AUTH_NO_RESOURCE, "org taken from caller's user doc"),
    ("GET", f"{_V1}/stripe/my-transactions"): (AUTH_NO_RESOURCE, "org taken from caller's user doc"),
    ("GET", f"{_V1}/stripe/my-transactions-paginated"): (AUTH_NO_RESOURCE, "org taken from caller's user doc"),
    ("GET", f"{_V1}/stripe/check-report-access"): (AUTH_NO_RESOURCE, "org taken from caller's user doc"),
    ("GET", f"{_V1}/layer-packs/me"): (AUTH_NO_RESOURCE, "caller's own packs"),
    ("GET", f"{_V1}/user-guide/epsa-guide"): (AUTH_NO_RESOURCE, "shared guide"),
    ("GET", f"{_V1}/report-builder/brands"): (AUTH_NO_RESOURCE, "CIR catalogue"),
    ("GET", f"{_V1}/report-builder/boundaries"): (AUTH_NO_RESOURCE, "shared boundary geometry, CIR only"),
    ("GET", f"{_V1}/report-builder/topo-maps"): (AUTH_NO_RESOURCE, "shared topo maps, CIR only"),
    ("POST", f"{_V1}/report-builder/adjoining-parcels"): (AUTH_NO_RESOURCE, "parcel geometry from the request, CIR only"),
    ("POST", f"{_V1}/report-builder/appendix/preview"): (AUTH_NO_RESOURCE, "renders the request body only"),
    ("POST", f"{_V1}/report-builder/appendix/pdf"): (AUTH_NO_RESOURCE, "renders the request body only"),
    ("GET", f"{_V1}/report-builder/report-types"): (AUTH_NO_RESOURCE, "CIR catalogue"),
    ("GET", f"{_V1}/report-builder/reports"): (AUTH_NO_RESOURCE, "caller's own organization"),
    ("GET", f"{_V1}/report-builder/templates"): (AUTH_NO_RESOURCE, "builtins plus the caller's organization"),

    # ── acts on a caller-supplied id of a user's / org's resource ─────────
    ("POST", f"{_V1}/geoprocessing/constraint-map/stream"): (OWNER_SCOPED, "body project_id (optional)"),
    ("POST", f"{_V1}/geoprocessing/pv-system-design"): (OWNER_SCOPED, "body project_id"),
    ("POST", f"{_V1}/geoprocessing/constraint-map/{{project_id}}/export-kml"): (OWNER_SCOPED, "path project_id"),
    ("GET", f"{_V1}/geoprocessing/parcel-search/jobs/{{job_id}}/status"): (OWNER_SCOPED, "per-user parcel search job"),
    ("GET", f"{_V1}/geoprocessing/parcel-search/jobs/{{job_id}}/stream"): (OWNER_SCOPED, "per-user parcel search job"),
    ("DELETE", f"{_V1}/geoprocessing/parcel-search/jobs/{{job_id}}"): (OWNER_SCOPED, "per-user parcel search job"),
    ("POST", f"{_V1}/reports/jobs"): (OWNER_SCOPED, "body project_id"),
    ("GET", f"{_V1}/reports/jobs"): (OWNER_SCOPED, "query project_id"),
    ("POST", f"{_V1}/reports/jobs/{{job_id}}/cancel"): (OWNER_SCOPED, "report job"),
    ("POST", f"{_V1}/reports/jobs/{{job_id}}/retry"): (OWNER_SCOPED, "report job"),
    ("GET", f"{_V1}/reports/jobs/{{job_id}}/status"): (OWNER_SCOPED, "report job"),
    ("GET", f"{_V1}/reports/jobs/{{job_id}}/status/stream"): (OWNER_SCOPED, "report job (SSE)"),
    ("GET", f"{_V1}/reports/jobs/{{job_id}}/download"): (OWNER_SCOPED, "report job"),
    ("GET", f"{_V1}/reports/jobs/{{job_id}}/manifest"): (OWNER_SCOPED, "report job"),
    ("GET", f"{_V1}/reports/jobs/{{job_id}}/sections/{{section_id}}"): (OWNER_SCOPED, "report job"),
    ("GET", f"{_V1}/reports/jobs/{{job_id}}/report"): (OWNER_SCOPED, "report job"),
    ("POST", f"{_V1}/reports/export"): (OWNER_SCOPED, "body job_id"),
    ("GET", f"{_V1}/reports/export/{{export_job_id}}/status/stream"): (OWNER_SCOPED, "export job (SSE)"),
    ("POST", f"{_V1}/reports/generate-report"): (OWNER_SCOPED, "body projectNo"),
    ("GET", f"{_V1}/reports/download-report/{{filename}}"): (OWNER_SCOPED, "legacy report file"),
    ("POST", f"{_V1}/full-report-data/stream"): (OWNER_SCOPED, "body project_id"),
    ("DELETE", f"{_V1}/full-report-data/cache/{{project_id}}"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/parcels/parcel-analysis"): (OWNER_SCOPED, "body request.project_id"),
    ("POST", f"{_V1}/county-sentiment"): (OWNER_SCOPED, "body project_id"),
    ("GET", f"{_V1}/projects/{{project_id}}/shared-users"): (OWNER_SCOPED, "project sharing"),
    ("POST", f"{_V1}/projects/{{project_id}}/share"): (OWNER_SCOPED, "project sharing"),
    ("DELETE", f"{_V1}/projects/{{project_id}}/shared-users/{{user_id}}"): (OWNER_SCOPED, "project sharing"),
    ("GET", f"{_V1}/admin/users"): (OWNER_SCOPED, "org admins see their own org; not superadmin-only"),
    ("GET", f"{_V1}/admin/users/{{user_id}}"): (OWNER_SCOPED, "org admins see their own org; not superadmin-only"),
    ("POST", f"{_V1}/bess/layout/manual"): (OWNER_SCOPED, "body project_id (optional)"),
    ("POST", f"{_V1}/bess/layout"): (OWNER_SCOPED, "body project_id (optional)"),
    ("GET", f"{_V1}/bess/layout/{{project_id}}"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/bess/layout/save"): (OWNER_SCOPED, "body project_id"),
    ("POST", f"{_V1}/stripe/premium-checkout"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/pro-checkout"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/subscription/change-plan"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/report-payment"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/report-payment-embedded"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/topup-payment"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/topup-payment-embedded"): (OWNER_SCOPED, "body organizationId"),
    ("POST", f"{_V1}/stripe/cancel-session/{{session_id}}"): (OWNER_SCOPED, "checkout session of an org"),
    ("GET", f"{_V1}/stripe/verify-session/{{session_id}}"): (OWNER_SCOPED, "checkout session of an org"),
    ("POST", f"{_V1}/stripe/invoice/{{invoice_id}}/sync-status"): (OWNER_SCOPED, "invoice of an org"),
    ("POST", f"{_V1}/report-builder/templates"): (OWNER_SCOPED, "optional body from_project_id"),
    ("GET", f"{_V1}/report-builder/templates/{{template_id}}"): (OWNER_SCOPED, "org template or builtin"),
    ("PUT", f"{_V1}/report-builder/templates/{{template_id}}"): (OWNER_SCOPED, "org template"),
    ("DELETE", f"{_V1}/report-builder/templates/{{template_id}}"): (OWNER_SCOPED, "org template"),
    ("POST", f"{_V1}/report-builder/templates/{{template_id}}/files"): (OWNER_SCOPED, "org template file"),
    ("GET", f"{_V1}/report-builder/templates/{{template_id}}/files/{{file_id}}"): (OWNER_SCOPED, "org template file"),
    ("GET", f"{_V1}/report-builder/projects/{{project_id}}/report"): (OWNER_SCOPED, "path project_id"),
    ("GET", f"{_V1}/report-builder/projects/{{project_id}}/reports/{{report_type}}"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/report-builder/projects/{{project_id}}/report"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/report-builder/projects/{{project_id}}/reports/{{report_type}}"): (OWNER_SCOPED, "path project_id"),
    ("PUT", f"{_V1}/report-builder/projects/{{project_id}}/report"): (OWNER_SCOPED, "path project_id"),
    ("PUT", f"{_V1}/report-builder/projects/{{project_id}}/reports/{{report_type}}"): (OWNER_SCOPED, "path project_id"),
    ("PATCH", f"{_V1}/report-builder/projects/{{project_id}}/report"): (OWNER_SCOPED, "path project_id"),
    ("PATCH", f"{_V1}/report-builder/projects/{{project_id}}/reports/{{report_type}}"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/report-builder/projects/{{project_id}}/files"): (OWNER_SCOPED, "path project_id"),
    ("GET", f"{_V1}/report-builder/projects/{{project_id}}/files/{{file_id}}"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/report-builder/projects/{{project_id}}/report/render"): (OWNER_SCOPED, "path project_id"),
    ("POST", f"{_V1}/report-builder/projects/{{project_id}}/reports/{{report_type}}/render"): (OWNER_SCOPED, "path project_id"),

    # ── superadmin only ───────────────────────────────────────────────────
    ("POST", f"{_V1}/user/send-approval-email"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/full-report-data/cache/status"): (ADMIN_ONLY, "Redis server stats"),
    ("POST", f"{_V1}/organizations/{{organization_id}}/admins/{{user_id}}"): (ADMIN_ONLY, ""),
    ("DELETE", f"{_V1}/organizations/{{organization_id}}/admins/{{user_id}}"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/admin/broadcast"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/admin/reportall-usage/summary"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/admin/reportall-usage/organizations"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/admin/reportall-usage/organization/{{organization_id}}"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/admin/reportall-usage/timeline"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/admin/reportall-usage/all-organizations"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/analytics/metrics"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/analytics/download-report"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/stripe/subscriptions"): (ADMIN_ONLY, ""),
    ("PUT", f"{_V1}/stripe/subscriptions/{{subscription_id}}/cancel"): (ADMIN_ONLY, ""),
    ("DELETE", f"{_V1}/stripe/subscriptions/{{subscription_id}}"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/subscriptions/{{subscription_id}}/sync"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/enterprise/create-invoice"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/stripe/invoices/{{invoice_id}}/hosted-url"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/stripe/wallets"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/stripe/wallets/{{org_id}}"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/wallets/{{org_id}}/add-credits"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/trial/create"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/custom-plan/create"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/invoice/{{invoice_id}}/mark-paid"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/stripe/transactions"): (ADMIN_ONLY, ""),
    ("GET", f"{_V1}/stripe/analytics"): (ADMIN_ONLY, ""),
    ("POST", f"{_V1}/stripe/cleanup-pending-transactions"): (ADMIN_ONLY, ""),
}

# The plan-notice router is mounted twice; register both mounts.
for _mount in ("plan-notices", "in-app-notices"):
    _base = f"{_V1}/admin/{_mount}"
    for _method, _suffix in [
        ("GET", "/"), ("GET", ""), ("POST", "/"), ("POST", ""),
        ("GET", "/omissions-template"),
        ("GET", "/{notice_id}"), ("PATCH", "/{notice_id}"), ("DELETE", "/{notice_id}"),
        ("GET", "/{notice_id}/omissions"), ("POST", "/{notice_id}/omissions"),
        ("POST", "/{notice_id}/omissions/bulk"), ("POST", "/{notice_id}/omissions/import"),
        ("DELETE", "/{notice_id}/omissions/{omission_id}"),
        ("GET", "/{notice_id}/email-recipients"),
    ]:
        ROUTES[(_method, _base + _suffix)] = (ADMIN_ONLY, f"{_mount} admin")


def routes_of_kind(kind):
    return sorted(key for key, (k, _) in ROUTES.items() if k == kind)
