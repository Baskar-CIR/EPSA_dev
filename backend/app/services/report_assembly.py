"""Everything an export needs, prepared once at report generation.

The export worker is an assembler: it reads the stored report (manifest, section chunks,
screenshots, the Claude text and these assets) and lays out the PDF/DOCX. It calls no outside
service. At generation this module:

- downloads the third-party images the PDF shows (ISO process diagrams, species photos, map
  images given as URLs) and stores them with the report, so an export does not depend on those
  sites being up or unchanged;
- records the project's name and location, so the export does not read Firestore.

At export, ``use_assets`` loads the stored images and ``image_bytes`` serves them to the PDF
processors; an image missing from the store (reports generated before this existed) is still
fetched from its URL.
"""

from __future__ import annotations

import asyncio
import contextvars
import hashlib
import logging
from typing import Any, Dict, Iterable, Optional

import requests

logger = logging.getLogger(__name__)

IMAGE_URL_KEYS = ("image_url", "map_image_firebase_url")
MAX_ASSETS = 60
MAX_ASSET_BYTES = 8 * 1024 * 1024
FETCH_TIMEOUT_S = 15
_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

_assets: contextvars.ContextVar[Dict[str, bytes]] = contextvars.ContextVar("report_assets", default={})


def image_urls(sections: Dict[str, Any]) -> list:
    """External image URLs anywhere in the section data, in first-seen order."""
    seen: dict = {}

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for key, item in value.items():
                if key in IMAGE_URL_KEYS and isinstance(item, str) and item.startswith(("http://", "https://")):
                    seen.setdefault(item, None)
                else:
                    walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(sections)
    return list(seen)[:MAX_ASSETS]


def fetch_image(url: str, timeout: float = FETCH_TIMEOUT_S) -> Optional[tuple]:
    """(bytes, content_type) of an image URL, or None when it is not a reachable image."""
    try:
        resp = requests.get(url, timeout=timeout, headers=_HEADERS, allow_redirects=True)
        resp.raise_for_status()
    except Exception as exc:
        logger.warning("Image %s not fetched: %s", url, exc)
        return None
    content_type = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
    if not content_type.startswith("image/") or len(resp.content) > MAX_ASSET_BYTES:
        logger.warning("Skipping %s (%s, %d bytes)", url, content_type or "no content type", len(resp.content))
        return None
    return resp.content, content_type


def _asset_path(project_id: str, job_id: str, url: str) -> str:
    return f"projects/{project_id}/reports/{job_id}/assets/{hashlib.sha1(url.encode()).hexdigest()}"


async def freeze_assets(project_id: str, job_id: str, sections: Dict[str, Any]) -> Dict[str, str]:
    """Download the report's external images into its storage folder. Returns {url: path}."""
    from app.services.storage_service import storage_service

    async def one(url: str) -> Optional[tuple]:
        got = await asyncio.to_thread(fetch_image, url)
        if not got:
            return None
        data, content_type = got
        path = _asset_path(project_id, job_id, url)
        await asyncio.to_thread(storage_service.upload_bytes_to_path, data, path, content_type)
        return url, path

    urls = image_urls(sections)
    stored = await asyncio.gather(*(one(u) for u in urls), return_exceptions=True)
    assets = dict(item for item in stored if isinstance(item, tuple))
    logger.info("Stored %d of %d report images for job %s", len(assets), len(urls), job_id)
    return assets


async def project_details(project_id: str, county: Optional[str], state: Optional[str]) -> Dict[str, Any]:
    """Name and location the export prints on the cover, read once at generation."""
    from app.services.fb_db_service import DatabaseService

    try:
        project = await DatabaseService.get_document("projects", project_id) or {}
    except Exception as exc:
        logger.warning("Project %s not read for the export details: %s", project_id, exc)
        project = {}
    location_raw = project.get("projectLocation", "")
    if isinstance(location_raw, dict):
        county = location_raw.get("county") or county
        state = location_raw.get("state_code") or state
        location = ", ".join(p for p in (county, state) if p) or str(location_raw)
    else:
        location = str(location_raw or "") or ", ".join(p for p in (county, state) if p)
        if location_raw:
            county = state = None  # free text: it was split on commas, not looked up on the map
    return {
        "name": project.get("projectName") or project.get("name") or "Untitled Project",
        "location": location,
        "county": county,
        "state_code": state,
        "project_type": project.get("projectType"),
    }


def load_assets(assets: Dict[str, str]) -> Dict[str, bytes]:
    """Read the stored images of a report (export side)."""
    from app.services.storage_service import storage_service

    out: Dict[str, bytes] = {}
    for url, path in (assets or {}).items():
        try:
            out[url] = storage_service.get_file_by_path(path)
        except Exception as exc:
            logger.warning("Stored image %s missing (%s); it will be fetched from its URL", path, exc)
    return out


def use_assets(images: Dict[str, bytes]):
    """Make these images available to the PDF processors for the current export."""
    return _assets.set(dict(images))


def reset_assets(token) -> None:
    _assets.reset(token)


def image_bytes(url: Optional[str], timeout: float = FETCH_TIMEOUT_S) -> Optional[bytes]:
    """Image for the PDF: the copy stored at generation, else (older reports) the live URL."""
    if not url or not isinstance(url, str) or not url.strip():
        return None
    stored = _assets.get().get(url)
    if stored is not None:
        return stored
    got = fetch_image(url, timeout=timeout)
    return got[0] if got else None


def known_urls() -> Iterable[str]:
    return _assets.get().keys()
