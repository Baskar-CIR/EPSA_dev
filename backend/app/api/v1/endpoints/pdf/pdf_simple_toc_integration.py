"""
Simple TOC Integration with ReportLab's SimpleDocTemplate

This module provides a clean, working solution for generating PDFs with:
- Cover page with background image and blue overlay
- Table of Contents with clickable internal links  
- List of Figures with clickable internal links
- List of Tables with clickable internal links
- Automatic page numbering and bookmark registration
"""

import logging
from typing import Dict, Any, List

from app.services.project_types import project_types
from datetime import datetime
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak, PageBreakIfNotEmpty, Flowable, Table, TableStyle
from reportlab.platypus.tableofcontents import TableOfContents
from reportlab.lib.pagesizes import letter
from reportlab.lib.units import inch
from reportlab.lib import colors
from reportlab.lib.colors import HexColor

try:
    from .pdf_base_processor import keep_headings_with_next, keep_subsection_headings_with_content
except ImportError:
    from pdf_base_processor import keep_headings_with_next, keep_subsection_headings_with_content

# Handle both relative and absolute imports
try:
    from .pdf_numbering_manager import DocumentStateManager
    from .pdf_executive_summary_processor import ExecutiveSummaryProcessor
    from .pdf_county_sentiment_processor import CountySentimentProcessor
    from .pdf_site_access_processor import SiteAccessProcessor
    from .pdf_quality_of_life_processor import QualityOfLifeProcessor
    from .pdf_feasibility_matrix_processor import FeasibilityMatrixProcessor
    from .pdf_land_ownership_processor import LandOwnershipProcessor
    from .pdf_solar_resource_processor import SolarResourceProcessor
    from .pdf_meteorology_processor import MeteorologicalProcessor
    from .pdf_constraint_map_processor import ConstraintMapProcessor
    from .pdf_battery_sizing_processor import BatterySizingProcessor
    from .pdf_pv_system_processor import PVSystemProcessor
    from .pdf_energy_yield_processor import EnergyYieldProcessor
    from .pdf_electrical_infrastructure_processor import ElectricalInfrastructureProcessor
    from .pdf_power_plants_processor import PowerPlantsProcessor
    from .pdf_gas_pipelines_processor import GasPipelinesProcessor
    from .pdf_waterbodies_processor import WaterBodiesProcessor
    from .pdf_water_wells_processor import WaterWellsProcessor
    from .pdf_fiber_optics_processor import FiberOpticsProcessor
    from .pdf_existing_datacenters_processor import ExistingDatacentersProcessor
    from .pdf_environmental_processor import EnvironmentalProcessor
    from .pdf_topography_processor import TopographyProcessor
    from .pdf_soil_survey_processor import SoilSurveyProcessor
    from .pdf_permitting_processor import PermittingProcessor
    from .pdf_zoning_processor import ZoningProcessor
    from .pdf_financial_incentives_processor import FinancialIncentivesProcessor
    from .pdf_hurricane_processor import HurricaneProcessor
    from .pdf_aviation_processor import AviationProcessor
    from .pdf_references_processor import ReferencesProcessor
    from .pdf_observations_recommendations_processor import ObservationsRecommendationsProcessor
    from .pdf_iso_procedure_timeline_processor import ISOProcedureTimelineProcessor
    from .pdf_models import ReportRequest
    from .pdf_styles import create_pdf_styles
    from .pdf_protected_species_processor import ProtectedSpeciesProcessor
    from .pdf_bess_technology_overview_processor import BessTechnologyOverviewProcessor
except ImportError:
    from pdf_numbering_manager import DocumentStateManager
    from pdf_executive_summary_processor import ExecutiveSummaryProcessor
    from pdf_county_sentiment_processor import CountySentimentProcessor
    from pdf_site_access_processor import SiteAccessProcessor
    from pdf_quality_of_life_processor import QualityOfLifeProcessor
    from pdf_feasibility_matrix_processor import FeasibilityMatrixProcessor
    from pdf_land_ownership_processor import LandOwnershipProcessor
    from pdf_solar_resource_processor import SolarResourceProcessor
    from pdf_meteorology_processor import MeteorologicalProcessor
    from pdf_constraint_map_processor import ConstraintMapProcessor
    from pdf_battery_sizing_processor import BatterySizingProcessor
    from pdf_pv_system_processor import PVSystemProcessor
    from pdf_energy_yield_processor import EnergyYieldProcessor
    from pdf_electrical_infrastructure_processor import ElectricalInfrastructureProcessor
    from pdf_power_plants_processor import PowerPlantsProcessor
    from pdf_gas_pipelines_processor import GasPipelinesProcessor
    from pdf_waterbodies_processor import WaterBodiesProcessor
    from pdf_water_wells_processor import WaterWellsProcessor
    from pdf_fiber_optics_processor import FiberOpticsProcessor
    from pdf_existing_datacenters_processor import ExistingDatacentersProcessor
    from pdf_environmental_processor import EnvironmentalProcessor
    from pdf_topography_processor import TopographyProcessor
    from pdf_soil_survey_processor import SoilSurveyProcessor
    from pdf_permitting_processor import PermittingProcessor
    from pdf_zoning_processor import ZoningProcessor
    from pdf_financial_incentives_processor import FinancialIncentivesProcessor
    from pdf_hurricane_processor import HurricaneProcessor
    from pdf_aviation_processor import AviationProcessor
    from pdf_references_processor import ReferencesProcessor
    from pdf_observations_recommendations_processor import ObservationsRecommendationsProcessor
    from pdf_iso_procedure_timeline_processor import ISOProcedureTimelineProcessor
    from pdf_models import ReportRequest
    from pdf_styles import create_pdf_styles
    from pdf_protected_species_processor import ProtectedSpeciesProcessor
    from pdf_bess_technology_overview_processor import BessTechnologyOverviewProcessor

logger = logging.getLogger(__name__)

_DATACENTER_SECTION_MARKERS = {
    "existing_datacenters",
    "fiber_optics",
    "waterbodies",
    "nearby_water_body",
    "water_wells",
}


_SOLAR_ONLY_SECTIONS = {"system_design_equipment", "energy_yield_analysis"}
_BESS_ONLY_SECTIONS = {"battery_sizing"}


def _hybrid_section_applies(section_key: str, types: List[str]) -> bool:
    """A hybrid keeps a technology-specific section when it includes that technology."""
    if section_key in _SOLAR_ONLY_SECTIONS:
        return "solar" in types
    if section_key in _BESS_ONLY_SECTIONS:
        return "bess" in types
    return True


def _normalize_section_key(name: str) -> str:
    return (name or "").lower().replace(" ", "_").replace("-", "_")


def _resolve_pdf_project_type(request) -> str:
    """Use request.projectType, but treat a datacenter payload as datacenter."""
    raw = (getattr(request, "projectType", None) or "").lower().strip()
    if raw in {"na", "n/a", "none", "null"}:
        raw = ""
    section_names = {
        _normalize_section_key(getattr(section, "sectionName", "") or "")
        for section in (getattr(request, "sections", None) or [])
    }
    if section_names & _DATACENTER_SECTION_MARKERS:
        return "datacenter"
    if raw in {"solar", "bess", "datacenter"}:
        return raw
    return raw


from reportlab.lib.units import inch
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.lib.pagesizes import letter
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import os

def register_fonts():
    """Register custom fonts for use in the PDF."""
    try:
        # Register AvenirNext font
        font_path = os.path.join('app', 'static', 'fonts', 'AvenirNextLTPro-Regular.ttf')
        pdfmetrics.registerFont(TTFont('AvenirNext-Roman', font_path))
    except Exception as e:
        logger.warning(f"Could not register custom font: {e}")
        logger.warning("Falling back to Helvetica")

class CompleteTOCDocTemplate(SimpleDocTemplate):
    """
    Enhanced SimpleDocTemplate that supports automatic TOC, LOF, and LOT generation
    with proper internal linking and bookmark registration, plus custom cover page.
    """
    
    def __init__(self, filename, **kwargs):
        super().__init__(filename, **kwargs)
        self.toc_sections = None
        self.toc_figures = None
        self.toc_tables = None
        self.request_data = None  # Store request for cover page
        self.metadata = kwargs.get('metadata', {})
        
        # Load EPSA logo for header
        self.logo_path = os.path.join('app', 'static', 'images', 'EPSA-logo-black.png')
        
    def _header_footer(self, canvas, doc):
        # Skip header/footer for first page (cover page)
        if doc.page == 1:
            return
            
        canvas.saveState()
        
        # Header with EPSA logo
        if os.path.exists(self.logo_path):
            # Add logo to the right side of header
            canvas.drawImage(self.logo_path, 
                           doc.pagesize[0] - 2*inch, # Right margin
                           doc.pagesize[1] - 1*inch, # Top margin
                           width=1.5*inch,  # Logo width
                           height=0.5*inch,  # Logo height
                           mask='auto',
                           preserveAspectRatio=True)
        
        # Footer with page number on the right side
        footer_text = f"Page | {doc.page}"
        
        # Try to use AvenirNext font, fall back to Helvetica if not available
        try:
            font_name = "AvenirNext-Roman"
            footer_width = stringWidth(footer_text, font_name, 8)
            canvas.setFont(font_name, 8)
        except:
            font_name = "Helvetica"
            footer_width = stringWidth(footer_text, font_name, 8)
            canvas.setFont(font_name, 8)
        
        # Position the page number on the right side with margin
        x = doc.pagesize[0] - footer_width - inch  # 1 inch margin from right
        canvas.drawString(x, 0.5*inch, footer_text)
        
        canvas.restoreState()
        
    def set_metadata(self, metadata):
        """Set document metadata including filename and author."""
        self.metadata = metadata
        
    def beforeDocument(self):
        """Set document metadata before building the document."""
        super().beforeDocument()
        
        # Set document metadata
        if self.metadata:
            # Set title (filename)
            if 'filename' in self.metadata:
                self.canv.setTitle(self.metadata['filename'])
            
            # Set author
            if 'author' in self.metadata:
                self.canv.setAuthor(self.metadata['author'])
            
            # Set subject if available
            if 'subject' in self.metadata:
                self.canv.setSubject(self.metadata['subject'])
            
            # Set creator
            if 'creator' in self.metadata:
                self.canv.setCreator(self.metadata['creator'])
            else:
                self.canv.setCreator('EPSA Report Generator')
            
            # Set producer
            if 'producer' in self.metadata:
                self.canv.setProducer(self.metadata['producer'])
            else:
                self.canv.setProducer('EPSA Backend')
        
    def register_tocs(self, toc_sections, toc_figures, toc_tables):
        """Register the three TableOfContents objects for section, figure, and table routing."""
        self.toc_sections = toc_sections
        self.toc_figures = toc_figures
        self.toc_tables = toc_tables
    
    def set_request_data(self, request_data):
        """Store request data for cover page generation."""
        self.request_data = request_data
    
    def afterFlowable(self, flowable):
        """
        Enhanced afterFlowable that registers bookmarks and routes TOC entries correctly.
        
        This method is called after each flowable is processed and handles:
        - Canvas-level bookmark registration for PDF navigation
        - Routing TOC entries to the correct TableOfContents object
        - Preventing duplicate registrations
        """
        if hasattr(flowable, '_bookmark_key') and hasattr(flowable, '_bookmark_type'):
            key = flowable._bookmark_key
            bookmark_type = flowable._bookmark_type
            
            # Extract clean text from the flowable
            import re
            text = re.sub(r'<[^>]+>', '', str(flowable.text))
            
            # Register canvas bookmark for PDF navigation
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(text, key, level=0)
            
            # Route to appropriate TOC based on type - register all section titles
            if bookmark_type == 'section' and self.toc_sections:
                # Register all section titles that start with 'section_'
                if 'section_' in key:
                    if hasattr(self.toc_sections, 'notify'):
                        self.toc_sections.notify('TOCEntry', (0, text, self.page, key))
                    # logger.info(f"Section registered: {text} -> page {self.page}")
                    
            elif bookmark_type == 'figure' and self.toc_figures:
                # Only register actual figure captions
                if 'figure_' in key and 'Figure' in text:
                    if hasattr(self.toc_figures, 'notify'):
                        self.toc_figures.notify('TOCEntry', (0, text, self.page, key))
                    
            elif bookmark_type == 'table' and self.toc_tables:
                # Only register actual table captions
                if 'table_' in key and 'Table' in text:
                    if hasattr(self.toc_tables, 'notify'):
                        self.toc_tables.notify('TOCEntry', (0, text, self.page, key))
                    
            elif bookmark_type == 'subsection' and self.toc_sections:
                # Register subsections in the main TOC with indentation
                if 'subsection_' in key:
                    if hasattr(self.toc_sections, 'notify'):
                        # Use level 1 for subsection indentation in TOC
                        self.toc_sections.notify('TOCEntry', (1, text, self.page, key))
        
        # Call parent
        super().afterFlowable(flowable)
    
    def afterPage(self):
        """Custom page handling - draw cover page on first page and header/footer on other pages."""
        if self.page == 1 and self.request_data:
            self.draw_cover_page()
        else:
            self._header_footer(self.canv, self)
        super().afterPage()
    
    def draw_cover_page(self):
        """Draw the original cover page using the exact implementation from reports.py."""
        # Use the modular cover page processor that exactly matches reports.py
        from .pdf_cover_page_processor import create_cover_page
        create_cover_page(self.canv, None, self.request_data)

def create_cover_page(request: ReportRequest, styles: Dict[str, Any]) -> list:
    """
    Create a simple cover page placeholder.
    
    The actual cover page is drawn by the document template's draw_cover_page method.
    This just adds a page break to ensure the cover page is separate.
    """
    return [PageBreak()]

def create_copyright_page(styles: Dict[str, Any]) -> list:
    """
    Create copyright and disclaimer page content.
    
    This page contains the copyright notice and disclaimer text that must
    appear immediately after the List of Tables (LOT).
    """
    content = []
    
    # Add copyright section title
    content.append(Paragraph("COPYRIGHT INFORMATION", styles['SectionTitle']))
    content.append(Spacer(1, 0.3*inch))
    
    # Copyright text
    copyright_text = ("All copyright in this document and related works is solely and exclusively owned by Solar Industry Resources, LLC (\"CIR\" "
                     "or \"Cleantech Industry Resources\"). This content may not be reproduced, in whole or in part, in any material form (including "
                     "photocopying or storing it in any medium by electronic means, whether transiently or incidentally to some other use of this "
                     "document), modified, or in any manner communicated to any third party without the prior written approval of Solar Industry "
                     "Resources, LLC.")
    
    content.append(Paragraph(copyright_text, styles['DefinitionParagraph']))
    content.append(Spacer(1, 0.4*inch))
    
    # Add disclaimer section title
    content.append(Paragraph("Disclaimer:", styles['SubsectionTitle']))
    content.append(Spacer(1, 0.2*inch))
    
    # Disclaimer text
    disclaimer_text = ("This report has been prepared by Solar Industry Resources (\"CIR\") for informational purposes only. The information "
                      "contained herein is preliminary and based on data and insights obtained from third-party sources, which are believed to "
                      "be reliable. However, CIR does not guarantee the accuracy, completeness, or reliability of the information provided in this "
                      "report. CIR expressly disclaims any liability for errors, omissions, or inaccuracies in the content of this report. Any use or "
                      "reliance on the information contained in this report is solely at the customer's risk. CIR shall not be held responsible for any "
                      "direct, indirect, incidental, or consequential damages arising out of the use of this report or the information contained "
                      "herein.")
    
    content.append(Paragraph(disclaimer_text, styles['DefinitionParagraph']))
    
    return content

def create_complete_toc_report(request: ReportRequest) -> bytes:
    """
    Create a complete PDF report with cover page, TOC, LOF, LOT, and content.
    
    This function orchestrates the entire PDF generation process using the
    simplified SimpleDocTemplate approach for reliable TOC functionality.
    """
    import io
    
    # Initialize components
    state_manager = DocumentStateManager()
    styles = create_pdf_styles()
    
    # Register custom fonts
    register_fonts()
    
    # Create document with custom header/footer
    buffer = io.BytesIO()
    doc = CompleteTOCDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=0.75*inch,   # Match PAGE_LAYOUT constants for consistent content width
        rightMargin=0.75*inch,  # Match PAGE_LAYOUT constants for consistent content width
        topMargin=1.5*inch,     # Extra margin for header
        bottomMargin=1*inch,    # Extra margin for footer  # Extra margin for footer
    )
    
    # Set metadata for the document
    metadata = {
        'filename': f"{request.projectName.replace(' ', '_')}_Report.pdf",
        'author': 'EPSA Platform',
        'subject': f'Project Report: {request.projectName}',
        'creator': 'EPSA Platform',
        'producer': 'EPSA Platform'
    }
    doc.set_metadata(metadata)
    
    # Set request data for cover page
    doc.set_request_data(request)
    
    # Story to hold all content
    story = []
    
    # Add cover page placeholder
    logger.info("Adding cover page...")
    cover_elements = create_cover_page(request, styles)
    story.extend(cover_elements)
    
    # Create the three separate TableOfContents objects
    # Each with specific styling for its content type
    toc_sections = TableOfContents()
    toc_sections.levelStyles = [
        styles['TOCHeading1'],  # For section entries (level 0)
        styles['TOCHeading2'],  # For subsection entries (level 1)
    ]
    
    # Add dots to TOC entries
    toc_sections.dotsMinLevel = 0  # Add dots starting from level 0 (main sections)
    toc_sections.tableStyle = TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
    ])
    
    toc_figures = TableOfContents()
    toc_figures.levelStyles = [
        styles['LOFEntry'],  # For figure entries
    ]
    toc_figures.dotsMinLevel = 0  # Add dots to figure entries
    
    toc_tables = TableOfContents()
    toc_tables.levelStyles = [
        styles['LOTEntry'],  # For table entries
    ]
    toc_tables.dotsMinLevel = 0  # Add dots to table entries
    
    # Register TOCs with the document template
    doc.register_tocs(toc_sections, toc_figures, toc_tables)
    
    # Add Table of Contents section
    story.append(Paragraph("Table of Contents", styles['SectionTitle']))
    story.append(Spacer(1, 0.2*inch))
    story.append(toc_sections)
    story.append(PageBreak())
    
    # Add List of Figures section
    story.append(Paragraph("List of Figures", styles['SectionTitle']))
    story.append(Spacer(1, 0.2*inch))
    story.append(toc_figures)
    story.append(PageBreak())
    
    # Add List of Tables section
    story.append(Paragraph("List of Tables", styles['SectionTitle']))
    story.append(Spacer(1, 0.2*inch))
    story.append(toc_tables)
    story.append(PageBreak())
    
    # Add Copyright and Disclaimer page immediately after LOT
    logger.info("Adding copyright and disclaimer page...")
    copyright_content = create_copyright_page(styles)
    story.extend(copyright_content)
    story.append(PageBreak())
    
    # Process sections
    logger.info(f"Processing {len(request.sections)} sections...")
    project_type = _resolve_pdf_project_type(request)
    emitted_section = False

    for section in request.sections:
        original_section_name = section.sectionName
        section_name = section.sectionName.lower().replace(' ', '_').replace('-', '_')

        # Project-type specific section applicability filter
        # Normalize common identifiers
        solar_only = {'system_design_equipment', 'energy_yield_analysis'}
        bess_only = {'battery_sizing'}
        datacenter_only = {
            'existing_datacenters',
            'waterbodies',
            'nearby_water_body',
            'water_wells',
            'fiber_optics',
        }

        # Hybrid projects keep every section that belongs to one of their technologies.
        hybrid_types = project_types(project_type, getattr(request, 'projectComponents', None))
        if len(hybrid_types) > 1:
            if not _hybrid_section_applies(section_name, hybrid_types):
                logger.info(f"Skipping section '{original_section_name}' for hybrid {hybrid_types}")
                continue
        # Skip based on project type. Datacenter sections already in the request
        # are kept even if projectType was missing or defaulted to solar.
        elif project_type == 'bess' and (section_name in solar_only or section_name in datacenter_only):
            logger.info(f"Skipping section '{original_section_name}' for BESS project type")
            continue
        elif project_type == 'datacenter' and (section_name in solar_only or section_name in bess_only):
            logger.info(f"Skipping section '{original_section_name}' for Datacenter project type")
            continue
        elif project_type in ('', 'solar') and section_name in bess_only:
            logger.info(f"Skipping section '{original_section_name}' for Solar project type")
            continue
        if project_type in ('', 'solar') and section_name in datacenter_only:
            logger.info(
                "Keeping datacenter section '%s' despite projectType=%s",
                original_section_name,
                project_type or "solar",
            )
        
        # Add page break before each section that follows real content.
        while story and isinstance(story[-1], Spacer):
            story.pop()
        if emitted_section:
            story.append(PageBreakIfNotEmpty())
        story_len_before = len(story)
        
        # Check for Executive Summary
        if any(keyword in section_name for keyword in ['executive', 'summary']):
            if section.executiveSummaryData:
                processor = ExecutiveSummaryProcessor(state_manager, styles)
                content = processor.process_section(section, getattr(request, 'aiInsights', None))
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("Executive Summary - No data available", styles['SectionTitle']))
        
        # Check for County Sentiment Analysis - match exact name from legacy
        elif section.sectionName == "county-sentiment-analysis" or any(keyword in section_name for keyword in ['county', 'sentiment']):
            if section.countySentimentData or (section.multiCountySentimentData and section.multiCountySentimentData.counties):
                # logger.info("Processing County Sentiment Analysis section...")
                processor = CountySentimentProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"County Sentiment section processed - added {len(content)} flowables")
            else:
                logger.warning("County Sentiment Analysis section found but no data provided")
                story.append(Paragraph("County Sentiment Analysis - No data available", styles['SectionTitle']))

        elif section.sectionName == "technology-overview" or section_name == "technology_overview":
            processor = BessTechnologyOverviewProcessor(state_manager, styles)
            story.extend(keep_subsection_headings_with_content(processor.process_section(section)))

        elif section.sectionName == "feasibility-matrix" or section_name == "feasibility_matrix":
            if section.feasibilityMatrixData:
                processor = FeasibilityMatrixProcessor(state_manager, styles)
                story.extend(keep_subsection_headings_with_content(processor.process_section(section)))
            else:
                logger.warning("Feasibility matrix section found but no data provided")

        elif section.sectionName == "quality-of-life" or section_name == "quality_of_life":
            if section.qualityOfLifeData:
                processor = QualityOfLifeProcessor(state_manager, styles)
                story.extend(keep_subsection_headings_with_content(processor.process_section(section)))
            else:
                logger.warning("Quality of Life section found but no data provided")

        # Check for Site Access - match exact name from legacy
        elif section.sectionName == "site-access" or any(keyword in section_name for keyword in ['site', 'access']):
            logger.info(f"Site access section detected: '{original_section_name}' -> checking data...")
            if section.siteAccessData:
                # logger.info("Processing Site Access section...")
                processor = SiteAccessProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Site Access section processed - added {len(content)} flowables")
            else:
                logger.warning("Site Access section found but no data provided")
                story.append(Paragraph("Site Access - No data available", styles['SectionTitle']))
        
        # Check for Land & Ownership Details - match exact name from legacy
        elif section.sectionName == "ownership-title" or any(keyword in section_name for keyword in ['ownership', 'land']):
            logger.info(f"Land & Ownership section detected: '{original_section_name}' -> checking data...")
            if section.parcelData:
                # logger.info("Processing Land & Ownership Details section...")
                processor = LandOwnershipProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Land & Ownership section processed - added {len(content)} flowables")
            else:
                logger.warning("Land & Ownership Details section found but no data provided")
                story.append(Paragraph("Land & Ownership Details - No data available", styles['SectionTitle']))
        
        # Check for Solar Resource Assessment - match exact name from legacy
        elif section.sectionName == "solar-resource" or any(keyword in section_name for keyword in ['solar', 'resource']):
            logger.info(f"Solar Resource section detected: '{original_section_name}' -> checking data...")
            if section.solarResourceData:
                # logger.info("Processing Solar Resource Assessment section...")
                processor = SolarResourceProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Solar Resource section processed - added {len(content)} flowables")
            else:
                logger.warning("Solar Resource Assessment section found but no data provided")
                story.append(Paragraph("Solar Resource Assessment - No data available", styles['SectionTitle']))
        
        # Check for Meteorology Assessment - match exact name from legacy
        elif section.sectionName == "meteorology-assessment" or any(keyword in section_name for keyword in ['meteorology', 'weather']):
            logger.info(f"Meteorology Assessment section detected: '{original_section_name}' -> checking data...")
            if section.meteorologyData:
                # logger.info("Processing Meteorology Assessment section...")
                processor = MeteorologicalProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Meteorology Assessment section processed - added {len(content)} flowables")
            else:
                logger.warning("Meteorology Assessment section found but no data provided")
                story.append(Paragraph("Meteorology Assessment - No data available", styles['SectionTitle']))
        
        # Check for Constraint Map Analysis - match exact name from legacy
        elif section.sectionName == "constraint-map-analysis" or any(keyword in section_name for keyword in ['constraint', 'map']):
            logger.info(f"Constraint Map Analysis section detected: '{original_section_name}' -> checking data...")
            if section.constraintMapData:
                #logger.info("Processing Constraint Map Analysis section...")
                processor = ConstraintMapProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Constraint Map Analysis section processed - added {len(content)} flowables")
            else:
                logger.warning("Constraint Map Analysis section found but no data provided")
                story.append(Paragraph("Constraint Map Analysis - No data available", styles['SectionTitle']))
        
        # Check for PV System Design - match exact name from legacy
        elif section.sectionName == "system-design-equipment" or any(keyword in section_name for keyword in ['system', 'design', 'equipment', 'pv']):
            logger.info(f"PV System Design section detected: '{original_section_name}' -> checking data...")
            if section.pvSystemData:
                # logger.info("Processing PV System Design and Equipment section...")
                processor = PVSystemProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"PV System Design section processed - added {len(content)} flowables")
            else:
                logger.warning("PV System Design section found but no data provided")
                story.append(Paragraph("PV System Design and Equipment - No data available", styles['SectionTitle']))
        
        # Check for Topography Analysis - match exact name from legacy (MOVED UP to avoid conflicts)
        elif section.sectionName == "topography-analysis" or (section_name == "topography_analysis"):
            logger.info(f"Topography Analysis section detected: '{original_section_name}' -> checking data...")
            if section.topographyData:
                # logger.info("Processing Topography Analysis section...")
                processor = TopographyProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Topography Analysis section processed - added {len(content)} flowables")
            else:
                logger.warning("Topography Analysis section found but no data provided")
                story.append(Paragraph("Topography Analysis - No data available", styles['SectionTitle']))
        
        # Check for Energy Yield Analysis - match exact name from legacy (FIXED: more specific matching)
        elif section.sectionName == "energy-yield-analysis" or (section_name == "energy_yield_analysis") or (all(keyword in section_name for keyword in ['energy', 'yield']) and not 'topography' in section_name):
            logger.info(f"Energy Yield Analysis section detected: '{original_section_name}' -> checking data...")
            if section.energyYieldData:
                # logger.info("Processing Energy Yield Analysis section...")
                processor = EnergyYieldProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Energy Yield Analysis section processed - added {len(content)} flowables")
            else:
                logger.warning("Energy Yield Analysis section found but no data provided")
                story.append(Paragraph("Energy Yield Analysis - No data available", styles['SectionTitle']))
        
        elif section.sectionName == "battery-sizing" or (section_name == "battery_sizing"):
            logger.info(f"Battery Sizing section detected: '{original_section_name}' -> checking data...")
            if getattr(section, 'batterySizingData', None) or getattr(section, 'screenshot', None):
                processor = BatterySizingProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                logger.warning("Battery Sizing section found but no data provided")
                story.append(Paragraph("Battery Sizing - No data available", styles['SectionTitle']))
        
        # Check for Electrical Infrastructure - match exact name from legacy
        elif section.sectionName == "power-plants" or (section_name == "power_plants"):
            if getattr(section, 'powerPlantsData', None):
                processor = PowerPlantsProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("Nearby Power Plants - No data available", styles['SectionTitle']))
        
        elif section.sectionName == "gas-pipelines" or (section_name == "gas_pipelines"):
            if getattr(section, 'gasPipelinesData', None):
                processor = GasPipelinesProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("Nearby Gas Pipelines - No data available", styles['SectionTitle']))

        elif section.sectionName == "nearby-water-body" or (section_name == "waterbodies"):
            if getattr(section, 'waterbodiesData', None):
                processor = WaterBodiesProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("Nearby Water Body - No data available", styles['SectionTitle']))

        elif section.sectionName == "water-wells" or section_name == "water_wells":
            if getattr(section, 'waterWellsData', None):
                processor = WaterWellsProcessor(state_manager, styles)
                story.extend(keep_subsection_headings_with_content(processor.process_section(section)))
            else:
                logger.warning("Water Wells section found but no data provided")

        elif section.sectionName == "fiber-optics" or (section_name == "fiber_optics"):
            if getattr(section, 'fiberOpticsData', None):
                processor = FiberOpticsProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("Fiber Optics - No data available", styles['SectionTitle']))

        elif section.sectionName == "existing-datacenters" or (section_name == "existing_datacenters"):
            if getattr(section, 'existingDatacentersData', None):
                processor = ExistingDatacentersProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("Existing Datacenters - No data available", styles['SectionTitle']))

        elif section.sectionName == "electrical-infrastructure" or any(keyword in section_name for keyword in ['electrical', 'infrastructure']):
            logger.info(f"Electrical Infrastructure section detected: '{original_section_name}' -> checking data...")
            if section.electricalInfrastructureData:
                # logger.info("Processing Electrical Infrastructure section...")
                processor = ElectricalInfrastructureProcessor(state_manager, styles)
                content = processor.process_section(section, request=request)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Electrical Infrastructure section processed - added {len(content)} flowables")
            else:
                logger.warning("Electrical Infrastructure section found but no data provided")
                story.append(Paragraph("Electrical Infrastructure - No data available", styles['SectionTitle']))
        
        # ISO Procedure and Timeline (non-datacenter projects; included upstream)
        elif section.sectionName == "iso-procedure-timeline" or (section_name == "iso_procedure_timeline"):
            if getattr(section, 'isoProcedureTimelineData', None):
                processor = ISOProcedureTimelineProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                story.append(Paragraph("ISO Procedure and Timeline - No data available", styles['SectionTitle']))
        
        # Check for Environmental Due Diligence - match exact name from legacy
        elif section.sectionName == "environmental-due-diligence" or any(keyword in section_name for keyword in ['environmental', 'due', 'diligence']):
            logger.info(f"Environmental Due Diligence section detected: '{original_section_name}' -> checking data...")
            if section.subsections:
                # logger.info("Processing Environmental Due Diligence section...")
                processor = EnvironmentalProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
                # logger.info(f"Environmental Due Diligence section processed - added {len(content)} flowables")
            else:
                logger.warning("Environmental Due Diligence section found but no subsections provided")
                story.append(Paragraph("Environmental Due Diligence - No data available", styles['SectionTitle']))
        
        # Check for Soil Survey - match exact name from legacy (handles both soilSurveyData and subsections)
        elif section.sectionName == "soil-survey" or (section_name == "soil_survey"):
            if section.soilSurveyData or section.subsections:
                processor = SoilSurveyProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                logger.warning("Soil Survey section found but no data provided")
                story.append(Paragraph("Soil Survey - No data available", styles['SectionTitle']))
        
        # Check for Permitting
        elif section.sectionName == "permitting" or (section_name == "permitting"):
            # Use explicit None check: {} is falsy but we still want static intro + empty tables when payload exists.
            if getattr(section, "permittingData", None) is not None:
                processor = PermittingProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                logger.warning("Permitting section found but no data provided")

        # Check for Zoning - match exact name from legacy
        elif section.sectionName == "zoning" or (section_name == "zoning"):
            # Zoning section always processes (has static description even without data)
            processor = ZoningProcessor(state_manager, styles)
            content = processor.process_section(section)
            story.extend(keep_subsection_headings_with_content(content))
        
        # Check for Financial Incentives - match exact name from legacy
        elif section.sectionName == "financial-incentives" or (section_name == "financial_incentives"):
            # Financial Incentives section always processes (has static content even without data)
            processor = FinancialIncentivesProcessor(state_manager, styles)
            content = processor.process_section(section)
            story.extend(keep_subsection_headings_with_content(content))
        
        # Check for Hurricane - match exact name from legacy
        elif section.sectionName == "hurricanes" or (section_name == "hurricanes"):
            # Hurricane section always processes (has static content even without data)
            processor = HurricaneProcessor(state_manager, styles)
            content = processor.process_section(section)
            story.extend(keep_subsection_headings_with_content(content))
        
        # Check for Aviation and Communication Compliance - match exact name
        elif section.sectionName == "aviation-communication-compliance" or any(keyword in section_name for keyword in ['aviation', 'communication', 'compliance']):
            logger.info(f"Aviation and Communication Compliance section detected: '{original_section_name}' -> checking data...")
            if section.subsections:
                processor = AviationProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                logger.warning("Aviation and Communication Compliance section found but no subsections provided")
                story.append(Paragraph("Aviation and Communication Compliance - No data available", styles['SectionTitle']))
        
        # Check for Protected Species Analysis - match exact name from legacy
        elif section.sectionName == "protected-species-analysis" or (section_name == "protected_species_analysis"):
            logger.info(f"Protected Species Analysis section detected: '{original_section_name}' -> checking data...")
            
            # Check for table data or summary data
            has_table_data = section.protectedSpeciesTableData is not None and len(section.protectedSpeciesTableData) > 0
            has_summary_data = section.protectedSpeciesData is not None or section.environmentalData is not None
            
            if has_table_data or has_summary_data:
                processor = ProtectedSpeciesProcessor(state_manager, styles)
                content = processor.process_section(section)
                story.extend(keep_subsection_headings_with_content(content))
            else:
                logger.warning("Protected Species Analysis section found but no data provided")
                story.append(Paragraph("Protected Species Analysis - No data available", styles['SectionTitle']))

        while story and isinstance(story[-1], Spacer):
            story.pop()
        if len(story) > story_len_before:
            emitted_section = True
        elif emitted_section and story and isinstance(story[-1], PageBreakIfNotEmpty):
            story.pop()

    # Add Observations and Recommendations before References
    logger.info("Adding Observations and Recommendations section...")
    while story and isinstance(story[-1], Spacer):
        story.pop()
    story.append(PageBreakIfNotEmpty())
    obs_processor = ObservationsRecommendationsProcessor(state_manager, styles)
    obs_content = obs_processor.process_section(request)
    story.extend(obs_content)
    logger.info(f"Observations and Recommendations section added - {len(obs_content)} flowables")

    # Add References section at the very end (always included, after Observations)
    logger.info("Adding References section...")
    story.append(PageBreakIfNotEmpty())
    references_processor = ReferencesProcessor(state_manager, styles)
    references_content = references_processor.process_section()
    story.extend(references_content)
    logger.info(f"References section added - {len(references_content)} flowables")
    
    # Build the PDF with multiple passes for cross-references
    logger.info("Building PDF with automatic TOC/LOF/LOT...")
    story = keep_headings_with_next(story)
    doc.multiBuild(story)
    
    # Get the PDF bytes
    pdf_bytes = buffer.getvalue()
    buffer.close()
    
    logger.info(f"PDF generated successfully with {len(story)} elements")
    logger.info(f"Document summary: {state_manager.get_summary()}")
    
    return pdf_bytes 
