from fastapi import APIRouter, BackgroundTasks, HTTPException, Response, Depends, Request
from fastapi.responses import StreamingResponse, RedirectResponse
from pydantic import BaseModel, Field
from typing import List, Optional, Union, Dict, Any
from enum import Enum
import json
import os
import io
import base64
from html import escape
from datetime import datetime, timedelta, timezone
# ReportLab core imports moved to modular PDF system
# ReportLab imports moved to modular PDF system
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import parse_xml, OxmlElement
from docx.oxml.ns import qn
import logging
from pydantic import validator
# ReportLab styling imports moved to modular PDF system
# Canvas import moved to modular PDF system
from google.cloud import firestore
from app.services.fb_db_service import DatabaseService
from app.core.auth import get_current_user
from app.core.database import get_db
from app.core.subscription_auth import check_subscription_or_basic
from firebase_admin import auth as fb_auth
from sqlalchemy.orm import Session
from app.models.user import User
# Font imports moved to pdf/pdf_styles.py for modular system
import tempfile
from pdf2docx import Converter
import asyncio
# Table and styling imports moved to modular PDF system
from app.services.storage_service import (
    storage_service,
    REPORT_DOWNLOAD_URL_SECONDS,
    REPORT_VIEW_URL_SECONDS,
)
from app.services.storage_access import can_read_legacy_report_file
from app.services import report_job_status as js
from app.services import download_token_service
from app.services.email_service import EmailService


# Set up logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Constants moved to pdf/pdf_constants.py for modular system
# TARGET_WIDTH, TARGET_HEIGHT, and CATEGORY_COLOR_MAP are now in the modular PDF package


def _issue_report_download_response(
    http_request: Request,
    *,
    storage_path: str,
    user_id: str,
    disposition: Optional[str] = None,
) -> dict:
    """Return a single-use download URL (5 min) backed by Redis, not a long-lived GCS URL."""
    token, expires_at = download_token_service.create_download_token(
        storage_path=storage_path,
        user_id=user_id,
        disposition=disposition,
    )
    return {
        "download_url": download_token_service.build_download_url(http_request, token),
        "expires_at": expires_at.isoformat(),
    }

# Font registration moved to pdf/pdf_styles.py for modular system

router = APIRouter()

# Queued/processing jobs older than this may be abandoned workers; they must not block new jobs.
REPORT_JOB_ACTIVE_MAX_AGE = timedelta(hours=3)


# Pydantic models for async report jobs
class ReportJobCreateRequest(BaseModel):
    project_id: str
    selected_sections: List[str]
    project_type: str  # solar, bess, datacenter
    report_name: str = ""  # optional display name; empty after trim is allowed
    # SHA-256 hex of this browser's FCM token (matches client localStorage / fingerprintFromToken). Ephemeral; stored in Redis only.
    notify_fcm_fingerprint: Optional[str] = Field(
        default=None,
        max_length=64,
        description="When set, report_ready FCM is sent only to the token whose digest matches (same algo as web client).",
    )

    @validator("report_name", pre=True)
    def _validate_report_name_chars(cls, v):
        from app.utils.display_name_validation import (
            REPORT_DISPLAY_NAME_MAX_LEN,
            validate_filename_safe_display_name,
        )

        ok, err, s = validate_filename_safe_display_name(
            str(v) if v is not None else "",
            max_length=REPORT_DISPLAY_NAME_MAX_LEN,
            field_label="Report name",
            allow_empty=True,
        )
        if not ok:
            raise ValueError(err)
        return s


class ReportExportRequest(BaseModel):
    job_id: str  # Report job ID (epsa_report_jobs) - must be completed
    format: str  # pdf or docx
    company_logo: Optional[str] = None  # Base64/data-URL logo for the cover page
    company_logo_name: Optional[str] = None  # Original logo filename


# All Pydantic models moved to pdf/pdf_models.py for single source of truth
# Import all models from the modular PDF system to eliminate duplication
from .pdf.pdf_models import (
    ReportFormat,
    AISummary,
    TableRow,
    TESpeciesTableRow,
    ArchaeologicalTableRow,
    ConservationTableRow,
    HurricaneTableRow,
    ZoningTableRow,
    FinancialIncentiveTableRow,
    FederalWetlandsTableRow,
    StateWetlandsTableRow,
    ConstraintAnalysisTableRow,
    ConstraintMapData,
    EnvironmentalData,
    LandOwnershipTableRow,
    ParcelData,
    SolarResourceData,
    MeteoWindData,
    MeteoTemperatureData,
    MeteoPrecipitationData,
    MeteoClearDaysData,
    MeteorologicalData,
    Subsection,
    ExecutiveSummaryData,
    CountySentimentData,
    SiteAccessData,
    TopographyData,
    ServiceTerritoryTableRow,
    DistributionLineTableRow,
    TransmissionLineTableRow,
    SubstationTableRow,
    ElectricalInfrastructureData,
    PVSystemData,
    EnergyYieldData,
    ObservationEntry,
    ObservationsData,
    Section,
    ReportRequest
)

def set_cell_background(cell, color):
    """Set background color of a cell."""
    shading_elm = parse_xml(f'<w:shd xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:fill="{color}"/>')
    cell._tc.get_or_add_tcPr().append(shading_elm)

def add_page_number(paragraph):
    """Add page numbers in the footer."""
    page_run = paragraph.add_run()
    page_run.font.size = Pt(8)
    
    fldChar1 = OxmlElement('w:fldChar')
    fldChar1.set(qn('w:fldCharType'), 'begin')

    instrText = OxmlElement('w:instrText')
    instrText.set(qn('xml:space'), 'preserve')
    instrText.text = "PAGE"

    fldChar2 = OxmlElement('w:fldChar')
    fldChar2.set(qn('w:fldCharType'), 'end')

    page_run._r.append(fldChar1)
    page_run._r.append(instrText)
    page_run._r.append(fldChar2)


def sort_sections_by_frontend_order(sections: List[Section]) -> List[Section]:
    """Sort sections according to the frontend display order."""
    # Define the exact order as shown in the frontend screenshot
    SECTION_ORDER = [
        "executive-summary",           # 1. Executive Summary
        "county-sentiment-analysis",   # 2. County Sentiment Analysis
        "technology-overview",         # 3. BESS Technology Overview (when present)
        "site-access",                 # 4. Site Access
        "ownership-title",             # 5. Land & Ownership Details
        "solar-resource",              # 6. Solar Resource Assessment
        "meteorology-assessment",      # 7. Meteorology Assessment
        "constraint-map-analysis",     # 8. Constraint Map Analysis
        "system-design-equipment",     # 9. PV System Design and Equipment
        "energy-yield-analysis",       # 10. Energy Yield Analysis 
        "electrical-infrastructure",   # 11. Electrical Infrastructure
        "environmental-due-diligence", # 12. Environmental Due Diligence
        "topography-analysis",         # 13. Topography Analysis
        "soil-survey",                 # 14. Soil Survey
        "zoning",                      # 15. Zoning
        "financial-incentives",        # 16. Financial Incentives
        "hurricanes",                  # 17. Hurricane Analysis
        "observations",                # 18. Observations
    ]
    
    # Create a mapping of section names to their order index
    order_map = {section_name: index for index, section_name in enumerate(SECTION_ORDER)}
    
    # Sort sections based on the defined order
    # Sections not in the order list will appear at the end
    def get_sort_key(section):
        return order_map.get(section.sectionName, len(SECTION_ORDER))
    
    return sorted(sections, key=get_sort_key)

def create_pdf_report(request: ReportRequest) -> bytes:
    """Generate PDF report using the modular system with automatic numbering and TOC/LOF/LOT."""
    
    # Import the modular PDF system - NO dependency on massive internal processing!
    from .pdf.pdf_report_integration import create_modular_pdf_report
    from .pdf.pdf_utils import (
        decode_and_save_image, 
        format_value, 
        hex_to_rgb,
        generate_solar_ghi_chart,
        generate_bar_chart,
        generate_wind_rose_chart,
        generate_temperature_chart,
        generate_precipitation_chart,
        generate_energy_production_chart,
        generate_clear_days_chart,
        generate_power_generation_treemap_plotly
    )
    from .pdf.pdf_constants import TARGET_WIDTH, TARGET_HEIGHT, CATEGORY_COLOR_MAP
    
    # Track references for county sentiment (keep existing functionality)
    county_sentiment_references_by_page = {}
    county_sentiment_section_page = None
    
    # Use the modular system instead of the 3000+ line embedded processing
    logger.info("Using modular PDF system with automatic numbering and TOC/LOF/LOT")
    return create_modular_pdf_report(request, county_sentiment_references_by_page)

def convert_pdf_to_docx(
    pdf_bytes: bytes,
    start_page: int = 0,
    end_page: Optional[int] = None
) -> bytes:
    """
    Write pdf_bytes to a temp file, convert to .docx in another temp file,
    then return the raw .docx bytes.
    """

    # 1. Write PDF to temp file
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp_pdf:
        tmp_pdf.write(pdf_bytes)
        tmp_pdf.flush()
        pdf_path = tmp_pdf.name

    # 2. Convert to DOCX
    with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as tmp_docx:
        docx_path = tmp_docx.name

    conv = Converter(pdf_path)
    conv.convert(docx_path, start=start_page, end=end_page)
    conv.close()

    # 3. Read and return DOCX bytes
    with open(docx_path, "rb") as f:
        return f.read()

def create_word_report(request: ReportRequest) -> bytes:
    """
    Top‐level for DOCX: re‐use create_pdf_report, then convert.
    Returns raw .docx bytes for streaming.
    """
    pdf_bytes = create_pdf_report(request)
    docx_bytes = convert_pdf_to_docx(pdf_bytes)
    return docx_bytes

async def org_share_recipients(current_user: User, emails: Optional[List[str]]) -> List[str]:
    """The share addresses, checked to belong to the caller's organization.

    Same rule as project sharing: a report is shared with colleagues, never with
    arbitrary addresses (the email comes from reports@epsa.app and carries the
    caller's message). Raises 400 naming the addresses outside the organization.
    The caller's own address is dropped (they always get the report email).
    """
    own = (current_user.email or "").strip().lower()
    wanted: List[str] = []
    for e in emails or []:
        e = str(e).strip().lower()
        if e and e != own and e not in wanted:
            wanted.append(e)
    if not wanted:
        return []

    user_doc = await DatabaseService.get_document('users', current_user.userId)
    org_id = (user_doc or {}).get('organizationId')
    if not org_id:
        raise HTTPException(status_code=400, detail="Reports can only be shared within an organization")

    outside = []
    for e in wanted:
        members = await DatabaseService.query_documents(
            'users', [('organizationId', '==', org_id), ('email', '==', e)]
        )
        if not members:
            outside.append(e)
    if outside:
        raise HTTPException(
            status_code=400,
            detail="Reports can only be shared with members of your organization. Not members: "
            + ", ".join(outside),
        )
    return wanted


async def send_shared_report_emails(
    emails: List[str],
    message: Optional[str],
    project_name: str,
    project_no: str,
    filename: str,
    sender_email: str,
    download_url: str
):
    """
    Send shared report emails to recipients
    """
    try:
        subject = f"EPSA Report Shared: {project_name}"
        # These values come from the caller; the HTML body only gets escaped copies.
        project_html = escape(project_name or "")
        project_no_html = escape(project_no or "")
        sender_html = escape(sender_email or "")
        filename_html = escape(filename or "")
        message_html = escape(message) if message else ""

        # Create HTML content
        html_content = f"""
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
            <style>
                body {{ font-family: Arial, sans-serif; line-height: 1.6; color: #333; }}
                .container {{ max-width: 600px; margin: 0 auto; padding: 20px; }}
                .header {{ background-color: #2faade; color: white; padding: 20px; text-align: center; }}
                .content {{ padding: 20px; background-color: #f9f9f9; }}
                .project-info {{ background-color: white; padding: 15px; border-radius: 5px; margin: 15px 0; }}
                .footer {{ padding: 20px; text-align: center; color: #666; }}
                .button {{ background-color: #2faade; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block; margin: 10px 0; }}
            </style>
        </head>
        <body>
            <div class="container">
                <div class="header">
                    <h1>EPSA Report Shared</h1>
                </div>
                <div class="content">
                    <p>A report has been shared with you from the EPSA (Energy Project Siting Assistant) platform.</p>
                    
                    <div class="project-info">
                        <h3>Project Details:</h3>
                        <p><strong>Project Name:</strong> {project_html}</p>
                        <p><strong>Project ID:</strong> {project_no_html}</p>
                        <p><strong>Shared by:</strong> {sender_html}</p>
                        <p><strong>File:</strong> {filename_html}</p>
                    </div>

                    {f'<div class="project-info"><h3>Message from {sender_html}:</h3><p>{message_html}</p></div>' if message else ''}
                    
                    <div style="text-align: center; margin: 20px 0;">
                        <a href="{escape(download_url)}" class="button">Open EPSA</a>
                    </div>
                    <p>Sign in to EPSA to download this report from your project dashboard.</p>
                    
                    <p><strong>Note:</strong> This report was generated using the EPSA platform. Please contact the sender for any questions about the report content.</p>
                </div>
                <div class="footer">
                    <p>&copy; 2025 EPSA Platform. All rights reserved.</p>
                    <p>This email was sent from the EPSA platform.</p>
                </div>
            </div>
        </body>
        </html>
        """
        
        # Create plain text content
        plain_content = f"""EPSA Report Shared

A report has been shared with you from the EPSA (Energy Project Siting Assistant) platform.

Project Details:
- Project Name: {project_name}
- Project Number: {project_no}
- Shared by: {sender_email}
- File: {filename}

{f'Message from {sender_email}:{chr(10)}{message}{chr(10)}' if message else ''}

Sign in at EPSA to download: {download_url}

Note: This report was generated using the EPSA platform. Please contact the sender for any questions about the report content.

EPSA Platform"""
        
        # Send email to each recipient
        for email in emails:
            try:
                # Check if recipient is the same as sender
                is_sender = email.strip() == sender_email
                
                # Create personalized content based on whether recipient is sender
                if is_sender:
                    # For sender: report was generated, not shared
                    personalized_html_content = html_content.replace(
                        "A report has been shared with you from the EPSA (Energy Project Siting Assistant) platform.",
                        "Your report has been generated successfully on the EPSA (Energy Project Siting Assistant) platform."
                    ).replace(
                        f'<p><strong>Shared by:</strong> {sender_html}</p>',
                        ''
                    ).replace(
                        "EPSA Report Shared",
                        "EPSA Report Generated"
                    )
                    
                    personalized_plain_content = plain_content.replace(
                        "A report has been shared with you from the EPSA (Energy Project Siting Assistant) platform.",
                        "Your report has been generated successfully on the EPSA (Energy Project Siting Assistant) platform."
                    ).replace(
                        f"- Shared by: {sender_email}",
                        ""
                    ).replace(
                        "EPSA Report Shared",
                        "EPSA Report Generated"
                    )
                    
                    personalized_subject = f"EPSA Report Generated: {project_name}"
                else:
                    # For other recipients: report was shared
                    personalized_html_content = html_content
                    personalized_plain_content = plain_content
                    personalized_subject = subject
                
                await EmailService.send_email_async(
                    to_email=email.strip(),
                    subject=personalized_subject,
                    html_content=personalized_html_content,
                    plain_content=personalized_plain_content,
                    from_email="reports@epsa.app",
                    from_name="EPSA Reports"
                )
                logger.info(f"Shared report email sent to {email}")
            except Exception as e:
                logger.error(f"Failed to send shared report email to {email}: {str(e)}")
                
    except Exception as e:
        logger.error(f"Error sending shared report emails: {str(e)}")


@router.post("/jobs")
async def create_report_job(
    request: ReportJobCreateRequest,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    subscription_info: dict = Depends(check_subscription_or_basic),
    db: Session = Depends(get_db),
):
    """
    Create an async report generation job. Job is enqueued to Redis for worker pickup.
    """
    from app.models.report_job import ReportJob
    from app.services.job_queue_service import (
        enqueue_report_job,
        set_report_job_notify_fingerprint,
        set_report_job_user_token,
    )
    from app.services import report_job_service as job_service
    from app.services.wallet_service import wallet_service
    from app.models.subscription import PlanType
    from fastapi.responses import JSONResponse
    from app.services.storage_access import require_project_access

    # The job is created under the caller's user_id, so later owner checks would pass:
    # authorize the project itself before creating it.
    await require_project_access(current_user, request.project_id)

    try:
        user_doc = await DatabaseService.get_document('users', current_user.userId)
        if not user_doc:
            raise HTTPException(status_code=404, detail="User not found in database")
        org_id = user_doc.get('organizationId')
        if not org_id:
            raise HTTPException(status_code=400, detail="User has no organization")

        org_doc = await DatabaseService.get_document('organizations', org_id)
        if not org_doc:
            raise HTTPException(status_code=404, detail="Organization not found")
        subscription_id = org_doc.get('subscriptionId')
        if not subscription_id:
            raise HTTPException(status_code=400, detail="Organization has no subscription")
        subscription_doc = await DatabaseService.get_document('subscriptions', subscription_id)
        if not subscription_doc:
            raise HTTPException(status_code=404, detail="Subscription not found")

        plan_type = subscription_doc.get('planType', 'basic')

        # At most one queued/processing report job per project per user (enforced server-side).
        from sqlalchemy import select as sa_select, and_ as sa_and_

        active_cutoff = datetime.now(timezone.utc) - REPORT_JOB_ACTIVE_MAX_AGE
        active_stmt = (
            sa_select(ReportJob)
            .where(
                sa_and_(
                    ReportJob.project_id == request.project_id,
                    ReportJob.user_id == str(current_user.userId),
                    ReportJob.status.in_(["queued", "processing"]),
                    ReportJob.created_at >= active_cutoff,
                )
            )
            .limit(1)
        )
        active_row = db.execute(active_stmt).scalar_one_or_none()
        if active_row:
            return JSONResponse(
                status_code=409,
                content={
                    "detail": "A report is already being generated for this project. Wait for it to finish or follow progress under Recent reports.",
                    "existing_job_id": str(active_row.id),
                },
            )

        if plan_type == PlanType.BASIC or plan_type == 'basic':
            # Basic plan: each new report job requires one completed report_purchase payment.
            existing_transactions_by_reportId = await DatabaseService.query_documents(
                'transactions',
                [
                    ('organizationId', '==', org_id),
                    ('type', '==', 'report_purchase'),
                    ('reportId', '==', request.project_id),
                    ('status', '==', 'completed')
                ]
            )
            existing_transactions_by_projectNo = await DatabaseService.query_documents(
                'transactions',
                [
                    ('organizationId', '==', org_id),
                    ('type', '==', 'report_purchase'),
                    ('projectNo', '==', request.project_id),
                    ('status', '==', 'completed')
                ]
            )

            all_completed_transactions = existing_transactions_by_reportId + existing_transactions_by_projectNo
            unique_completed_transactions = {
                (
                    tx.get('transactionId')
                    or tx.get('stripeCheckoutSessionId')
                    or f"{tx.get('reportId')}::{tx.get('projectNo')}::{tx.get('amount')}::{tx.get('status')}"
                ): tx
                for tx in all_completed_transactions
            }
            completed_payment_count = len(unique_completed_transactions)

            # Failed and cancelled reports are free: they do not use up a paid slot.
            existing_job_count = db.query(ReportJob).filter(
                ReportJob.organization_id == org_id,
                ReportJob.project_id == request.project_id,
                ReportJob.status.notin_(js.REFUNDABLE),
            ).count()
            # When the user wants to downgrade from any subscription other than basic to basic this logic will break.
            # Hence when user asks for downgrade change the payment count equals existing job count or adopt a stratergy.
            available_payment_slots = max(0, completed_payment_count - existing_job_count)
            if available_payment_slots < 1:
                return JSONResponse(
                    status_code=402,
                    content={
                        "requires_payment": True,
                        "amount": 999,
                        "message": "Basic plan requires $999 payment for each new report generation job.",
                        "projectNo": request.project_id,
                        "plan_type": "basic",
                        "payments_completed": completed_payment_count,
                        "jobs_created": existing_job_count,
                    }
                )
        charge_credit = not (plan_type == PlanType.BASIC or plan_type == 'basic')
        if charge_credit:
            wallet = await wallet_service.get_or_create_wallet(org_id)
            if wallet.credits < 1:
                return JSONResponse(
                    status_code=402,
                    content={
                        "requires_payment": True,
                        "requires_credits": True,
                        "credits_needed": 1,
                        "credits_available": wallet.credits,
                        "message": f"Insufficient credits. You have {wallet.credits} credits but need 1.",
                        "projectNo": request.project_id,
                        "plan_type": plan_type
                    }
                )

        name_val = (request.report_name or "").strip()

        job = ReportJob(
            project_id=request.project_id,
            organization_id=org_id,
            user_id=current_user.userId,
            selected_sections=request.selected_sections,
            project_type=request.project_type,
            report_name=name_val,
            status="queued",
            progress_total=len(request.selected_sections),
        )
        db.add(job)
        db.commit()
        db.refresh(job)

        if charge_credit:
            # Charged against this job, so a failed or cancelled report is refunded exactly once.
            success, msg, _ = await wallet_service.deduct_credit(
                org_id, request.project_id, None, report_job_id=str(job.id)
            )
            if not success:
                job_service.mark_report(job.id, status=js.CANCELLED, error_message=msg)
                return JSONResponse(status_code=402, content={"requires_payment": True, "message": msg})

        # Device-scoped report_ready push (Redis only; not persisted on ReportJob).
        set_report_job_notify_fingerprint(str(job.id), request.notify_fcm_fingerprint)
        # The worker calls GeoServer as this user when it runs outside Docker.
        set_report_job_user_token(str(job.id), http_request.headers.get("Authorization"))

        if not enqueue_report_job(str(job.id)):
            logger.error(f"Failed to enqueue job {job.id}; failing it so the user is not charged")
            await job_service.end_report(
                job.id, js.FAILED, error_code="queue_unavailable",
                message="The report queue is unavailable right now. Please try again. You were not charged.",
            )
            raise HTTPException(status_code=503, detail="The report queue is unavailable right now. Please try again.")

        return {
            "job_id": str(job.id),
            "status": "queued",
            "message": "Report generation started"
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error creating report job: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


def _without_retried(jobs: list) -> list:
    """Drop failed/cancelled jobs that a newer job re-ran (retry reuses the name, type and sections).

    The retried job stays in the database; the list shows only the newer report in its place.
    """
    seen: set = set()
    kept = []
    for job in jobs:  # newest first
        signature = (job.report_name, job.project_type, tuple(sorted(job.selected_sections or [])))
        if job.status in js.REFUNDABLE and signature in seen:
            continue
        seen.add(signature)
        kept.append(job)
    return kept


@router.get("/jobs")
async def list_report_jobs(
    project_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    List report jobs for a project. Accessible to the project owner or any user the
    project is shared with. Returns id, status, created_at, completed_at, has_pdf, has_docx.
    """
    from app.models.report_job import ReportJob
    from app.models.report_export_job import ReportExportJob
    from sqlalchemy import select, and_
    from app.services.storage_access import user_can_access_project

    # Authorize by project access (owner / sharedWith / superadmin) instead of the
    # job creator, so shared collaborators can list the project's reports.
    if not await user_can_access_project(current_user, project_id):
        raise HTTPException(status_code=403, detail="Access denied")

    stmt = (
        select(ReportJob)
        .where(ReportJob.project_id == project_id)
        .order_by(ReportJob.created_at.desc())
    )
    result = db.execute(stmt)
    jobs = _without_retried(result.scalars().all())
    if not jobs:
        return []

    # For each job, check completed export jobs for pdf/docx
    job_ids = [j.id for j in jobs]
    export_stmt = select(ReportExportJob.report_job_id, ReportExportJob.format).where(
        and_(
            ReportExportJob.status == "completed",
            ReportExportJob.file_path.isnot(None),
            ReportExportJob.report_job_id.in_(job_ids),
        )
    )
    export_result = db.execute(export_stmt)
    export_rows = export_result.all()
    exports_by_job = {}
    for row in export_rows:
        jid = str(row[0])
        fmt = row[1]
        if jid not in exports_by_job:
            exports_by_job[jid] = {"pdf": False, "docx": False}
        if fmt == "pdf":
            exports_by_job[jid]["pdf"] = True
        elif fmt == "docx":
            exports_by_job[jid]["docx"] = True

    return [
        {
            "id": str(job.id),
            "status": job.status,
            "created_at": job.created_at.isoformat() if job.created_at else None,
            "completed_at": job.completed_at.isoformat() if job.completed_at else None,
            "has_pdf": exports_by_job.get(str(job.id), {}).get("pdf", False),
            "has_docx": exports_by_job.get(str(job.id), {}).get("docx", False),
            "report_name": job.report_name,
            "error_message": job.error_message if job.status not in js.ACTIVE else None,
            "can_retry": job.status in js.REFUNDABLE,
        }
        for job in jobs
    ]


@router.get("/jobs/mine")
async def list_my_latest_completed_jobs(
    page: int = 1,
    page_size: int = 10,
    search: str | None = None,
    project_type: str | None = None,
    project_ids: str | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Return the latest completed report job per project for the current user.
    This avoids one API call per project on the reports list page.
    project_type matches the job's primary type; project_ids (comma-separated,
    may be empty) restricts to those projects, e.g. the user's hybrid projects.
    """
    from app.models.report_job import ReportJob
    from app.models.report_export_job import ReportExportJob
    from sqlalchemy import select, and_

    page = max(1, int(page))
    page_size = max(1, min(int(page_size), 50))

    filters = [
        ReportJob.user_id == str(current_user.userId),
        ReportJob.status.in_(js.VIEWABLE),
    ]
    if project_type:
        filters.append(ReportJob.project_type == project_type)
    if project_ids is not None:
        filters.append(ReportJob.project_id.in_([p for p in project_ids.split(",") if p]))
    if search:
        filters.append(ReportJob.project_id.ilike(f"%{search.strip()}%"))

    stmt = select(ReportJob).where(and_(*filters)).order_by(ReportJob.created_at.desc())
    result = db.execute(stmt)
    completed_jobs = result.scalars().all()
    if not completed_jobs:
        return {
            "items": [],
            "pagination": {
                "page": page,
                "page_size": page_size,
                "total_records": 0,
                "total_pages": 0,
            },
        }

    latest_by_project = {}
    credits_used_by_project = {}
    for job in completed_jobs:
        # First seen is latest due to DESC ordering
        if job.project_id not in latest_by_project:
            latest_by_project[job.project_id] = job
        credits_used_by_project[job.project_id] = credits_used_by_project.get(job.project_id, 0) + 1

    latest_jobs = list(latest_by_project.values())
    total_records = len(latest_jobs)
    total_pages = (total_records + page_size - 1) // page_size
    start = (page - 1) * page_size
    end = start + page_size
    paged_jobs = latest_jobs[start:end]

    job_ids = [j.id for j in paged_jobs]
    if not job_ids:
        return {
            "items": [],
            "pagination": {
                "page": page,
                "page_size": page_size,
                "total_records": total_records,
                "total_pages": total_pages,
            },
        }

    export_stmt = select(ReportExportJob.report_job_id, ReportExportJob.format).where(
        and_(
            ReportExportJob.status == "completed",
            ReportExportJob.file_path.isnot(None),
            ReportExportJob.report_job_id.in_(job_ids),
        )
    )
    export_result = db.execute(export_stmt)
    export_rows = export_result.all()
    exports_by_job = {}
    for row in export_rows:
        jid = str(row[0])
        fmt = row[1]
        if jid not in exports_by_job:
            exports_by_job[jid] = {"pdf": False, "docx": False}
        if fmt == "pdf":
            exports_by_job[jid]["pdf"] = True
        elif fmt == "docx":
            exports_by_job[jid]["docx"] = True

    return {
        "items": [
            {
                "id": str(job.id),
                "project_id": job.project_id,
                "project_type": job.project_type,
                "status": job.status,
                "created_at": job.created_at.isoformat() if job.created_at else None,
                "completed_at": job.completed_at.isoformat() if job.completed_at else None,
                "has_pdf": exports_by_job.get(str(job.id), {}).get("pdf", False),
                "has_docx": exports_by_job.get(str(job.id), {}).get("docx", False),
                "credits_used": credits_used_by_project.get(job.project_id, 0),
                "report_name": job.report_name,
            }
            for job in paged_jobs
        ],
        "pagination": {
            "page": page,
            "page_size": page_size,
            "total_records": total_records,
            "total_pages": total_pages,
        },
    }


def _job_status_payload(job) -> Dict[str, Any]:
    """Status of a report job for the snapshot and SSE endpoints.

    Postgres has the status and progress; Redis has the live detail of a running job (stage,
    attempt, last heartbeat, failed sections). Older clients read only type/status/completed/
    total/message, which keep their meaning.
    """
    from app.services import report_job_lease as lease

    status = job.status
    live = lease.job_state(lease.REPORT, str(job.id)) if status in js.ACTIVE else {}
    payload: Dict[str, Any] = {
        "type": "progress" if status in js.ACTIVE else status,
        "status": status,
        "completed": job.progress_completed or 0,
        "total": job.progress_total or 0,
        "message": job.progress_message or "",
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "stage": live.get("stage"),
        "attempt": live.get("attempts") or None,
        "lastUpdateAt": live.get("heartbeat_at"),
        "failedSections": live.get("failed_sections") or [],
        "canCancel": js.can_cancel(status, job.progress_completed or 0),
        "canRetry": status in js.REFUNDABLE,
    }
    if status in js.VIEWABLE:
        payload["reportJsonPath"] = job.report_json_path
    if status == js.COMPLETED_WITH_WARNINGS:
        payload["warning"] = job.error_message or ""
    if status in js.REFUNDABLE:
        payload["message"] = job.error_message or "Unknown error"
    return payload


@router.post("/jobs/{job_id}/cancel")
async def cancel_report_job(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Stop a report that has not really started (queued, or no section generated yet).

    It is not charged (a deducted credit is refunded). Once a section is done the report runs to
    the end: 409.
    """
    import uuid
    from app.models.report_job import ReportJob
    from app.services import report_job_lease as lease
    from app.services import report_job_service as job_service

    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")
    job = db.get(ReportJob, job_uuid)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if str(job.user_id) != str(current_user.userId):
        raise HTTPException(status_code=403, detail="Only the person who started this report can cancel it")
    if job.status not in js.ACTIVE:
        return {"job_id": job_id, "status": job.status}
    if not js.can_cancel(job.status, job.progress_completed or 0):
        raise HTTPException(
            status_code=409,
            detail="This report is already being generated and can no longer be cancelled. "
                   "It will finish shortly.",
        )

    outcome = lease.request_cancel(lease.REPORT, job_id)
    if outcome == "requested":
        # The worker stops at its next heartbeat and records "cancelled" (and the refund).
        job_service.mark_report(job_uuid, progress_message="Cancelling...")
        return {"job_id": job_id, "status": job.status, "cancel_requested": True}
    await job_service.end_report(job_uuid, js.CANCELLED, error_code="cancelled",
                                 message="Cancelled. You were not charged.", progress_message="Cancelled")
    return {"job_id": job_id, "status": js.CANCELLED}


@router.post("/jobs/{job_id}/retry")
async def retry_report_job(
    job_id: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    subscription_info: dict = Depends(check_subscription_or_basic),
    db: Session = Depends(get_db),
):
    """Start a new report with the same sections as a failed or cancelled one (charged as new;
    the failed one was refunded)."""
    import uuid
    from app.models.report_job import ReportJob

    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")
    job = db.get(ReportJob, job_uuid)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if str(job.user_id) != str(current_user.userId):
        raise HTTPException(status_code=403, detail="Only the person who started this report can retry it")
    if job.status not in js.REFUNDABLE:
        raise HTTPException(status_code=400, detail="Only failed or cancelled reports can be retried")
    return await create_report_job(
        ReportJobCreateRequest(
            project_id=job.project_id,
            selected_sections=job.selected_sections or [],
            project_type=job.project_type,
            report_name=job.report_name or "",
        ),
        http_request=http_request,
        current_user=current_user,
        subscription_info=subscription_info,
        db=db,
    )


@router.get("/jobs/{job_id}/status")
async def get_job_status(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Single JSON snapshot of report job status (for polling when SSE is interrupted).
    Same fields as SSE progress payloads.
    """
    import uuid
    from app.models.report_job import ReportJob
    from sqlalchemy import select

    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")

    db.expire_all()
    db.rollback()
    stmt = select(ReportJob).where(ReportJob.id == job_uuid)
    result = db.execute(stmt)
    job = result.scalar_one_or_none()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    # Allow the job owner OR any user the project is shared with (shared projects).
    if str(job.user_id) != str(current_user.userId):
        from app.services.storage_access import user_can_access_project
        if not await user_can_access_project(current_user, job.project_id):
            raise HTTPException(status_code=403, detail="Access denied")

    return _job_status_payload(job)


@router.get("/jobs/{job_id}/status/stream")
async def stream_job_status(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    SSE stream for report job status. Polls PostgreSQL and pushes updates.
    """
    import json
    import asyncio
    import uuid
    from app.models.report_job import ReportJob
    from sqlalchemy import select

    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")

    from app.services.storage_access import user_can_access_project

    async def event_generator():
        last_status = None
        poll_interval = 1.0
        max_iterations = 600  # ~10 min max
        access_checked = False
        access_allowed = False
        for _ in range(max_iterations):
            try:
                db.expire_all()
                db.rollback()  # End tx so next read sees worker's committed update
                stmt = select(ReportJob).where(ReportJob.id == job_uuid)
                result = db.execute(stmt)
                job = result.scalar_one_or_none()
                if not job:
                    yield f"data: {json.dumps({'type': 'error', 'message': 'Job not found'})}\n\n"
                    return

                # Verify access once: job owner OR a user the project is shared with.
                if not access_checked:
                    if str(job.user_id) == str(current_user.userId):
                        access_allowed = True
                    else:
                        access_allowed = await user_can_access_project(current_user, job.project_id)
                    access_checked = True
                if not access_allowed:
                    yield f"data: {json.dumps({'type': 'error', 'message': 'Access denied'})}\n\n"
                    return

                payload = await asyncio.to_thread(_job_status_payload, job)
                if job.status in js.TERMINAL:
                    yield f"data: {json.dumps(payload)}\n\n"
                    return

                payload_str = json.dumps(payload)
                if payload_str != last_status:
                    yield f"data: {payload_str}\n\n"
                    last_status = payload_str

            except Exception as e:
                logger.error(f"Error streaming job status: {e}")
                yield f"data: {json.dumps({'type': 'error', 'message': str(e)})}\n\n"
                return

            await asyncio.sleep(poll_interval)

        yield f"data: {json.dumps({'type': 'error', 'message': 'Timeout'})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/jobs/{job_id}/download")
async def get_job_export_download(
    job_id: str,
    format: str,
    http_request: Request,
    filename: str | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Issue a single-use download link (5 min) for an existing PDF or DOCX export.
    Returns 404 if the report job has no completed export for that format.
    """
    import uuid
    from app.models.report_job import ReportJob
    from app.models.report_export_job import ReportExportJob
    from sqlalchemy import select, and_

    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")
    fmt = (format or "").lower()
    if fmt not in ("pdf", "docx"):
        raise HTTPException(status_code=400, detail="Format must be pdf or docx")

    stmt = select(ReportJob).where(ReportJob.id == job_uuid)
    result = db.execute(stmt)
    report_job = result.scalar_one_or_none()
    if not report_job:
        raise HTTPException(status_code=404, detail="Report job not found")
    # Allow the job owner OR any user the project is shared with (shared projects).
    if str(report_job.user_id) != str(current_user.userId):
        from app.services.storage_access import user_can_access_project
        if not await user_can_access_project(current_user, report_job.project_id):
            raise HTTPException(status_code=403, detail="Access denied")

    exp_stmt = (
        select(ReportExportJob)
        .where(
            and_(
                ReportExportJob.report_job_id == job_uuid,
                ReportExportJob.format == fmt,
                ReportExportJob.status == "completed",
                ReportExportJob.file_path.isnot(None),
            )
        )
        .order_by(ReportExportJob.completed_at.desc(), ReportExportJob.created_at.desc())
        .limit(1)
    )
    exp_result = db.execute(exp_stmt)
    export_job = exp_result.scalar_one_or_none()
    if not export_job or not export_job.file_path:
        raise HTTPException(
            status_code=404,
            detail=f"No {fmt.upper()} export found for this report. Generate one from the report view.",
        )

    safe_filename = None
    if filename:
        import re
        safe_filename = re.sub(r"[^a-zA-Z0-9._-]+", "_", filename).strip("._-")
        if safe_filename and not safe_filename.lower().endswith(f".{fmt}"):
            safe_filename = f"{safe_filename}.{fmt}"
    if not safe_filename:
        safe_filename = f"EPSA-report.{fmt}"

    disposition = f'attachment; filename="{safe_filename}"'
    return _issue_report_download_response(
        http_request,
        storage_path=export_job.file_path,
        user_id=str(current_user.userId),
        disposition=disposition,
    )


@router.get("/file/{token}")
async def redeem_report_download_token(token: str):
    """
    Redeem a single-use report download token and redirect to a short-lived GCS signed URL.
    No JWT required — possession of the unguessable token is sufficient within the 5-minute window.
    """
    payload = download_token_service.consume_download_token(token)
    if not payload:
        raise HTTPException(status_code=404, detail="Download link expired or invalid")

    disposition = payload.get("disposition") or None
    signed_url = storage_service.get_signed_url(
        payload["storage_path"],
        expiration_seconds=REPORT_DOWNLOAD_URL_SECONDS,
        **({"response_disposition": disposition} if disposition else {}),
    )
    if not signed_url:
        raise HTTPException(status_code=404, detail="File not found")

    return RedirectResponse(url=signed_url, status_code=302)


@router.get("/jobs/{job_id}/manifest")
def get_job_manifest(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    background_tasks: BackgroundTasks = None,
):
    """
    Return a lightweight manifest with signed URLs for per-section chunk files.
    Falls back to legacy mode for reports generated before chunking was deployed.
    """
    import uuid as _uuid
    from fastapi import BackgroundTasks as _BT
    from app.models.report_job import ReportJob
    from sqlalchemy import select

    try:
        job_uuid = _uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")

    stmt = select(ReportJob).where(ReportJob.id == job_uuid)
    result = db.execute(stmt)
    job = result.scalar_one_or_none()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    # Allow the job owner OR any user the project is shared with (shared projects).
    if str(job.user_id) != str(current_user.userId):
        from app.services.storage_access import user_can_access_project_sync
        if not user_can_access_project_sync(current_user, job.project_id):
            raise HTTPException(status_code=403, detail="Access denied")
    if job.status not in js.VIEWABLE:
        raise HTTPException(status_code=400, detail="Report not ready yet")
    if not job.report_json_path:
        raise HTTPException(status_code=404, detail="Report data not found")

    from google.api_core.exceptions import NotFound as GCSNotFound

    project_id = job.project_id
    manifest_path = f"projects/{project_id}/reports/{job_id}/manifest.json"

    # Try reading manifest directly (skip file_exists HEAD request to save a round-trip)
    try:
        manifest_bytes = storage_service.get_file_by_path(manifest_path)
        manifest = json.loads(manifest_bytes.decode("utf-8"))

        # Pre-resolve all screenshot signed URLs per section (get_signed_url_unchecked
        # is fast — just crypto, no GCS round-trip) so the frontend has them from the
        # start and the section endpoint doesn't need to resolve them.
        ss_paths = manifest.get("screenshots") or {}
        sections_available = manifest.get("sections_available", [])
        section_screenshots: dict = {}
        for sec_id in sections_available:
            ss_url, ss_dict = _resolve_section_screenshots_from_paths(ss_paths, sec_id)
            if ss_url or ss_dict:
                section_screenshots[sec_id] = {"screenshot_url": ss_url, "screenshots": ss_dict}

        return {
            "project_id": manifest.get("project_id", project_id),
            "project_type": manifest.get("project_type"),
            "sections_available": sections_available,
            "section_urls": {},
            "screenshot_urls": {},
            "section_screenshots": section_screenshots,
            "legacy": False,
        }
    except GCSNotFound:
        pass  # Manifest doesn't exist yet — fall through to legacy path
    except Exception as e:
        # Network/auth/unexpected errors should not silently fall through
        logger.error(f"Error reading manifest for job {job_id}: {e}")
        raise HTTPException(status_code=500, detail="Failed to read report manifest")

    # Legacy: manifest not found — return stub and trigger lazy migration
    try:
        file_bytes = storage_service.get_file_by_path(job.report_json_path)
        data = json.loads(file_bytes.decode("utf-8"))
    except GCSNotFound:
        raise HTTPException(status_code=404, detail="Report data not found in storage")
    except Exception as e:
        logger.error(f"Error reading report.json for job {job_id}: {e}")
        raise HTTPException(status_code=500, detail="Failed to load report for manifest")

    sections_available = list((data.get("sections") or {}).keys())

    if background_tasks is not None:
        background_tasks.add_task(_migrate_report_to_chunks, project_id, job_id, data)

    return {
        "project_id": data.get("project_id", project_id),
        "project_type": data.get("project_type"),
        "sections_available": sections_available,
        "section_urls": {},
        "screenshot_urls": {},
        "legacy": True,
    }


_SIMPLE_SCREENSHOT_KEYS = {
    "power_plants": "power-plants",
    "gas_pipelines": "gas-pipelines",
    "existing_datacenters": "existing-datacenters",
    "fiber_optics": "fiber-optics",
    "topography": "topography",
    "zoning": "zoning",
    "hurricanes": "hurricanes",
    "protected_species_analysis": "protected-species-analysis",
}

_TABBED_SCREENSHOT_KEYS = [
    ("electrical", "service-territory", "service-territory"),
    ("electrical", "distribution", "distribution"),
    ("electrical", "distribution-bess", "distribution-bess"),
    ("electrical", "transmission", "transmission"),
    ("electrical", "substations", "substations"),
    ("environmental_due_diligence", "federal-wetlands", "federal-wetlands"),
    ("environmental_due_diligence", "state-wetlands", "state-wetlands"),
    ("environmental_due_diligence", "fema", "fema"),
    ("environmental_due_diligence", "te-species", "te-species"),
    ("environmental_due_diligence", "archaeological", "archaeological"),
    ("environmental_due_diligence", "archaeological-state", "archaeological-state"),
    ("environmental_due_diligence", "conservation", "conservation"),
    ("environmental_due_diligence", "land-cover", "land-cover"),
    ("environmental_due_diligence", "state-species", "state-species"),
    ("environmental_due_diligence", "mining", "mining"),
    ("environmental_due_diligence", "oil-gas-wells", "oil-gas-wells"),
    ("waterbodies", "nearby-water-body", "nearby-water-body"),
    ("water_wells", "water-wells", "water-wells"),
    ("soil_survey", "soil-analysis", "soil-analysis"),
    ("soil_survey", "corrosivity", "corrosivity"),
    ("soil_survey", "ph", "ph"),
    ("soil_survey", "hydric", "hydric"),
    ("soil_survey", "hydrologic_group", "hydrologic_group"),
    ("soil_survey", "kfactor", "kfactor"),
    ("soil_survey", "flooding", "flooding"),
    ("soil_survey", "water_table", "water_table"),
    ("soil_survey", "bedrock_depth", "bedrock_depth"),
    ("soil_survey", "farmland_classification", "farmland_classification"),
    ("financial_incentives", "low-income", "low-income"),
    ("financial_incentives", "energy-community", "energy-community"),
    ("financial_incentives", "opportunity-zones", "opportunity-zones"),
    ("aviation_communication_compliance", "aviation-communication-compliance", "aviation-communication-compliance"),
    ("aviation_communication_compliance", "fcc", "fcc"),
    ("aviation_communication_compliance", "faa-notice-criteria", "faa-notice-criteria"),
    ("meteorology_assessment", "wind-zone", "wind-zone"),
    ("meteorology_assessment", "wind-zone-alt", "wind-zone-alt"),
]


def _resolve_section_screenshots_from_paths(
    screenshots_paths: dict, section_id: str
):
    """
    Resolve screenshot URL(s) for a section using stored GCS paths.
    screenshots_paths: dict mapping screenshot_key -> GCS path (from manifest or report.json).
    Returns (main_url, tab_screenshots_dict).
    Uses unchecked signed URLs (no existence check) since paths come from
    the manifest/report.json which only stores paths of successfully uploaded files.
    """
    # Check for tabbed screenshots first
    tab_keys = [(tab_id, ss_key) for (sec, tab_id, ss_key) in _TABBED_SCREENSHOT_KEYS if sec == section_id]
    if tab_keys:
        screenshots_dict = {}
        for tab_id, ss_key in tab_keys:
            path = screenshots_paths.get(ss_key)
            if path and isinstance(path, str):
                try:
                    url = storage_service.get_signed_url_unchecked(path, expiration_seconds=REPORT_VIEW_URL_SECONDS)
                    screenshots_dict[tab_id] = url
                except Exception:
                    pass
        main_url = next(iter(screenshots_dict.values()), None) if screenshots_dict else None
        return main_url, screenshots_dict

    # Simple section screenshot
    ss_key = _SIMPLE_SCREENSHOT_KEYS.get(section_id, section_id)
    path = screenshots_paths.get(ss_key)
    screenshot_url = None
    if path and isinstance(path, str):
        try:
            screenshot_url = storage_service.get_signed_url_unchecked(path, expiration_seconds=REPORT_VIEW_URL_SECONDS)
        except Exception:
            pass

    # Land ownership: also surface per-parcel highlighted screenshots
    # (keys land_ownership_details_parcel_N) as {"parcel_N": url} so the
    # report UI can show the highlighted map for the selected parcel.
    if section_id == "land_ownership_details":
        parcel_prefix = "land_ownership_details_parcel_"
        parcel_dict: dict = {}
        for key, p in screenshots_paths.items():
            if not (isinstance(key, str) and key.startswith(parcel_prefix)):
                continue
            if not (p and isinstance(p, str)):
                continue
            try:
                parcel_dict[f"parcel_{key[len(parcel_prefix):]}"] = (
                    storage_service.get_signed_url_unchecked(p, expiration_seconds=REPORT_VIEW_URL_SECONDS)
                )
            except Exception:
                pass
        if parcel_dict:
            return screenshot_url, parcel_dict

    return screenshot_url, {}


# LRU cache for full report.json to avoid repeated GCS reads when serving multiple sections

_report_json_cache: dict = {}
_REPORT_JSON_CACHE_MAX = 5


def _get_cached_report_json(report_json_path: str) -> dict:
    """Fetch report.json from GCS with a simple LRU cache (max 5 reports)."""
    if report_json_path in _report_json_cache:
        return _report_json_cache[report_json_path]

    file_bytes = storage_service.get_file_by_path(report_json_path)
    data = json.loads(file_bytes.decode("utf-8"))

    # Evict oldest if at capacity
    if len(_report_json_cache) >= _REPORT_JSON_CACHE_MAX:
        oldest_key = next(iter(_report_json_cache))
        del _report_json_cache[oldest_key]

    _report_json_cache[report_json_path] = data
    return data


@router.get("/jobs/{job_id}/sections/{section_id}")
def get_job_section(
    job_id: str,
    section_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Legacy fallback: fetch a single section from the full report.json for old reports
    that haven't been migrated to chunks yet.
    """
    import uuid as _uuid
    from app.models.report_job import ReportJob
    from sqlalchemy import select

    try:
        job_uuid = _uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")

    stmt = select(ReportJob).where(ReportJob.id == job_uuid)
    result = db.execute(stmt)
    job = result.scalar_one_or_none()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    # Allow the job owner OR any user the project is shared with (shared projects).
    if str(job.user_id) != str(current_user.userId):
        from app.services.storage_access import user_can_access_project_sync
        if not user_can_access_project_sync(current_user, job.project_id):
            raise HTTPException(status_code=403, detail="Access denied")
    if job.status not in js.VIEWABLE:
        raise HTTPException(status_code=400, detail="Report not ready yet")
    if not job.report_json_path:
        raise HTTPException(status_code=404, detail="Report data not found")

    # Try chunked file first (fast path — single GCS read for section data only).
    # Screenshots are pre-resolved in the manifest endpoint response so the frontend
    # already has them; no manifest lookup needed here.
    project_id = job.project_id
    section_path = f"projects/{project_id}/reports/{job_id}/sections/{section_id}.json"
    try:
        section_bytes = storage_service.get_file_by_path(section_path)
        section_data = json.loads(section_bytes.decode("utf-8"))
        if section_id == "existing_datacenters":
            from app.services.datacenter_map_images import enrich_existing_datacenters_section

            section_data = enrich_existing_datacenters_section(section_data)
        # Signed screenshot URLs are already in GET /manifest (section_screenshots).
        # Reading and re-signing the manifest here repeated that work on every
        # section load. The legacy report.json fallback below still resolves
        # screenshots, because those reports have no manifest for the client.
        return {
            "data": section_data,
            "screenshot_url": None,
            "screenshots": {},
        }
    except Exception:
        pass  # Chunk not found — fall through to full JSON extraction

    # Fallback: extract from full report.json (cached to avoid repeated large GCS reads)
    try:
        data = _get_cached_report_json(job.report_json_path)
    except Exception as e:
        logger.error(f"Error fetching report JSON for section: {e}")
        raise HTTPException(status_code=500, detail="Failed to load report")

    sections = data.get("sections") or {}
    section_data = sections.get(section_id)
    if section_data is None:
        raise HTTPException(status_code=404, detail=f"Section '{section_id}' not found in report")

    # Use stored screenshot paths from report.json
    ss_paths = data.get("screenshots") or {}
    screenshot_url, screenshots_dict = _resolve_section_screenshots_from_paths(ss_paths, section_id)
    if section_id == "existing_datacenters":
        from app.services.datacenter_map_images import enrich_existing_datacenters_section

        section_data = enrich_existing_datacenters_section(section_data)
    return {"data": section_data, "screenshot_url": screenshot_url, "screenshots": screenshots_dict}


async def _migrate_report_to_chunks(project_id: str, job_id: str, data: dict):
    """Background task: split a legacy full report.json into per-section chunk files."""
    try:
        sections = data.get("sections") or {}
        screenshots = data.get("screenshots") or {}

        for sec_id, sec_value in sections.items():
            sec_bytes = json.dumps(sec_value, default=str).encode("utf-8")
            storage_service.upload_report_section(project_id, job_id, sec_id, sec_bytes)

        manifest = {
            "project_id": data.get("project_id", project_id),
            "project_type": data.get("project_type"),
            "sections_available": list(sections.keys()),
            "screenshots": screenshots,
        }
        manifest_bytes = json.dumps(manifest, default=str).encode("utf-8")
        storage_service.upload_report_manifest(project_id, job_id, manifest_bytes)
        logger.info(f"Lazy migration completed for job {job_id}: {len(sections)} chunks")
    except Exception as e:
        logger.error(f"Lazy migration failed for job {job_id}: {e}")


@router.get("/jobs/{job_id}/report")
async def get_job_report(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Fetch report JSON for a completed job. Verifies access and returns JSON from Firebase Storage.
    """
    import uuid
    from app.models.report_job import ReportJob
    from sqlalchemy import select

    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")

    stmt = select(ReportJob).where(ReportJob.id == job_uuid)
    result = db.execute(stmt)
    job = result.scalar_one_or_none()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    # Allow the job owner OR any user the project is shared with (shared projects).
    if str(job.user_id) != str(current_user.userId):
        from app.services.storage_access import user_can_access_project
        if not await user_can_access_project(current_user, job.project_id):
            raise HTTPException(status_code=403, detail="Access denied")
    if job.status not in js.VIEWABLE:
        raise HTTPException(status_code=400, detail="Report not ready yet")
    if not job.report_json_path:
        raise HTTPException(status_code=404, detail="Report data not found")

    try:
        file_bytes = storage_service.get_file_by_path(job.report_json_path)
        data = json.loads(file_bytes.decode("utf-8"))

        # If report_json_path points to manifest.json (new flow), assemble full report
        if "sections_available" in data and "sections" not in data:
            project_id = job.project_id
            assembled_sections = {}
            for sec_id in data.get("sections_available", []):
                sec_path = f"projects/{project_id}/reports/{job_id}/sections/{sec_id}.json"
                try:
                    sec_bytes = storage_service.get_file_by_path(sec_path)
                    assembled_sections[sec_id] = json.loads(sec_bytes.decode("utf-8"))
                except Exception:
                    pass
            data = {
                "project_id": project_id,
                "project_type": data.get("project_type", "solar"),
                "sections": assembled_sections,
                "screenshots": data.get("screenshots", {}),
            }

        # Enrich screenshot paths with signed URLs so client can display images
        screenshots = data.get("screenshots") or {}
        if screenshots and isinstance(screenshots, dict):
            enriched = {}
            for sec_id, val in screenshots.items():
                if isinstance(val, str) and val.startswith("projects/"):
                    url = storage_service.get_signed_url(val, expiration_seconds=REPORT_VIEW_URL_SECONDS)
                    enriched[sec_id] = url or val
                else:
                    enriched[sec_id] = val
            data["screenshots"] = enriched
        return data
    except Exception as e:
        logger.error(f"Error fetching report JSON: {e}")
        raise HTTPException(status_code=500, detail="Failed to load report")


@router.post("/export")
async def create_export_job(
    request: ReportExportRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Create an async export job for PDF or DOCX. Job is enqueued to Redis for worker pickup.
    """
    import uuid
    from app.models.report_job import ReportJob
    from app.models.report_export_job import ReportExportJob
    from app.services.job_queue_service import enqueue_export_job

    try:
        job_uuid = uuid.UUID(request.job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid job ID")

    from sqlalchemy import select
    stmt = select(ReportJob).where(ReportJob.id == job_uuid)
    result = db.execute(stmt)
    report_job = result.scalar_one_or_none()
    if not report_job:
        raise HTTPException(status_code=404, detail="Report job not found")
    # Allow the job owner OR any user the project is shared with (shared projects).
    if str(report_job.user_id) != str(current_user.userId):
        from app.services.storage_access import user_can_access_project
        if not await user_can_access_project(current_user, report_job.project_id):
            raise HTTPException(status_code=403, detail="Access denied")
    if report_job.status not in js.VIEWABLE:
        raise HTTPException(status_code=400, detail="Report not ready yet. Wait for report generation to complete.")
    if not report_job.report_json_path:
        raise HTTPException(status_code=400, detail="Report data not found")

    fmt = request.format.lower()
    if fmt not in ("pdf", "docx"):
        raise HTTPException(status_code=400, detail="Format must be pdf or docx")

    export_job = ReportExportJob(
        report_job_id=job_uuid,
        format=fmt,
        status="queued",
    )
    db.add(export_job)
    db.commit()
    db.refresh(export_job)

    # Persist the cover-page logo so the (separate-process) export worker can use it.
    if request.company_logo:
        try:
            storage_service.upload_export_logo(
                report_job.project_id,
                str(report_job.id),
                str(export_job.id),
                request.company_logo,
            )
        except Exception as logo_err:
            logger.warning(f"Failed to persist export logo for job {export_job.id}: {logo_err}")

    if not enqueue_export_job(str(export_job.id)):
        logger.error(f"Failed to enqueue export job {export_job.id}")
        from app.services import report_job_service as job_service

        job_service.mark_export(export_job.id, status=js.FAILED, error_message="The export queue is unavailable")
        raise HTTPException(status_code=503, detail="The export queue is unavailable right now. Please try again.")

    return {
        "export_job_id": str(export_job.id),
        "status": "queued",
        "message": f"Export started ({fmt.upper()})",
    }


@router.get("/export/{export_job_id}/status/stream")
async def stream_export_job_status(
    export_job_id: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """SSE stream for export job status."""
    import uuid
    import asyncio
    from app.models.report_export_job import ReportExportJob
    from app.models.report_job import ReportJob
    from fastapi.responses import StreamingResponse

    try:
        exp_uuid = uuid.UUID(export_job_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid export job ID")

    from sqlalchemy import select as sa_select
    from app.services.storage_access import user_can_access_project

    async def event_generator():
        # Resolve access once (owner or shared collaborator) before polling.
        access_checked = False
        access_allowed = False
        for _ in range(300):  # ~5 min max
            # Ensure each poll sees latest worker-committed state, not session cache.
            db.expire_all()
            db.rollback()
            stmt = sa_select(ReportExportJob).where(ReportExportJob.id == exp_uuid)
            result = db.execute(stmt)
            job = result.scalar_one_or_none()
            if not job:
                yield f"data: {json.dumps({'type': 'error', 'message': 'Export job not found'})}\n\n"
                return
            if not access_checked:
                rj_stmt = sa_select(ReportJob).where(ReportJob.id == job.report_job_id)
                rj_result = db.execute(rj_stmt)
                rj = rj_result.scalar_one_or_none()
                if rj is None:
                    access_allowed = True  # no owning job to gate on; preserve prior behavior
                elif str(rj.user_id) == str(current_user.userId):
                    access_allowed = True
                else:
                    access_allowed = await user_can_access_project(current_user, rj.project_id)
                access_checked = True
            if not access_allowed:
                yield f"data: {json.dumps({'type': 'error', 'message': 'Access denied'})}\n\n"
                return

            if job.status == "completed":
                url = None
                if job.file_path:
                    try:
                        issued = _issue_report_download_response(
                            http_request,
                            storage_path=job.file_path,
                            user_id=str(current_user.userId),
                        )
                        url = issued["download_url"]
                    except Exception:
                        pass
                yield f"data: {json.dumps({'type': 'completed', 'status': 'completed', 'file_path': job.file_path, 'download_url': url})}\n\n"
                return
            if job.status == "failed":
                yield f"data: {json.dumps({'type': 'error', 'message': job.error_message or 'Export failed'})}\n\n"
                return

            yield f"data: {json.dumps({'type': 'progress', 'status': job.status, 'message': f'Generating {job.format.upper()}...'})}\n\n"
            await asyncio.sleep(2)

        yield f"data: {json.dumps({'type': 'error', 'message': 'Timeout'})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/generate-report")
async def generate_report(
    request: ReportRequest,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    subscription_info: dict = Depends(check_subscription_or_basic),
    db: Session = Depends(get_db),
):
    """
    Generate a report in PDF on the request.
    """
    from app.services.api_usage_service import record_api_usage, update_api_usage_status
    from app.services.storage_access import require_project_access

    await require_project_access(current_user, request.projectNo)
    # Checked before anything is generated or charged.
    share_emails = await org_share_recipients(current_user, request.shareEmails)

    try:
        # Log API usage at request start
        try:
            # Prefer request header token to be consistent with other endpoints
            user_email = getattr(current_user, "email", None)
            try:
                auth_header = (http_request.headers.get("authorization") if http_request else "") or ""
                if auth_header.lower().startswith("bearer "):
                    token = auth_header.split(" ", 1)[1].strip()
                    decoded = fb_auth.verify_id_token(token, clock_skew_seconds=60)
                    user_email = decoded.get("email") or user_email
            except Exception:
                pass
            log_id = record_api_usage(db, "/api/v1/reports/generate-report", user_email, status="running")
        except Exception:
            pass
        # Get user's organization ID from the users collection
        user_doc = await DatabaseService.get_document('users', current_user.userId)
        if not user_doc:
            raise HTTPException(status_code=404, detail="User not found in database")
            
        org_id = user_doc.get('organizationId')
        if not org_id:
            raise HTTPException(status_code=400, detail="User has no organization")
            
        org_doc = await DatabaseService.get_document('organizations', org_id)
        if not org_doc:
            raise HTTPException(status_code=404, detail="Organization not found")
            
        subscription_id = org_doc.get('subscriptionId')
        if not subscription_id:
            raise HTTPException(status_code=400, detail="Organization has no subscription")
            
        subscription_doc = await DatabaseService.get_document('subscriptions', subscription_id)
        if not subscription_doc:
            raise HTTPException(status_code=404, detail="Subscription not found")
        
        plan_type = subscription_doc.get('planType', 'basic')
        
        # Check payment/credit requirements based on plan type
        from app.services.wallet_service import wallet_service
        from app.services.transaction_service import transaction_service
        from app.models.wallet import TransactionType, TransactionStatus
        from app.models.subscription import PlanType
        
        if plan_type == PlanType.BASIC or plan_type == 'basic':
            # Basic plan: Check if there's a completed payment for this report
            # Check for completed transaction for this project (check both reportId and projectNo fields)
            existing_transactions_by_reportId = await DatabaseService.query_documents(
                'transactions',
                [
                    ('organizationId', '==', org_id),
                    ('type', '==', 'report_purchase'),
                    ('reportId', '==', request.projectNo),
                    ('status', '==', 'completed')
                ]
            )
            
            # Also check by projectNo field (in case it was stored differently)
            existing_transactions_by_projectNo = await DatabaseService.query_documents(
                'transactions',
                [
                    ('organizationId', '==', org_id),
                    ('type', '==', 'report_purchase'),
                    ('projectNo', '==', request.projectNo),
                    ('status', '==', 'completed')
                ]
            )
            
            existing_transactions = existing_transactions_by_reportId + existing_transactions_by_projectNo
            
            if not existing_transactions:
                # No payment found - require payment
                from fastapi.responses import JSONResponse
                return JSONResponse(
                    status_code=402,
                    content={
                        "requires_payment": True,
                        "amount": 999,
                        "message": "Basic plan requires $999 payment per report. Please complete payment before generating the report.",
                        "projectNo": request.projectNo,
                        "projectName": request.projectName,
                        "plan_type": "basic"
                    }
                )
        else:
            # Premium or Enterprise: credits are deducted when report is generated via /full-report-data/stream.
            # Download (this endpoint) is allowed only if report already exists (stream was run).
            existing_reports = await DatabaseService.query_documents(
                'reports',
                [
                    ('projectNo', '==', request.projectNo),
                    ('organizationId', '==', org_id)
                ]
            )
            if not existing_reports:
                from fastapi.responses import JSONResponse
                return JSONResponse(
                    status_code=402,
                    content={
                        "requires_payment": True,
                        "message": "Open the report first to generate it (credits are used when you open the report). Then you can download the PDF or DOCX.",
                        "projectNo": request.projectNo,
                        "projectName": request.projectName,
                        "plan_type": plan_type
                    }
                )
            
        # Check report limits (for Basic plan, total_reports is 0, so this check is bypassed)
        used_reports = subscription_doc.get('usedReportLimit', 0)
        total_reports = subscription_doc.get('totalReportLimit', 0)
        
        # Only check limit if total_reports > 0 (Premium/Enterprise plans)
        if total_reports > 0 and used_reports >= total_reports:
            raise HTTPException(status_code=400, detail="Report limit exceeded")

        # Generate the report
        if request.format == ReportFormat.PDF:
            report_bytes = create_pdf_report(request)
            media_type = "application/pdf"
            filename = f"{request.projectNo}_report.pdf"

        elif request.format == ReportFormat.DOCX:
            report_bytes = create_word_report(request)
            media_type   = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            filename     = f"{request.projectNo}_report.docx"
        
        # Generate consistent filename and upload the report to Firebase Storage
        filename = f"{request.projectNo}_report.{request.format.lower()}"
        stored_filename = storage_service.upload_file(
            report_bytes,
            filename,
            media_type,
            user_id=current_user.userId,
            organization_id=org_id or "",
        )
        
        # Check if a report already exists for this project
        existing_reports = await DatabaseService.query_documents(
            'reports',
            [('projectNo', '==', request.projectNo), ('organizationId', '==', org_id)]
        )
        # Lets the admin reports list filter and label by (hybrid) project type.
        report_type_fields = (
            {'projectType': request.projectType, 'projectComponents': request.projectComponents or []}
            if request.projectType else {}
        )
        
        if existing_reports:
            # Update existing report
            existing_report = existing_reports[0]
            report_id = existing_report['id']
            
            # Update report metadata with file info and counts
            report_metadata = {
                'filename': stored_filename,
                'projectName': request.projectName,
                'format': request.format,
                'createdBy': current_user.userId,
                'userEmail': current_user.email,
                'organizationId': org_id,
                'lastFileGeneratedAt': firestore.SERVER_TIMESTAMP,
                'fileGenerationCount': existing_report.get('fileGenerationCount', 0) + 1,
                'status': 'completed',
                **report_type_fields,
            }
            await DatabaseService.update_document('reports', report_id, report_metadata)
        else:
            # Create new report document
            report_metadata = {
                'projectNo': request.projectNo,
                'projectName': request.projectName,
                'filename': stored_filename,
                'format': request.format,
                'createdBy': current_user.userId,
                'userEmail': current_user.email,
                'organizationId': org_id,
                'createdAt': firestore.SERVER_TIMESTAMP,
                'dataGenerationCount': 0,
                'lastDataGeneratedAt': None,
                'fileGenerationCount': 1,
                'lastFileGeneratedAt': firestore.SERVER_TIMESTAMP,
                'status': 'completed',
                **report_type_fields,
            }
            await DatabaseService.create_document('reports', report_metadata)
        
        # Increment the used report count using DatabaseService
        await DatabaseService.update_document('subscriptions', subscription_id, {
            'usedReportLimit': used_reports + 1,
            'updatedAt': firestore.SERVER_TIMESTAMP
        })
        
        disposition = f'attachment; filename="{stored_filename}"'
        issued = _issue_report_download_response(
            http_request,
            storage_path=f"reports/{stored_filename}",
            user_id=str(current_user.userId),
            disposition=disposition,
        )
        
        # Handle email sharing
        emails_to_send = [current_user.email]
        if share_emails:
            # Send to the organization members checked above
            emails_to_send.extend(share_emails)
        else:
            # Send to user's email address only
            emails_to_send = [current_user.email]
        
        # Send emails in background (don't wait for completion)
        asyncio.create_task(send_shared_report_emails(
            emails_to_send,
            request.shareMessage,
            request.projectName,
            request.projectNo,
            stored_filename,
            current_user.email,
            "https://epsa.app",
        ))
        
        result = {
            "message": "Report generated successfully",
            "download_url": issued["download_url"],
            "expires_at": issued["expires_at"],
            "filename": stored_filename,
            "emails_sent": True
        }
        try:
            if 'log_id' in locals() and log_id:
                update_api_usage_status(db, log_id, "success")
        except Exception:
            pass
        return result
        
    except Exception as e:
        logger.error(f"Error generating report: {str(e)}")
        try:
            if 'log_id' in locals() and log_id:
                update_api_usage_status(db, log_id, "failed")
        except Exception:
            pass
        raise HTTPException(status_code=500, detail=f"Error generating report: {str(e)}")

@router.post("/generate-screenshots-pdf")
async def generate_screenshots_pdf(
    request: Dict[str, Any],
    current_user: User = Depends(get_current_user)
):
    """
    Generate a PDF with parcel screenshots.
    """
    try:
        import io
        import os
        import tempfile
        from reportlab.lib.pagesizes import letter
        from reportlab.lib.units import inch
        from reportlab.platypus import SimpleDocTemplate, PageBreak, Spacer, Image
        from reportlab.pdfgen import canvas
        from reportlab.lib import colors
        from reportlab.lib.colors import HexColor
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.platypus import Paragraph
        from reportlab.lib.enums import TA_CENTER, TA_LEFT
        # Register fonts for cover page - use the full font registration from pdf_styles
        from .pdf.pdf_styles import register_fonts
        from .pdf.pdf_utils import decode_and_save_image
        from .pdf.pdf_constants import TARGET_WIDTH, TARGET_HEIGHT
        register_fonts()
        
        from app.utils.display_name_validation import (
            PROJECT_NAME_API_MAX_LEN,
            validate_filename_safe_display_name,
        )

        raw_pn = request.get("projectName")
        if raw_pn is None:
            project_name = "Untitled Project"
        else:
            ok, err, project_name = validate_filename_safe_display_name(
                str(raw_pn),
                max_length=PROJECT_NAME_API_MAX_LEN,
                field_label="Project name",
                allow_empty=False,
            )
            if not ok:
                raise HTTPException(status_code=400, detail=err)
        parcel_screenshots = request.get('parcelScreenshots', [])
        
        if not parcel_screenshots:
            raise HTTPException(status_code=400, detail="No parcel screenshots provided")
        
        buffer = io.BytesIO()
        
        class ScreenshotsDocTemplate(SimpleDocTemplate):
            def __init__(self, filename, **kwargs):
                super().__init__(filename, **kwargs)
                self.logo_path = os.path.join('app', 'static', 'images', 'EPSA-logo-black.png')
            
            def _header_footer(self, canvas_obj, doc):
                """Draw header and footer on all pages."""
                canvas_obj.saveState()
                
                # Header with EPSA logo
                if os.path.exists(self.logo_path):
                    canvas_obj.drawImage(
                        self.logo_path,
                        doc.pagesize[0] - 2*inch,
                        doc.pagesize[1] - 1*inch,
                        width=1.5*inch,
                        height=0.5*inch,
                        mask='auto',
                        preserveAspectRatio=True
                    )
                
                # Footer with page number
                footer_text = f"Page | {doc.page}"
                canvas_obj.setFont("Helvetica", 8)
                footer_width = canvas_obj.stringWidth(footer_text, "Helvetica", 8)
                canvas_obj.drawString(
                    doc.pagesize[0] - footer_width - 0.5*inch,
                    0.5*inch,
                    footer_text
                )
                
                canvas_obj.restoreState()
            
            def afterPage(self):
                """Draw header/footer on all pages."""
                self._header_footer(self.canv, self)
                super().afterPage()
        
        doc = ScreenshotsDocTemplate(
            buffer,
            pagesize=letter,
            leftMargin=0.75*inch,   # Match PAGE_LAYOUT constants for consistent content width
            rightMargin=0.75*inch,  # Match PAGE_LAYOUT constants for consistent content width
            topMargin=1.5*inch,
            bottomMargin=1*inch,
        )
        
        # Create styles
        styles = getSampleStyleSheet()
        title_style = ParagraphStyle(
            'CustomTitle',
            parent=styles['Heading1'],
            fontSize=18,
            textColor=colors.HexColor('#1a1a1a'),
            spaceAfter=12,
            alignment=TA_LEFT
        )
        
        story = []
        temp_files = []
        
        for idx, parcel in enumerate(parcel_screenshots, 1):
            if idx > 1:
                story.append(PageBreak())
            
            owner = parcel.get('owner', 'Unknown Owner')
            acres = parcel.get('acres', '-')
            apn_pin = parcel.get('apn_pin', '-')
            address = parcel.get('address', '-')
            
            story.append(Paragraph(f"Parcel {idx}", title_style))
            story.append(Spacer(1, 0.1*inch))
            
            info_text = f"<b>Owner:</b> {owner}<br/>"
            info_text += f"<b>Acres:</b> {acres} | <b>APN/PIN:</b> {apn_pin}<br/>"
            info_text += f"<b>Address:</b> {address}"
            
            story.append(Paragraph(info_text, styles['Normal']))
            story.append(Spacer(1, 0.2*inch))
            
            screenshot_data = parcel.get('screenshot', '')
            if screenshot_data and len(screenshot_data) > 0:
                try:
                    img_stream = decode_and_save_image(screenshot_data)
                    if img_stream:
                        img_stream.seek(0)
                        stream_content = img_stream.read()
                        
                        if len(stream_content) > 0:
                            temp_file = tempfile.NamedTemporaryFile(delete=False, suffix='.png', mode='wb')
                            temp_file.write(stream_content)
                            temp_file.flush()
                            temp_file.close()
                            temp_files.append(temp_file.name)
                            
                            page_width = letter[0] - 1.5*inch
                            scale_factor = page_width / TARGET_WIDTH
                            scaled_height = TARGET_HEIGHT * scale_factor
                            
                            img = Image(temp_file.name, width=page_width, height=scaled_height)
                            story.append(img)
                        else:
                            story.append(Paragraph(f"<i>Screenshot {idx} - Empty data</i>", styles['Normal']))
                    else:
                        story.append(Paragraph(f"<i>Screenshot {idx} - Decode failed</i>", styles['Normal']))
                except Exception as e:
                    logger.error(f"Error processing screenshot {idx}: {str(e)}", exc_info=True)
                    story.append(Paragraph(f"<i>Error loading screenshot: {str(e)}</i>", styles['Normal']))
            else:
                story.append(Paragraph(f"<i>Screenshot not available for this parcel</i>", styles['Normal']))
        
        doc.build(story)
        
        for temp_file_path in temp_files:
            try:
                if os.path.exists(temp_file_path):
                    os.unlink(temp_file_path)
            except Exception:
                pass
        
        # Get PDF bytes
        pdf_bytes = buffer.getvalue()
        buffer.close()
        
        # Return PDF as response
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                'Content-Disposition': f'attachment; filename="{project_name.replace(" ", "_")}-Screenshots.pdf"'
            }
        )
        
    except Exception as e:
        logger.error(f"Error generating screenshots PDF: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error generating screenshots PDF: {str(e)}")

@router.get("/download-report/{filename}")
async def download_report(
    filename: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Legacy reports/{filename} download — requires auth; returns a single-use 5-minute link.
    """
    import re

    if not re.fullmatch(r"[\w.\-]+", filename):
        raise HTTPException(status_code=400, detail="Invalid filename")

    if not await can_read_legacy_report_file(current_user, filename):
        raise HTTPException(status_code=403, detail="Access denied")

    path = f"reports/{filename}"
    if not storage_service.file_exists(path):
        raise HTTPException(status_code=404, detail="Report not found")

    return _issue_report_download_response(
        http_request,
        storage_path=path,
        user_id=str(current_user.userId),
        disposition=f'attachment; filename="{filename}"',
    )

