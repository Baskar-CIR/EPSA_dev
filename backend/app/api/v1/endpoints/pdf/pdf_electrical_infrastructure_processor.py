"""
Electrical Infrastructure PDF processor that replicates exact logic from reports.py
"""

import html
import io
import logging
import re
from typing import List, Dict, Any, Optional
from reportlab.lib.pagesizes import letter
from reportlab.lib.units import inch
from reportlab.platypus import Flowable, KeepTogether, Paragraph, Spacer, Table, TableStyle, Image, PageBreakIfNotEmpty, CondPageBreak
from reportlab.lib import colors
from reportlab.lib.colors import HexColor
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT
from xml.sax.saxutils import escape

# Handle both relative and absolute imports
try:
    from .pdf_base_processor import BasePDFProcessor
    from .pdf_models import Section
    from .pdf_numbering_manager import DocumentStateManager
    from .pdf_constants import TARGET_WIDTH, TARGET_HEIGHT
    from .pdf_interconnection_figures import STEPS_PER_FIGURE, process_flow_drawing, review_levels_drawing
except ImportError:
    from pdf_base_processor import BasePDFProcessor
    from pdf_models import Section
    from pdf_numbering_manager import DocumentStateManager
    from pdf_constants import TARGET_WIDTH, TARGET_HEIGHT
    from pdf_interconnection_figures import STEPS_PER_FIGURE, process_flow_drawing, review_levels_drawing

logger = logging.getLogger(__name__)

def format_value(value):
    """Format numeric values with proper formatting"""
    if value is None or value == -999999:
        return "-"
    try:
        return f"{float(value):,.0f}"
    except (ValueError, TypeError):
        return str(value) if value else "-"


def _interconnection_capacity_mw(iq: Dict[str, Any]) -> float:
    """PDF model uses capacity_mw; API/DB often exposes mw_capacity."""
    v = iq.get("capacity_mw")
    if v is None or v == "":
        v = iq.get("mw_capacity")
    try:
        return float(v) if v not in (None, "") else 0.0
    except (TypeError, ValueError):
        return 0.0


def _interconnection_service_type(iq: Dict[str, Any]) -> str:
    v = iq.get("service_type")
    if v is not None and str(v).strip():
        return str(v).strip()
    for alt in ("iso_service_type", "project_service", "svc_type", "service", "queue_service_type"):
        a = iq.get(alt)
        if a is not None and str(a).strip():
            return str(a).strip()
    return "-"


# Section order follows the DDR "Interconnection Procedure" layout.
_PROCEDURE_SECTIONS = (
    ("Small Generator and Large Generator Interconnection Framework", ("small_generator_interconnection_framework",)),
    ("Qualification for Application", ("qualification_for_application",)),
    ("Application and Fees", ("application_and_fees",)),
    ("Pre-Application, Online Application and Documentation",
     ("pre_application_report", "online_application_and_documentation")),
)
_LEVEL_FEE = re.compile(r"^(Level [^:;]+): (\$[^;]+)$")
_LINK = re.compile(r"^(?:\d+\.\s*)?(.+?), (https?://\S+?)\.?$")


def _pdf_text(value) -> str:
    """Database text made safe for a reportlab Paragraph; empty values read "Not stated"."""
    text = "" if value is None else str(value).strip()
    if not text:
        return "Not stated"
    return html.escape(text, quote=False).replace("\r\n", "\n").replace("\n", "<br/>")


def _key_id(procedure: dict) -> str:
    """The operator ID, safe for figure and table keys: the contents pages put these into link markup unescaped."""
    return re.sub(r"[^A-Za-z0-9_]", "_", str(procedure.get("operator_id") or "operator"))


def _capitalise(value) -> str:
    """First letter upper-case, leaving units ("kVA"), e-mail addresses and links as written."""
    text = str(value or "").strip()
    first = text.split(" ", 1)[0]
    if text[:1].islower() and first == first.lower() and "@" not in first and "://" not in first:
        return text[0].upper() + text[1:]
    return text


class ElectricalInfrastructureProcessor(BasePDFProcessor):
    def __init__(self, state_manager: DocumentStateManager, styles: dict):
        super().__init__(state_manager, styles)
        self.subsection_counter = 0
        
        # Create subsection style (blue, non-bold)
        self.subsection_style = ParagraphStyle(
            'SubsectionTitle',
            parent=self.styles.get('RecommendationsTitle', self.styles['Normal']),
            fontName='AvenirNext-Roman',  # Not bold (explicitly non-bold)
            fontSize=12,
            leading=14,
            textColor=HexColor('#0099CC'),  # Same blue color as main headers
            spaceAfter=6,
            spaceBefore=12
        )
        
        # Define common table styles matching soil survey tables (EXACT from reports.py)
        self.header_style = ParagraphStyle(
            'HeaderStyle',
            parent=self.styles['Normal'],
            fontSize=10.5,
            leading=12,
            fontName='AvenirNext-Bold',
            alignment=TA_CENTER,
            textColor=colors.white
        )
        
        self.data_style = ParagraphStyle(
            'DataStyle',
            parent=self.styles['Normal'],
            fontName='AvenirNext-Roman',
            fontSize=9,
            leading=11,
            alignment=TA_LEFT
        )
        
        self.value_style = ParagraphStyle(
            'ValueStyle',
            parent=self.styles['Normal'],
            fontName='AvenirNext-Roman',
            fontSize=9,
            leading=11,
            alignment=TA_RIGHT
        )

    def get_section_name(self) -> str:
        return "electrical-infrastructure"

    def get_section_title(self) -> str:
        return "Electrical Infrastructure"
    
    def add_numbered_subsection(self, title: str) -> str:
        """Add a numbered subsection (e.g., 10.1, 10.2, etc.)"""
        self.subsection_counter += 1
        section_number = self.state_manager.sections[self.get_section_name()].number
        subsection_number = f"{section_number}.{self.subsection_counter}"
        numbered_title = f"{subsection_number} {title}"
        
        # Register subsection in TOC/LOF/LOT system (same pattern as meteorology processor)
        from .pdf_numbering_manager import NumberedItem
        bookmark_id = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
        
        subsection_item = NumberedItem(
            number=subsection_number,
            title=title,
            section_context=self.get_section_name(),
            bookmark_id=bookmark_id
        )
        
        # Add to the state manager's tracking
        self.state_manager.all_items.append(subsection_item)
        self.state_manager.bookmarks[bookmark_id] = subsection_item
        
        return numbered_title

    def process_section(self, section: Section) -> List[Flowable]:
        """Process electrical infrastructure section with EXACT reports.py logic"""
        logger.info("=== ELECTRICAL INFRASTRUCTURE PROCESSOR - EXACT LEGACY LOGIC ===")
        
        if not section.electricalInfrastructureData:
            logger.warning("No electrical infrastructure data found")
            return []
        
        electrical_data = section.electricalInfrastructureData
        
        infra_content = []
        
        # Add numbered section title (using state manager)
        section_title = self.add_section_title()
        section_title._bookmark_key = f"section_{self.get_section_name()}"
        section_title._bookmark_type = "section"
        infra_content.append(section_title)
        
        # Add main electrical infrastructure summary (EXACT from reports.py)
        infra_summary = ("This section provides a comprehensive analysis of electrical infrastructure within the project area, "
                        "including service territories, distribution lines, transmission lines, and substations. Understanding "
                        "the existing electrical infrastructure is critical for determining interconnection requirements, "
                        "utility coordination, and project feasibility.")
        infra_content.append(Paragraph(infra_summary, self.styles['DefinitionParagraph']))
        infra_content.append(Spacer(1, 0.2*inch))
        
        # Always include all subsections, even when there are no features.
        # The subsection processors will render summaries and skip tables when appropriate.
        infra_content.extend(self._process_service_territories(section, electrical_data))
        infra_content.extend(self._process_interconnection_queue(section, electrical_data))
        infra_content.extend(self._process_electricity_price(section, electrical_data))
        infra_content.extend(self._process_distribution_lines(section, electrical_data))
        infra_content.extend(self._process_interconnection_procedure(section, electrical_data))
        infra_content.extend(self._process_transmission_lines(section, electrical_data))
        infra_content.extend(self._process_substations(section, electrical_data))
        
        logger.info(f"=== ELECTRICAL INFRASTRUCTURE COMPLETED - {len(infra_content)} content items ===")
        # Allow the section to naturally paginate; avoid forcing entire section on one page
        return infra_content
    
    def _process_service_territories(self, section: Section, electrical_data) -> List[Flowable]:
        """Process Service Territories subsection with EXACT reports.py logic"""
        st_content = []
        territories = getattr(electrical_data, "service_territories", None) or []
        
        # 10.1 Service Territories (numbered subsection)
        subsection_title = self.add_numbered_subsection("Service Territories")
        subsection_idx = self.subsection_counter
        subsection_paragraph = Paragraph(subsection_title, self.subsection_style)
        subsection_paragraph._bookmark_key = f"subsection_{self.get_section_name()}_{subsection_idx}"
        subsection_paragraph._bookmark_type = "subsection"
        st_content.append(subsection_paragraph)
        
        # Service Territories Summary (EXACT from reports.py)
        if territories:
            identified = f"Analysis identified <b>{len(territories)}</b> service territor{'y' if len(territories) == 1 else 'ies'} covering the project area."
        else:
            identified = "Analysis identified <b>no</b> service territories covering the project area."
        st_summary = ("Service territories represent the geographic areas served by electric utilities. These boundaries define "
                     "which utility company provides electric service to customers within specific regions. Understanding service "
                     "territory coverage is essential for determining interconnection requirements, utility coordination, and "
                     f"regulatory compliance. {identified}")
        st_content.append(Paragraph(st_summary, self.styles['DefinitionParagraph']))
        st_content.append(Spacer(1, 0.15*inch))
        
        # Service Territory Screenshot (EXACT from reports.py)
        if section.serviceTerritoriesScreenshot:
            img_stream = self.decode_and_save_image(section.serviceTerritoriesScreenshot)
            page_width = letter[0] - 1.5*inch
            scale_factor = page_width / TARGET_WIDTH
            scaled_height = TARGET_HEIGHT * scale_factor
            
            img = Image(img_stream, width=page_width, height=scaled_height)
            st_content.append(img)
            
            # Add figure caption and register in LOF
            figure_number = self.state_manager.add_figure("service_territories_map", "Service Territories Map", self.get_section_name())
            caption = f"{figure_number}: Service Territories Map"
            figure_caption = Paragraph(caption, self.styles['FigureCaption'])
            figure_caption._bookmark_key = "figure_service_territories_map"
            figure_caption._bookmark_type = "figure"
            st_content.append(figure_caption)
            st_content.append(Spacer(1, 0.15*inch))

            
        
        # Service Territories Table - Optimized columns (removed Regulated, Address, Website)
        if not territories:
            return st_content

        service_headers = [Paragraph(h, self.header_style) for h in 
                         ["Name", "Holding Company", "Type", "Coverage (%)", "Customers", "Summer Peak (MW)", "Winter Peak (MW)"]]
        service_data = [service_headers]
        
        for territory in territories:
            # Add color indicator in the first column (EXACT from reports.py)
            color_box = f'<font color="{territory.color or "#FF0000"}">●</font>'
            territory_name_with_color = f'{color_box} {territory.service_territory_name or "-"}'
            holding_company = (
                territory.get("holding_company")
                if isinstance(territory, dict)
                else getattr(territory, "holding_company", None)
            )
            if holding_company in (None, "", -999999, "NOT AVAILABLE"):
                holding_company_display = "-"
            else:
                holding_company_display = str(holding_company)
            
            service_data.append([
                Paragraph(territory_name_with_color, self.data_style),
                Paragraph(holding_company_display, self.data_style),
                Paragraph(territory.type or "-", self.data_style),
                Paragraph(f"({territory.coverage_percent:.1f}%)" if territory.coverage_percent and territory.coverage_percent != -999999 else "-", self.value_style),
                Paragraph(f"{territory.customers:,}" if territory.customers and territory.customers != -999999 else "-", self.value_style),
                Paragraph(format_value(territory.summer_peak) if territory.summer_peak != -999999 else "-", self.value_style),
                Paragraph(format_value(territory.winter_peak) if territory.winter_peak != -999999 else "-", self.value_style)
            ])
        
        service_table = Table(service_data, colWidths=[1.5*inch, 1.3*inch, 0.85*inch, 0.85*inch, 0.85*inch, 1.05*inch, 1.05*inch], repeatRows=1)
        service_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
            ('ALIGN', (3, 1), (-1, -1), 'RIGHT'),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
        ]))
        # Add table caption and register in LOT (ABOVE table)
        table_number = self.state_manager.add_table("service_territories", "Service Territories", self.get_section_name())
        caption = f"{table_number}: Service Territories"
        table_caption = Paragraph(caption, self.styles['TableCaption'])
        table_caption._bookmark_key = "table_service_territories"
        table_caption._bookmark_type = "table"
        st_content.append(table_caption)
        st_content.append(Spacer(1, 0.1*inch))
        st_content.append(service_table)

        
        return st_content
    
    def _process_interconnection_procedure(self, section: Section, electrical_data) -> List[Flowable]:
        """Distribution Interconnection Procedure subsection, one block per matched utility."""
        content: List[Flowable] = []
        normal = self.styles['DefinitionParagraph']

        title = self.add_numbered_subsection("Distribution Interconnection Procedure")
        idx = self.subsection_counter
        heading = Paragraph(title, self.subsection_style)
        heading._bookmark_key = f"subsection_{self.get_section_name()}_{idx}"
        heading._bookmark_type = "subsection"
        content.extend([heading, Spacer(1, 0.15 * inch)])

        status = getattr(electrical_data, "interconnection_status", None)
        procedures = getattr(electrical_data, "interconnection_procedures", None)
        if status == "error":
            content.append(Paragraph("Interconnection procedure information could not be loaded for this report.", normal))
            return content
        if status == "not_generated" or procedures is None:
            content.append(Paragraph("Interconnection procedure information was not generated for this report.", normal))
            return content

        source = getattr(electrical_data, "interconnection_source", None)
        if source == "coverage_map":
            content.append(Paragraph(
                "The service territory data has no utility for this site, so the utility was identified from "
                "the coverage map. Confirm it with the utility.", normal))
            content.append(Spacer(1, 0.1 * inch))
        if not procedures:
            content.append(Paragraph(
                "The utility serving this site could not be identified, so no interconnection procedure is shown."
                if source == "unidentified"
                else "No interconnection procedure is on file for the utility serving this site.", normal))
            return content

        if len(procedures) > 1:
            content.append(Paragraph(
                "The site's service territory overlaps more than one utility, so each one's procedure follows. "
                "Confirm which utility applies before relying on it.", normal))
            content.append(Spacer(1, 0.1 * inch))
        for procedure in procedures:
            content.extend(self._procedure_block(procedure))
        return content

    def _procedure_block(self, procedure: dict) -> List[Flowable]:
        normal = self.styles['DefinitionParagraph']
        operator = _pdf_text(procedure.get("operator_name"))
        operator_id = _key_id(procedure)
        heading_style = self.styles['RecommendationsTitle']
        block: List[Flowable] = [
            Paragraph(
                f"Distribution Interconnection Procedure: {operator} ({_pdf_text(procedure.get('state'))})",
                heading_style,
            )
        ]
        block.append(Paragraph(
            f"This section summarizes how {operator} reviews requests to connect generation and storage to its "
            "distribution system: the application steps, who performs each one, review levels, timelines and fees. "
            "The information is taken from the utility's published documents and should be confirmed with the "
            "utility before relying on it.",
            normal,
        ))
        block.extend(self._procedure_figures(procedure))

        for title, keys in _PROCEDURE_SECTIONS:
            room = 2.5 if "application_and_fees" in keys else 1.0  # keeps the fee table with its heading
            block.extend([CondPageBreak(room * inch), Paragraph(title, heading_style)])
            values = [str(procedure.get(key)).strip() for key in keys if str(procedure.get(key) or "").strip()]
            if not values:
                block.append(Paragraph("Not stated", normal))
            for value in values:
                block.extend(self._procedure_text(value, procedure))

        contacts = procedure.get("contacts")
        if contacts is not None:
            block.extend([CondPageBreak(2.0 * inch), Paragraph("Mailing Address and Contacts", heading_style)])
            if not contacts:
                block.append(Paragraph("Not stated", normal))
            else:
                block.extend(self._procedure_table(
                    f"interconnection_contacts_{operator_id}",
                    f"Mailing Address and Contacts, {procedure.get('operator_name')}",
                    ["Contact", "Details"],
                    [[Paragraph(_pdf_text(c.get(k)), self.data_style) for k in ("type", "detail")] for c in contacts],
                    [1.2, 5.3]))

        block.extend([CondPageBreak(1.0 * inch), Paragraph("Summary of Findings", heading_style)])
        findings = [line.strip() for line in str(procedure.get("summary_of_findings") or "").split("\n") if line.strip()]
        block.extend([self._bullet(_pdf_text(_capitalise(f)), f) for f in findings]
                     or [Paragraph("Not stated", normal)])
        block.append(Spacer(1, 0.15 * inch))
        return block

    def _procedure_figures(self, procedure: dict) -> List[Flowable]:
        """Swimlane process flow (in parts of ten steps) and the review level chart, each captioned."""
        name = str(procedure.get("operator_name") or "Utility")
        key = _key_id(procedure)
        font, bold = self.data_style.fontName, self.header_style.fontName
        figures = []
        steps = procedure.get("process_flow") or []
        parts = [steps[i:i + STEPS_PER_FIGURE] for i in range(0, len(steps), STEPS_PER_FIGURE)]
        for n, part in enumerate(parts):
            suffix = f" (part {n + 1} of {len(parts)})" if len(parts) > 1 else ""
            drawing = process_flow_drawing(
                part, font, bold, start=n * STEPS_PER_FIGURE)
            figures.append((f"interconnection_flow_{key}_{n + 1}", f"Interconnection process {name}{suffix}", drawing))
        levels = procedure.get("timeline") or []
        chart = review_levels_drawing(levels, font, bold)
        if chart:
            figures.append((f"interconnection_levels_chart_{key}", f"Interconnection review levels {name}", chart))

        content: List[Flowable] = []
        for figure_id, title, drawing in figures:
            number = self.state_manager.add_figure(figure_id, title, self.get_section_name())
            caption = Paragraph(f"{number}: {_pdf_text(title)}", self.styles['FigureCaption'])
            caption._bookmark_key = f"figure_{figure_id}"
            caption._bookmark_type = "figure"
            drawing.hAlign = "CENTER"
            content.extend([Spacer(1, 0.15 * inch), KeepTogether([drawing, caption]), Spacer(1, 0.15 * inch)])
        if levels and not chart:  # no number of days to draw: the levels would otherwise be lost
            keys = ("level", "size_limit", "review_days", "fee")
            content.extend(self._procedure_table(
                f"interconnection_levels_{key}", f"Review Levels and Timelines, {name}",
                ["Level", "Size limit", "Review timeline", "Application fee"],
                [[Paragraph(_pdf_text(level.get(k)), self.data_style) for k in keys] for level in levels],
                [1.3, 2.3, 1.7, 1.4]))
        return content

    def _bullet(self, markup: str, source: str) -> Paragraph:
        """Bullet in the report's list style; text with a long URL is not justified."""
        style = self.styles['RecommendationItem']
        if "://" in source:
            style = ParagraphStyle('ProcedureLinkItem', parent=style, alignment=TA_LEFT)
        return Paragraph(markup, style, bulletText="\u2022")

    def _procedure_text(self, value: str, procedure: dict) -> List[Flowable]:
        """Lines become paragraphs; "Intro: a; b; c" becomes bullets and level fees a table."""
        normal = self.styles['DefinitionParagraph']
        content: List[Flowable] = []
        for line in filter(None, (part.strip() for part in value.split("\n"))):
            fees = [_LEVEL_FEE.match(item.strip()) for item in line.split("; ")]
            if len(fees) > 1 and all(fees):
                content.extend(self._procedure_table(
                    f"interconnection_fees_{_key_id(procedure)}",
                    f"Application Fees, {procedure.get('operator_name')}",
                    ["Review level", "Application fee"],
                    [[Paragraph(_pdf_text(g), self.data_style) for g in m.groups()] for m in fees],
                    [2.0, 4.0]))
                continue
            if all(_LINK.match(item.strip()) for item in line.split("; ")):
                continue  # the utility's list of web links is left out of reports
            intro, colon, rest = line.partition(": ")
            items = rest.split("; ")
            if colon and len(items) > 2:
                content.append(Paragraph(_pdf_text(intro) + ":", normal))
                content.extend(self._bullet(_pdf_text(_capitalise(item)), item) for item in items)
            elif "://" in line:
                content.append(Paragraph(_pdf_text(line), ParagraphStyle('ProcedureLink', parent=normal, alignment=TA_LEFT)))
            else:
                content.append(Paragraph(_pdf_text(line), normal))
        return content

    def _procedure_table(self, key: str, title: str, headers: List[str], rows: list, widths: List[float]) -> List[Flowable]:
        if not rows:
            return [Paragraph(f"<b>{_pdf_text(title)}:</b> Not stated", self.styles['DefinitionParagraph'])]
        data = [[Paragraph(h, self.header_style) for h in headers]] + rows
        table = Table(data, colWidths=[w * inch for w in widths], repeatRows=1)
        table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
        ]))
        number = self.state_manager.add_table(key, title, self.get_section_name())
        caption = Paragraph(f"{number}: {_pdf_text(title)}", self.styles['TableCaption'])
        caption._bookmark_key = f"table_{key}"
        caption._bookmark_type = "table"
        # A short table starts on a new page instead of splitting.
        keep = [CondPageBreak((0.7 + 0.3 * len(rows)) * inch)] if len(rows) <= 8 else []
        return keep + [caption, Spacer(1, 0.1 * inch), table, Spacer(1, 0.15 * inch)]

    def _process_distribution_lines(self, section: Section, electrical_data) -> List[Flowable]:
        """Process Distribution Lines subsection with EXACT reports.py logic"""
        dist_content = []
        dist_lines = getattr(electrical_data, "distribution_lines", None) or []
        
        # 10.2 Distribution Lines within 1 Mile (numbered subsection)
        subsection_title = self.add_numbered_subsection("Distribution Lines within 1 Mile")
        subsection_idx = self.subsection_counter
        subsection_paragraph = Paragraph(subsection_title, self.subsection_style)
        subsection_paragraph._bookmark_key = f"subsection_{self.get_section_name()}_{subsection_idx}"
        subsection_paragraph._bookmark_type = "subsection"
        dist_content.append(subsection_paragraph)
        
        # Helper function to convert line to dict
        def line_to_dict(line):
            """Convert Pydantic model to dict, preserving all extra fields"""
            if isinstance(line, dict):
                return line
            try:
                return line.dict() if hasattr(line, 'dict') else vars(line)
            except Exception:
                return {}
        
        # Helper function to check if value is valid (0 is considered valid)
        def is_valid_value(value):
            """Check if value is valid - None, empty string, and -999999 are invalid, but 0 is valid"""
            if value is None or value == "" or value == -999999:
                return False
            return True
        
        # Helper function to format value (similar to frontend checks)
        def format_field_value(value):
            """Format field value with frontend-style checks - treats 0 as valid"""
            if not is_valid_value(value):
                return "-"
            
            # Try to format as number if it's numeric
            try:
                num_value = float(value)
                # 0 is valid, only exclude -999999
                if num_value == -999999:
                    return "-"
                # Format with 2 decimals like frontend
                return f"{num_value:,.2f}"
            except (ValueError, TypeError):
                # Not a number, return as string
                return str(value) if value is not None else "-"
        
        # Distribution Lines Summary - extract voltage from actual data fields
        valid_voltages = []
        for l in dist_lines:
            line_dict = line_to_dict(l)
            # Check all fields for voltage values
            for key, value in line_dict.items():
                if is_valid_value(value):
                    try:
                        voltage_float = float(value)
                        # For voltage range, only include positive values (0kV doesn't make sense)
                        if voltage_float > 0 and ('voltage' in str(key).lower() or 'volt' in str(key).lower()):
                            valid_voltages.append(voltage_float)
                            break  # Found voltage, move to next line
                    except (ValueError, TypeError):
                        continue
        
        if valid_voltages:
            voltage_range = f"with voltage levels ranging from {min(valid_voltages):.0f}kV to {max(valid_voltages):.0f}kV"
        else:
            voltage_range = ""
        if dist_lines:
            identified = (
                f"Analysis identified <b>{len(dist_lines)}</b> distribution "
                f"line{'s' if len(dist_lines) != 1 else ''} {voltage_range}.".strip()
            )
        else:
            identified = "Analysis identified <b>no</b> distribution lines within 1 mile of the project site."
        dist_summary = ("Distribution lines carry electricity from substations to end customers at medium voltage levels. "
                       "These lines form the backbone of local electricity distribution networks and include important "
                       "characteristics such as hosting capacity for distributed generation. Understanding distribution "
                       f"infrastructure is crucial for project interconnection planning. {identified}")
        dist_content.append(Paragraph(dist_summary, self.styles['DefinitionParagraph']))
        dist_content.append(Spacer(1, 0.15*inch))
        
        # Distribution Screenshot (EXACT from reports.py)
        if section.distributionLinesScreenshot:
            img_stream = self.decode_and_save_image(section.distributionLinesScreenshot)
            page_width = letter[0] - 1.5*inch
            scale_factor = page_width / TARGET_WIDTH
            scaled_height = TARGET_HEIGHT * scale_factor
            
            img = Image(img_stream, width=page_width, height=scaled_height)
            dist_content.append(img)
            
            # Add figure caption and register in LOF
            figure_number = self.state_manager.add_figure("distribution_lines_map", "Distribution Lines Map", self.get_section_name())
            caption = f"{figure_number}: Distribution Lines Map"
            figure_caption = Paragraph(caption, self.styles['FigureCaption'])
            figure_caption._bookmark_key = "figure_distribution_lines_map"
            figure_caption._bookmark_type = "figure"
            dist_content.append(figure_caption)
            dist_content.append(Spacer(1, 0.15*inch))
        
        # Collect field names that have at least one valid value across all rows
        # Only include fields where at least one row has a valid value (0 is considered valid)
        field_validity = {}  # Track if each field has at least one valid value
        excluded_fields = {'distance_from_edge', 'geom_type', 'has_geojson'}
        
        for line in dist_lines:
            line_dict = line_to_dict(line)
            for key, value in line_dict.items():
                if key not in excluded_fields:
                    # Check if this field has a valid value in this row
                    if is_valid_value(value):
                        field_validity[key] = True
        
        # Only include fields that have at least one valid value
        all_field_names = {key for key, has_valid in field_validity.items() if has_valid}
        
        # Sort field names for consistent display
        sorted_field_names = sorted(all_field_names)
        
        # Sort lines by first available field (or owner_name if available)
        def get_sort_key(line):
            line_dict = line_to_dict(line)
            # Try owner_name first, then any first field
            if 'owner_name' in line_dict and is_valid_value(line_dict['owner_name']):
                return str(line_dict['owner_name'])
            for key in sorted(line_dict.keys()):
                val = line_dict.get(key)
                if is_valid_value(val):
                    return str(val)
            return ""
        
        sorted_dist_lines = sorted(
            dist_lines, 
            key=get_sort_key
        )
        
        # Build horizontal table format: Attributes as rows, Distribution Lines as columns
        # Limit to top 10 distribution lines
        lines_to_display = sorted_dist_lines[:10]
        num_columns = len(lines_to_display)
        
        # No data columns or no attribute rows — do not register or render an empty table
        if num_columns == 0 or not sorted_field_names:
            return dist_content
        
        # Add table caption and register in LOT (ABOVE table)
        table_number = self.state_manager.add_table("distribution_lines", "Distribution Lines within 1 Mile", self.get_section_name())
        caption = f"{table_number}: Distribution Lines within 1 Mile"
        table_caption = Paragraph(caption, self.styles['TableCaption'])
        table_caption._bookmark_key = "table_distribution_lines"
        table_caption._bookmark_type = "table"
        dist_content.append(table_caption)
        dist_content.append(Spacer(1, 0.1*inch))
        
        # Build data rows: each attribute gets a row with values from each distribution line
        # No header row - start directly with data
        table_data = []
        
        for field_name in sorted_field_names:
            # Attribute column uses header style for colored background
            row = [Paragraph(str(field_name), self.header_style)]
            
            # Get value for this attribute from each distribution line
            for line in lines_to_display:
                line_dict = line_to_dict(line)
                value = line_dict.get(field_name)
                if is_valid_value(value):
                    formatted_value = format_field_value(value)
                    row.append(Paragraph(str(formatted_value), self.value_style))
                else:
                    row.append(Paragraph("-", self.value_style))
            
            table_data.append(row)
        
        # Calculate column widths dynamically
        available_width = letter[0] - 2.25 * inch
        attr_col_width = available_width * 0.25  # Attribute column takes 25% of width
        value_col_width = (available_width - attr_col_width) / num_columns if num_columns > 0 else available_width * 0.75
        
        col_widths = [attr_col_width] + [value_col_width] * num_columns
        
        # Create horizontal table without header row
        dist_table = Table(table_data, colWidths=col_widths, repeatRows=0)
        dist_table.setStyle(TableStyle([
            # Style the attribute column (first column) with blue background
            ('BACKGROUND', (0, 0), (0, -1), HexColor('#0F9ED5')),
            ('TEXTCOLOR', (0, 0), (0, -1), colors.white),
            ('FONTNAME', (0, 0), (0, -1), 'AvenirNext-Bold'),
            ('ALIGN', (0, 0), (0, -1), 'LEFT'),  # Attribute column left-aligned
            ('ALIGN', (1, 0), (-1, -1), 'LEFT'),  # Value columns left-aligned
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
        ]))
        
        dist_content.append(dist_table)
        # No trailing Spacer before the next subsection (avoids orphan gap / blank sheet with PageBreakIfNotEmpty).
        return dist_content

    def _process_interconnection_queue(self, section: Section, electrical_data) -> List[Flowable]:
        """Process Interconnection Queue subsection."""
        content: List[Flowable] = []

        # Interconnection Queue (numbered)
        title = self.add_numbered_subsection("Interconnection Queue")
        subsection_idx = self.subsection_counter
        p = Paragraph(title, self.subsection_style)
        p._bookmark_key = f"subsection_{self.get_section_name()}_{subsection_idx}"
        p._bookmark_type = "subsection"
        content.append(p)
        content.append(Spacer(1, 0.15*inch))

        queue = electrical_data.interconnection_queue or []
        count = len(queue)
        total_capacity = sum(_interconnection_capacity_mw(item) for item in queue if isinstance(item, dict))
        if count > 0:
            inter_summary = (
                f"In the service territory, there {'is' if count == 1 else 'are'} "
                f"<b>{count}</b> interconnection request{'s' if count != 1 else ''} "
                f"totaling <b>{total_capacity:.2f}</b> MW. The interconnection queue is the "
                "ordered registry of projects awaiting approval to connect to the "
                "transmission network."
            )
        else:
            inter_summary = (
                "<b>No</b> interconnection requests were found in the service territory. "
                "The interconnection queue is the ordered registry of projects awaiting "
                "approval to connect to the transmission network."
            )
        content.append(Paragraph(inter_summary, self.styles["DefinitionParagraph"]))
        content.append(Spacer(1, 0.15 * inch))

        headers = [
            "Application ID",
            "POI Name",
            "Status",
            "Transmission Owner",
            "Fuel",
            "Capacity (MW)",
            "ISO Type",
            "Service Type",
        ]

        # Prepare header and data rows with truncation to prevent oversized rows
        header_row = [Paragraph(h, self.header_style) for h in headers]

        def _truncate(text, max_len: int) -> str:
            if text is None or text == "-":
                return "-"
            s = str(text)
            return s if len(s) <= max_len else s[: max_len - 1] + "…"

        trunc_limits = {
            0: 32,  # Application ID
            1: 40,  # POI Name
            2: 24,  # Status
            3: 40,  # Transmission Owner
            4: 14,  # Fuel
            5: 16,  # Capacity (MW)
            6: 16,  # ISO Type
            7: 22,  # Service Type
        }

        data_rows = []
        for iq in queue:
            c0 = _truncate(iq.get('application_id', '-') or "-", trunc_limits[0])
            c1 = _truncate(iq.get('poi_name', '-') or "-", trunc_limits[1])
            c2 = _truncate(iq.get('status', '-') or "-", trunc_limits[2])
            c3 = _truncate(escape(iq.get('transmission_owner', '-') or "-"), trunc_limits[3])
            c4 = _truncate(iq.get('fuel', '-') or "-", trunc_limits[4])
            c5 = format_value(_interconnection_capacity_mw(iq) if isinstance(iq, dict) else 0)
            c6 = _truncate(iq.get('iso_type', '-') or "-", trunc_limits[6])
            c7 = _truncate(
                _interconnection_service_type(iq) if isinstance(iq, dict) else "-",
                trunc_limits[7],
            )

            data_rows.append([
                Paragraph(c0, self.data_style),
                Paragraph(c1, self.data_style),
                Paragraph(c2, self.data_style),
                Paragraph(c3, self.data_style),
                Paragraph(c4, self.data_style),
                Paragraph(c5, self.value_style),
                Paragraph(c6, self.data_style),
                Paragraph(c7, self.data_style),
            ])

        # Calculate available width conservatively to fit within the document frame
        # SimpleDocTemplate defaults to 1" left/right margins; some frames are slightly narrower
        available_width = letter[0] - 2.25 * inch
        col_widths = [
            available_width * 0.144,  # Application ID
            available_width * 0.156,  # POI Name
            available_width * 0.100,  # Status
            available_width * 0.150,  # Transmission Owner
            available_width * 0.089,  # Fuel
            available_width * 0.109,  # Capacity (MW)
            available_width * 0.089,  # ISO Type
            available_width * 0.177,  # Service Type
    ]

        # Base table style applied to each chunk
        base_style = TableStyle([
            ("BACKGROUND",  (0, 0), (-1, 0),       HexColor("#0F9ED5")),
            ("TEXTCOLOR",   (0, 0), (-1, 0),       colors.white),
            ("FONTNAME",    (0, 0), (-1, 0),       "AvenirNext-Bold"),
            ("ALIGN",       (0, 0), (-1, 0),       "CENTER"),
            ("VALIGN",      (0, 0), (-1, -1),      "MIDDLE"),
            ("TOPPADDING",  (0, 0), (-1, -1),      3),
            ("BOTTOMPADDING",(0, 0), (-1, -1),     3),
            ("GRID",        (0, 0), (-1, -1),      0.5, HexColor("#BFBFBF")),
            ("LINEBELOW",   (0, 0), (-1, 0),       1,   HexColor("#BFBFBF")),
            ("WORDWRAP",    (0, 0), (-1, -1),      "CJK"),
        ])

        # Append chunked tables with repeated header (skip if no data rows)
        if data_rows:
            table_num = self.state_manager.add_table(
                "interconnection_queue", "Interconnection Queue", self.get_section_name()
            )
            caption = f"{table_num}: Interconnection Queue"
            caption_para = Paragraph(caption, self.styles["TableCaption"])
            caption_para._bookmark_key = "table_interconnection_queue"
            caption_para._bookmark_type = "table"
            content.append(caption_para)
            content.append(Spacer(1, 0.1 * inch))

            max_rows_per_table = 25
            for start in range(0, len(data_rows), max_rows_per_table):
                chunk = data_rows[start:start + max_rows_per_table]
                table_data_chunk = [header_row] + chunk
                chunk_table = Table(table_data_chunk, colWidths=col_widths, repeatRows=1)
                chunk_table.setStyle(base_style)
                chunk_table.splitByRow = 1
                content.append(chunk_table)
                content.append(Spacer(1, 0.15 * inch))

        return content

    def _process_electricity_price(self, section: Section, electrical_data) -> List[Flowable]:
        """Process Electricity Price subsection (state vs US averages)."""
        content: List[Flowable] = []

        # No data → skip this subsection entirely (no heading, no filler text)
        price = getattr(electrical_data, "electricity_price_data", None)
        if not isinstance(price, dict):
            return content

        title = self.add_numbered_subsection("Average Electricity Price")
        subsection_idx = self.subsection_counter
        p = Paragraph(title, self.subsection_style)
        p._bookmark_key = f"subsection_{self.get_section_name()}_{subsection_idx}"
        p._bookmark_type = "subsection"
        content.append(p)
        content.append(Spacer(1, 0.15 * inch))

        state_label = (price.get("state_description") or price.get("state_code") or "-")
        period = price.get("period") or "-"

        summary = (
            f"This subsection summarizes the latest available average electricity prices for {state_label} "
            f"and the United States (period: {period}). Values are reported by sector."
        )
        content.append(Paragraph(summary, self.styles["DefinitionParagraph"]))
        content.append(Spacer(1, 0.15 * inch))

        def _index_rows(rows: Any) -> Dict[str, Any]:
            if not isinstance(rows, list):
                return {}
            out: Dict[str, Any] = {}
            for r in rows:
                if not isinstance(r, dict):
                    continue
                name = (r.get("sector_name") or "").strip().lower()
                if name:
                    out[name] = r
            return out

        state_map = _index_rows(price.get("state_data"))
        usa_map = _index_rows(price.get("usa_data"))

        def _fmt(v: Any) -> str:
            try:
                if v is None or v == "":
                    return "-"
                return f"{float(v):.2f}"
            except (TypeError, ValueError):
                return "-"

        sectors = ["residential", "commercial", "industrial"]
        headers = [Paragraph(h, self.header_style) for h in ["Sector", f"{state_label}", "United States"]]
        table_data: List[List[Any]] = [headers]
        for sec in sectors:
            table_data.append(
                [
                    Paragraph(sec.capitalize(), self.data_style),
                    Paragraph(_fmt((state_map.get(sec) or {}).get("price")), self.value_style),
                    Paragraph(_fmt((usa_map.get(sec) or {}).get("price")), self.value_style),
                ]
            )

        # Add table caption and register in LOT (ABOVE table)
        table_number = self.state_manager.add_table(
            "electricity_price", "Average Electricity Price", self.get_section_name()
        )
        caption = f"{table_number}: Average Electricity Price"
        caption_para = Paragraph(caption, self.styles["TableCaption"])
        caption_para._bookmark_key = "table_electricity_price"
        caption_para._bookmark_type = "table"
        content.append(caption_para)
        content.append(Spacer(1, 0.1 * inch))

        tbl = Table(table_data, colWidths=[1.6 * inch, 2.0 * inch, 2.0 * inch], repeatRows=1)
        tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), HexColor("#0F9ED5")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "AvenirNext-Bold"),
                    ("ALIGN", (0, 0), (-1, 0), "CENTER"),
                    ("ALIGN", (1, 1), (-1, -1), "RIGHT"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                    ("GRID", (0, 0), (-1, -1), 0.5, HexColor("#BFBFBF")),
                    ("LINEBELOW", (0, 0), (-1, 0), 1, HexColor("#BFBFBF")),
                ]
            )
        )
        content.append(tbl)
        return content

    def _process_transmission_lines(self, section: Section, electrical_data) -> List[Flowable]:
        """Process Transmission Lines subsection with EXACT reports.py logic"""
        trans_content = []
        trans_lines = getattr(electrical_data, "transmission_lines", None) or []
        # New subsection after Distribution (or previous blocks): first flowable on a fresh page
        # is PageBegin + PageBreakIfNotEmpty, which is skipped—no blank page. A Spacer must
        # not appear before this or the break is not skipped.
        trans_content.append(PageBreakIfNotEmpty())
        
        # 10.3 Transmission Lines (numbered subsection)
        subsection_title = self.add_numbered_subsection("Transmission Lines")
        subsection_idx = self.subsection_counter
        subsection_paragraph = Paragraph(subsection_title, self.subsection_style)
        subsection_paragraph._bookmark_key = f"subsection_{self.get_section_name()}_{subsection_idx}"
        subsection_paragraph._bookmark_type = "subsection"
        trans_content.append(subsection_paragraph)
        
        # Transmission Lines Summary (EXACT from reports.py)
        valid_voltages = [l.voltage_kv for l in trans_lines if l.voltage_kv and l.voltage_kv > 0 and l.voltage_kv != -999999]
        if valid_voltages:
            voltage_range = f"{min(valid_voltages):.0f}kV to {max(valid_voltages):.0f}kV"
        else:
            voltage_range = "N/A"
        if trans_lines:
            identified = (
                f"Analysis identified <b>{len(trans_lines)}</b> transmission "
                f"line{'s' if len(trans_lines) != 1 else ''} with voltage levels ranging from {voltage_range}."
            )
        else:
            identified = "Analysis identified <b>no</b> transmission lines within 5 miles of the project site."
        trans_summary = ("Transmission lines transport electricity at high voltages over long distances from power plants "
                        "to distribution substations. These critical infrastructure components operate at voltage levels "
                        "typically above 69kV and form the high-voltage backbone of the electrical grid. Proximity to "
                        f"transmission infrastructure can impact interconnection options and costs. {identified}")
        trans_content.append(Paragraph(trans_summary, self.styles['DefinitionParagraph']))

        has_lines = bool(trans_lines)
        has_map = bool(section.transmissionLinesScreenshot)
        # Space only when a map or table follows. A trailing spacer with nothing
        # after it is the first mark on the next sheet, so the Substations
        # PageBreakIfNotEmpty does not collapse and a blank page is left behind.
        if has_lines or has_map:
            trans_content.append(Spacer(1, 0.15*inch))
        
        # Transmission Screenshot (EXACT from reports.py)
        if has_map:
            img_stream = self.decode_and_save_image(section.transmissionLinesScreenshot)
            page_width = letter[0] - 1.5*inch
            scale_factor = page_width / TARGET_WIDTH
            scaled_height = TARGET_HEIGHT * scale_factor
            
            img = Image(img_stream, width=page_width, height=scaled_height)
            trans_content.append(img)
            
            # Add figure caption and register in LOF
            figure_number = self.state_manager.add_figure("transmission_lines_map", "Transmission Lines Map", self.get_section_name())
            caption = f"{figure_number}: Transmission Lines Map"
            figure_caption = Paragraph(caption, self.styles['FigureCaption'])
            figure_caption._bookmark_key = "figure_transmission_lines_map"
            figure_caption._bookmark_type = "figure"
            trans_content.append(figure_caption)
            # Break before the table only. With no lines there is no table, and a
            # break here would open a page that contains only the spacer below.
            if has_lines:
                trans_content.append(PageBreakIfNotEmpty())

        if not has_lines:
            return trans_content
        
        # Transmission Lines Table - Optimized columns (removed ID, added kV to voltage class)
        trans_headers = [Paragraph(h, self.header_style) for h in 
                        ["Type", "Voltage", "Voltage Class (kV)", "Status", "Owner", "Substation 1", "Substation 2"]]
        trans_data = [trans_headers]
        
        # Sort by voltage (handle -999999 as 0) (EXACT from reports.py)
        sorted_trans_lines = sorted(trans_lines, key=lambda x: x.voltage_kv if x.voltage_kv and x.voltage_kv != -999999 else 0, reverse=True)
        
        for line in sorted_trans_lines[:10]:  # Show top 10 by voltage (EXACT from reports.py)
            trans_data.append([
                Paragraph(line.line_type or "-", self.data_style),
                Paragraph(format_value(line.voltage_kv) if line.voltage_kv != -999999 else "-", self.value_style),
                Paragraph(line.voltage_class or "-", self.data_style),
                Paragraph(line.status or "-", self.data_style),
                Paragraph(line.owner or "-", self.data_style),
                Paragraph(line.sub_1 or "-", self.data_style),
                Paragraph(line.sub_2 or "-", self.data_style)
            ])
        
        trans_table = Table(trans_data, colWidths=[1.0*inch, 0.8*inch, 1.2*inch, 1.0*inch, 1.5*inch, 1.3*inch, 1.3*inch], repeatRows=1)
        trans_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
            ('ALIGN', (1, 1), (1, -1), 'RIGHT'),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
        ]))
        # Add table caption and register in LOT (ABOVE table)
        table_number = self.state_manager.add_table("transmission_lines", "Transmission Lines", self.get_section_name())
        caption = f"{table_number}: Transmission Lines"
        table_caption = Paragraph(caption, self.styles['TableCaption'])
        table_caption._bookmark_key = "table_transmission_lines"
        table_caption._bookmark_type = "table"
        trans_content.append(table_caption)
        trans_content.append(Spacer(1, 0.1*inch))
        trans_content.append(trans_table)
        
        return trans_content
    
    def _process_substations(self, section: Section, electrical_data) -> List[Flowable]:
        """Process Substations subsection with EXACT reports.py logic"""
        sub_content = []
        substations = getattr(electrical_data, "substations", None) or []
        sub_content.append(PageBreakIfNotEmpty())
        
        # 10.4 Substations (numbered subsection)
        subsection_title = self.add_numbered_subsection("Substations")
        subsection_idx = self.subsection_counter
        subsection_paragraph = Paragraph(subsection_title, self.subsection_style)
        subsection_paragraph._bookmark_key = f"subsection_{self.get_section_name()}_{subsection_idx}"
        subsection_paragraph._bookmark_type = "subsection"
        sub_content.append(subsection_paragraph)
        
        # Substations Summary - collect BOTH min_volt and max_volt for true range
        valid_voltages = []
        for s in substations:
            # Collect max_volt
            try:
                mv = getattr(s, 'max_volt', None)
                if mv is not None and mv != -999999 and float(mv) > 0:
                    valid_voltages.append(float(mv))
            except Exception:
                pass
            # Collect min_volt
            try:
                mnv = getattr(s, 'min_volt', None)
                if mnv is not None and mnv != -999999 and float(mnv) > 0:
                    valid_voltages.append(float(mnv))
            except Exception:
                pass
        if valid_voltages:
            min_v = min(valid_voltages)
            max_v = max(valid_voltages)
            if min_v == max_v:
                voltage_range = f"{min_v:.0f}kV"
            else:
                voltage_range = f"{min_v:.0f}kV to {max_v:.0f}kV"
        else:
            voltage_range = "N/A"
        if substations:
            identified = (
                f"Analysis identified <b>{len(substations)}</b> "
                f"substation{'s' if len(substations) != 1 else ''} with voltage levels ranging from {voltage_range}."
            )
        else:
            identified = "Analysis identified <b>no</b> substations within 5 miles of the project site."
        sub_summary = ("Substations are critical nodes in the electrical grid that transform voltage levels and provide "
                      "switching capabilities for power flow control. These facilities contain transformers, switches, "
                      "and protective equipment necessary for safe and reliable electricity transmission and distribution. "
                      f"Substation locations and capacities are key factors in interconnection feasibility studies. {identified}")
        sub_content.append(Paragraph(sub_summary, self.styles['DefinitionParagraph']))
        sub_content.append(Spacer(1, 0.15*inch))
        
        # Substations Screenshot (EXACT from reports.py)
        if section.substationsScreenshot:
            img_stream = self.decode_and_save_image(section.substationsScreenshot)
            page_width = letter[0] - 1.5*inch
            scale_factor = page_width / TARGET_WIDTH
            scaled_height = TARGET_HEIGHT * scale_factor
            
            img = Image(img_stream, width=page_width, height=scaled_height)
            sub_content.append(img)
            
            # Add figure caption and register in LOF
            figure_number = self.state_manager.add_figure("substations_map", "Substations Map", self.get_section_name())
            caption = f"{figure_number}: Substations Map"
            figure_caption = Paragraph(caption, self.styles['FigureCaption'])
            figure_caption._bookmark_key = "figure_substations_map"
            figure_caption._bookmark_type = "figure"
            sub_content.append(figure_caption)
            sub_content.append(Spacer(1, 0.15*inch))
        
        # Substations Table - Updated columns to match new schema
        sub_headers = [Paragraph(h, self.header_style) for h in 
                      ["Name", "Substation Type", "Operator", "Frequency (Hz)", "Max Voltage (kV)", "Min Voltage (kV)"]]
        sub_data = [sub_headers]
        
        # Sort by max_volt (handle -999999/None as 0)
        sorted_substations = sorted(
            substations,
            key=lambda x: (getattr(x, 'max_volt', 0) or 0) if getattr(x, 'max_volt', None) not in (None, -999999) else 0,
            reverse=True
        )
        
        for substation in sorted_substations[:10]:  # Show top 10 by voltage
            # Use actual DB column names only
            name = getattr(substation, 'name', None) or "-"
            sub_type = getattr(substation, 'substation', None) or "-"
            operator_display = getattr(substation, 'operator', None) or "-"
            freq_display = getattr(substation, 'frequency', None) or "-"
            
            # Handle max voltage display - use "-" instead of "0" which is misleading
            max_voltage_display = "-"
            if substation.max_volt and substation.max_volt != -999999 and substation.max_volt > 0:
                max_voltage_display = format_value(substation.max_volt)
            
            # Handle min voltage display - use "-" instead of "0" which is misleading
            min_voltage_display = "-"
            if substation.min_volt and substation.min_volt != -999999 and substation.min_volt > 0:
                min_voltage_display = format_value(substation.min_volt)
            
            sub_data.append([
                Paragraph(name, self.data_style),
                Paragraph(sub_type, self.data_style),
                Paragraph(operator_display, self.data_style),
                Paragraph(str(freq_display), self.data_style),
                Paragraph(max_voltage_display, self.value_style),
                Paragraph(min_voltage_display, self.value_style)
            ])
        
        if len(sub_data) <= 1:
            return sub_content

        sub_table = Table(sub_data, colWidths=[1.6*inch, 1.2*inch, 1.2*inch, 1.1*inch, 0.9*inch, 0.9*inch], repeatRows=1)
        sub_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
            ('ALIGN', (4, 1), (5, -1), 'RIGHT'),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
        ]))
        # Add table caption and register in LOT (ABOVE table)
        table_number = self.state_manager.add_table("substations", "Substations", self.get_section_name())
        caption = f"{table_number}: Substations"
        table_caption = Paragraph(caption, self.styles['TableCaption'])
        table_caption._bookmark_key = "table_substations"
        table_caption._bookmark_type = "table"
        sub_content.append(table_caption)
        sub_content.append(Spacer(1, 0.1*inch))
        sub_content.append(sub_table)
        
        return sub_content 