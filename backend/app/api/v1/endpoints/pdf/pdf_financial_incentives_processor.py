"""
Financial Incentives Section Processor for PDF Reports

This processor handles the Financial Incentives section:
15. Financial Incentives

And its subsections:
15.1 - Low-Income Community Analysis
15.2 - Energy Community Analysis
15.3 - CDFI Opportunity Zones
15.4 - State Incentives (Solar and/or BESS projects only)

Replicates exact logic from reports.py with modular integration, 
consistent fonts, and asterisk removal.
"""

import logging
import base64
from html import escape
import re
from typing import List, Optional, Any
from io import BytesIO
from reportlab.lib.units import inch
from reportlab.lib.pagesizes import letter
from reportlab.platypus import Flowable, KeepTogether, Paragraph, Spacer, Table, TableStyle, Image, PageBreakIfNotEmpty
from reportlab.lib import colors
from reportlab.lib.colors import HexColor
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT, TA_JUSTIFY

# Handle both relative and absolute imports
try:
    from .pdf_base_processor import BasePDFProcessor
    from .pdf_models import Section
    from .pdf_numbering_manager import DocumentStateManager, NumberedItem
    from .pdf_constants import TARGET_WIDTH, TARGET_HEIGHT
except ImportError:
    from pdf_base_processor import BasePDFProcessor
    from pdf_models import Section
    from pdf_numbering_manager import DocumentStateManager, NumberedItem
    from pdf_constants import TARGET_WIDTH, TARGET_HEIGHT

logger = logging.getLogger(__name__)

STATE_INCENTIVE_TECH_LABELS = {"solar": "Solar", "bess": "BESS"}
# Program detail fields shown in the "Key Terms" column, most useful first.
STATE_INCENTIVE_KEY_TERMS = (
    "Incentive Amount",
    "Maximum Incentive",
    "Maximum Loan",
    "Interest Rate",
    "Loan Term",
    "Eligible System Size",
    "Terms",
    "Duration",
)
_MAX_KEY_TERMS = 3
_MAX_TERM_CHARS = 220


def _pdf_text(value: Any) -> str:
    """Plain text made safe for a ReportLab Paragraph; line breaks kept."""
    text = re.sub(r"\s*\n\s*", "\n", str(value or "").strip())
    return escape(text).replace("\n", "<br/>")


def _program_parameters(program: dict) -> List[dict]:
    """The program's parameter_sets amounts as ``{label, value}`` rows.

    Reports built before ``parameters`` was added still carry ``raw_data``, so they are
    read from there when the field is missing.
    """
    rows = program.get("parameters")
    if isinstance(rows, list):
        return [r for r in rows if isinstance(r, dict)]
    raw = program.get("raw_data") if isinstance(program.get("raw_data"), dict) else {}
    try:
        from app.services.incentive_parameters import parameter_rows
    except ImportError:  # standalone PDF tooling without the app package
        return []
    return parameter_rows(raw.get("parameter_sets"))


def _key_terms(details: Any, parameters: Optional[List[dict]] = None) -> str:
    """Up to three key terms: the program's details first, then its parameter_sets amounts."""
    present = (
        {str(k): v for k, v in details.items() if str(v or "").strip()} if isinstance(details, dict) else {}
    )
    ordered = [k for k in STATE_INCENTIVE_KEY_TERMS if k in present]
    ordered += [k for k in present if k not in ordered]
    terms = [(key, str(present[key]).strip()) for key in ordered]
    terms += [
        (str(row.get("label") or "Value"), str(row.get("value") or "").strip())
        for row in (parameters or [])
        if str(row.get("value") or "").strip()
    ]
    lines = []
    for key, value in terms[:_MAX_KEY_TERMS]:
        if len(value) > _MAX_TERM_CHARS:
            value = value[:_MAX_TERM_CHARS].rsplit(" ", 1)[0] + "…"
        lines.append(f"<b>{escape(key)}:</b> {_pdf_text(value)}")
    return "<br/>".join(lines)


def _program_cell(program: dict) -> str:
    name = _pdf_text(program.get("name") or "Unnamed program")
    website = str(program.get("website") or "").strip()
    if website.lower().startswith(("http://", "https://")):
        return f'<link href="{escape(website, quote=True)}" color="#0099CC">{name}</link>'
    return name


def clean_asterisks(text: str) -> str:
    """Remove all asterisk formatting from text."""
    if not text:
        return text
    # Remove **text** patterns (bold markdown)
    cleaned = re.sub(r'\*\*(.*?)\*\*', r'\1', text)
    # Remove any remaining single asterisks
    cleaned = cleaned.replace('*', '')
    return cleaned

class FinancialIncentivesProcessor(BasePDFProcessor):
    """Processes Financial Incentives section with numbered subsections"""
    
    def __init__(self, state_manager: DocumentStateManager, styles: dict):
        super().__init__(state_manager, styles)
        self.subsection_counter = 0
        
        # Create consistent AvenirNext styles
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
        
        # Clean paragraph style using AvenirNext
        self.content_style = ParagraphStyle(
            'ContentStyle',
            parent=self.styles['Normal'],
            fontName='AvenirNext-Roman',
            fontSize=10,
            leading=12,
            alignment=TA_JUSTIFY,
            spaceAfter=6
        )
        
        # Bullet point style using AvenirNext
        self.bullet_style = ParagraphStyle(
            'BulletStyle',
            parent=self.styles['Normal'],
            fontName='AvenirNext-Roman',
            fontSize=10,
            leading=12,
            leftIndent=0.5*inch,
            bulletIndent=0.25*inch,
            spaceAfter=6
        )

    def get_section_name(self) -> str:
        return "financial-incentives"

    def get_section_title(self) -> str:
        return "Financial Incentives"
    
    def add_numbered_subsection(self, title: str) -> str:
        """Add a numbered subsection (e.g., 15.1, 15.2, etc.)"""
        self.subsection_counter += 1
        section_number = self.state_manager.sections[self.get_section_name()].number
        subsection_number = f"{section_number}.{self.subsection_counter}"
        numbered_title = f"{subsection_number} {title}"
        
        # Register subsection in TOC/LOF/LOT system (same pattern as other processors)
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

    def decode_and_save_image(self, base64_image: str) -> BytesIO:
        """Decode base64 image and return as BytesIO stream (EXACT from reports.py)"""
        try:
            # Remove data URL prefix if present
            if base64_image.startswith('data:image'):
                base64_image = base64_image.split(',')[1]
            
            # Decode the base64 image
            image_data = base64.b64decode(base64_image)
            return BytesIO(image_data)
        except Exception as e:
            logger.error(f"Error decoding image: {e}")
            return None

    def process_section(self, section: Section) -> List[Flowable]:
        """Process Financial Incentives section with EXACT reports.py logic, cleaned fonts and no asterisks"""
        logger.info("=== FINANCIAL INCENTIVES PROCESSOR - EXACT LEGACY LOGIC (CLEANED) ===")
        
        financial_content = []
        
        # Add numbered section title (using state manager)
        section_title = self.add_section_title()
        section_title._bookmark_key = f"section_{self.get_section_name()}"
        section_title._bookmark_type = "section"
        financial_content.append(section_title)
        
        # SUBSECTION 1: LOW-INCOME COMMUNITY ANALYSIS
        subsection_title_1 = self.add_numbered_subsection("Low-Income Community Analysis")
        subsection_paragraph_1 = Paragraph(subsection_title_1, self.subsection_style)
        subsection_paragraph_1._bookmark_key = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
        subsection_paragraph_1._bookmark_type = "subsection"
        financial_content.append(subsection_paragraph_1)
        financial_content.append(Spacer(1, 0.1*inch))
        
        # Add Low-Income Community explanation (EXACT from reports.py, cleaned fonts)
        lic_text = ("The Inflation Reduction Act, enacted in 2022, introduced substantial changes to clean energy and climate policy, "
                   "including modifications to tax incentives such as the Production Tax Credit (PTC) and Investment Tax Credit (ITC). "
                   "These changes aim to promote investment in low-income areas by providing bonus credits for projects located in energy "
                   "communities, low-income neighborhoods, and Tribal lands. The legislation also supports job creation by offering "
                   "incentives for projects that pay prevailing wages, utilize apprenticeships, and incorporate domestically produced "
                   "materials such as steel and iron.")
        financial_content.append(Paragraph(lic_text, self.content_style))
        financial_content.append(Spacer(1, 0.15*inch))
        
        lic_details = ("Under the provisions for energy storage facilities located in connection with the Low-Income Communities program, "
                      "facilities with a maximum net output of less than 5 MW that qualify as energy storage technology are eligible for "
                      "an additional 10% investment tax credit.")
        financial_content.append(Paragraph(lic_details, self.content_style))
        financial_content.append(Spacer(1, 0.2*inch))
        
        # Add Low-Income Community screenshot if available (EXACT from reports.py)
        if section.lowIncomeScreenshot:
            img_stream = self.decode_and_save_image(section.lowIncomeScreenshot)
            if img_stream:
                page_width = letter[0] - 1.5*inch  # Account for margins
                scale_factor = page_width / TARGET_WIDTH
                scaled_height = TARGET_HEIGHT * scale_factor
                
                img = Image(img_stream, width=page_width, height=scaled_height)
                financial_content.append(img)
                
                # Add figure caption and register in LOF
                figure_number = self.state_manager.add_figure("low_income_analysis", "Low-income community analysis for the proposed site", self.get_section_name())
                caption = f"{figure_number}: Low-income community analysis for the proposed site"
                figure_caption = Paragraph(caption, self.styles['FigureCaption'])
                figure_caption._bookmark_key = "figure_low_income_analysis"
                figure_caption._bookmark_type = "figure"
                financial_content.append(figure_caption)
                financial_content.append(Spacer(1, 0.15*inch))

                
        
        # Add dynamic analysis conclusion for Low-Income Community (EXACT logic, NO ASTERISKS)
        if section.financialIncentivesData and len(section.financialIncentivesData) > 0:
            # Get low-income community intersections
            low_income_data = [f for f in section.financialIncentivesData if f.layer_type == "Low-Income Community"]
            
            if low_income_data:
                # List intersecting layers WITHOUT asterisks
                layer_names = [clean_asterisks(f.layer_name) for f in low_income_data]
                layers_text = ", ".join(layer_names)
                
                # Determine if project is > 5MW (assuming >25 acres = >5MW as user specified)
                project_capacity = None
                is_over_5mw = False
                
                # Try to get capacity info from request data (would need to be passed through)
                # For now, we'll use the same logic as reports.py
                
                lic_conclusion = (f"According to the Low-Income Community analysis, the proposed site intersects with "
                                 f"the following low-income community {'designation' if len(layer_names) == 1 else 'designations'}: {layers_text}. ")
                
                if is_over_5mw and project_capacity:
                    lic_conclusion += (f"However, the proposed solar project capacity ({project_capacity} MW) is greater than 5 MW. "
                                      f"Consequently, the additional 10% Investment Tax Credit (ITC) will not be applicable.")
                elif not project_capacity:
                    lic_conclusion += ("The eligibility for additional 10% Investment Tax Credit (ITC) depends on the project "
                                      "capacity being 5 MW or less. Please verify project capacity to determine ITC eligibility.")
                else:
                    lic_conclusion += (f"With a project capacity of {project_capacity} MW (≤5 MW), an additional 10% "
                                      f"Investment Tax Credit (ITC) will be applicable.")
            else:
                lic_conclusion = ("According to the Low-Income Community analysis, the proposed site does not intersect "
                                 "with any low-income community designations. Therefore, the additional 10% Investment "
                                 "Tax Credit (ITC) for low-income communities will not be applicable.")
        else:
            lic_conclusion = ("According to the Low-Income Community analysis, the proposed site does not intersect "
                             "with any low-income community designations. Therefore, the additional 10% Investment "
                             "Tax Credit (ITC) for low-income communities will not be applicable.")
        
        financial_content.append(Paragraph(clean_asterisks(lic_conclusion), self.content_style))
        financial_content.append(PageBreakIfNotEmpty())
        
        # SUBSECTION 2: ENERGY COMMUNITY ANALYSIS  
        subsection_title_2 = self.add_numbered_subsection("Energy Community Analysis")
        subsection_paragraph_2 = Paragraph(subsection_title_2, self.subsection_style)
        subsection_paragraph_2._bookmark_key = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
        subsection_paragraph_2._bookmark_type = "subsection"
        financial_content.append(subsection_paragraph_2)
        financial_content.append(Spacer(1, 0.15*inch))
        
        # Energy Community explanation (updated to match frontend wording)

        ec_intro = ( "The Inflation Reduction Act of 2022 defines an energy community as either:\n\n"
                    "• a brownfield site, or\n"
                    "• metropolitan statistical area or nonmetropolitan statistical area which has 0.17% or greater direct employment or at least 25% of local tax revenues related to the extraction, processing, transport or storage of coal, oil or natural gas, and has an unemployment rate greater than the national average unemployment rate for the previous year, or\n"
                    "• a community which is in proximity to a coal mine which has closed after Dec. 31, 1999, or in proximity to a coal-fired electric generating unit that was retired after Dec. 31, 2009. A closed coal mine or retired coal-fired electric generating unit must have been closed within the census tract, or in a directly adjacent tract.")
        financial_content.append(Paragraph(ec_intro.replace('\n', '<br/>'), self.content_style))
        financial_content.append(Spacer(1, 0.2*inch))
        
        # Add Energy Community screenshot if available (EXACT from reports.py)
        if section.energyCommunityScreenshot:
            img_stream = self.decode_and_save_image(section.energyCommunityScreenshot)
            if img_stream:
                page_width = letter[0] - 1.5*inch  # Account for margins
                scale_factor = page_width / TARGET_WIDTH
                scaled_height = TARGET_HEIGHT * scale_factor
                
                img = Image(img_stream, width=page_width, height=scaled_height)
                financial_content.append(img)
                
                # Add figure caption and register in LOF
                figure_number = self.state_manager.add_figure("energy_community_analysis", "Energy community analysis for the proposed site", self.get_section_name())
                caption = f"{figure_number}: Energy community analysis for the proposed site"
                figure_caption = Paragraph(caption, self.styles['FigureCaption'])
                figure_caption._bookmark_key = "figure_energy_community_analysis"
                figure_caption._bookmark_type = "figure"
                financial_content.append(figure_caption)
                financial_content.append(Spacer(1, 0.15*inch))
        
        # Add dynamic analysis conclusion for Energy Community with frontend-aligned status messaging
        if section.financialIncentivesData and len(section.financialIncentivesData) > 0:
            # Get energy community intersections
            energy_community_data = [f for f in section.financialIncentivesData if f.layer_type == "Energy Community"]

            if energy_community_data:
                # List intersecting categories (layer_name for EC rows stores the symbology label)
                raw_layer_names = [clean_asterisks(f.layer_name) for f in energy_community_data]
                # De-duplicate while preserving order
                seen = set()
                layer_names = [x for x in raw_layer_names if not (x in seen or seen.add(x))]
                layers_text = ", ".join(layer_names)

                # Frontend-equivalent EC status message (robust normalization; avoid 'likely' matching 'unlikely')
                normalized = [str(n).strip().lower() for n in layer_names]
                normalized_categories = set()
                for n in normalized:
                    if ("unlikely" in n) and ("qualif" in n):
                        normalized_categories.add("unlikely to qualify")
                    elif ("potential" in n) and ("qualif" in n):
                        normalized_categories.add("potentially qualifies")
                    elif ("likely" in n) and ("qualif" in n):
                        normalized_categories.add("likely qualifies")

                has_likely = "likely qualifies" in normalized_categories
                has_potentially = "potentially qualifies" in normalized_categories
                has_unlikely = "unlikely to qualify" in normalized_categories

                if has_likely and (has_potentially or has_unlikely):
                    ec_status_message = "Your site likely qualifies for the Energy Community bonus; further evaluation is recommended due to overlapping categories."
                elif has_likely:
                    ec_status_message = "Your site likely qualifies for the Energy Community bonus."
                elif has_potentially:
                    ec_status_message = "The site needs further evaluation to determine qualification."
                elif has_unlikely:
                    ec_status_message = (
                        "The site is unlikely to qualify for the Energy Community bonus. "
                        "The site may still qualify for other incentives; further evaluation is recommended."
                    )
                else:
                    ec_status_message = ""

                # Combine designation listing with status message
                ec_conclusion = (
                    f"According to the Energy Community analysis, the proposed site intersects with the following {'designation' if len(layer_names) == 1 else 'designations'}: {layers_text}. "
                    f"{ec_status_message}"
                ).strip()
            else:
                ec_conclusion = (
                    "According to the Energy Community analysis, the proposed site does not intersect with any energy community designations. "
                    "The site may still qualify for other incentives; further evaluation is recommended."
                )
        else:
            ec_conclusion = (
                "According to the US Department of Energy analysis, the proposed site does not intersect with any energy community designations. "
                "The site does not meet the fossil fuel Employment (FFE) threshold, unemployment rate requirement, or other energy community criteria. "
                "Therefore, the additional 10% ITC adder will not be applicable."
            )
        
        financial_content.append(Paragraph(clean_asterisks(ec_conclusion), self.content_style))
        financial_content.append(PageBreakIfNotEmpty())
        
        # SUBSECTION 3: CDFI OPPORTUNITY ZONES
        subsection_title_3 = self.add_numbered_subsection("CDFI Opportunity Zones")
        subsection_paragraph_3 = Paragraph(subsection_title_3, self.subsection_style)
        subsection_paragraph_3._bookmark_key = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
        subsection_paragraph_3._bookmark_type = "subsection"
        financial_content.append(subsection_paragraph_3)
        financial_content.append(Spacer(1, 0.15*inch))
        
        # CDFI Opportunity Zones explanation
        oz_intro = (
            "The Community Development Financial Institutions (CDFI) Fund's New Markets Tax Credit (NMTC) program "
            "provides tax credits to investors who make qualified equity investments in Community Development Entities (CDEs). "
            "CDEs use these investments to finance businesses and real estate projects in low-income communities. "
            "Opportunity Zones are designated census tracts where new investments may be eligible for preferential tax treatment."
        )
        financial_content.append(Paragraph(oz_intro, self.content_style))
        financial_content.append(Spacer(1, 0.2*inch))
        
        # Add Opportunity Zones screenshot if available
        if section.opportunityZonesScreenshot:
            img_stream = self.decode_and_save_image(section.opportunityZonesScreenshot)
            if img_stream:
                page_width = letter[0] - 1.5*inch
                scale_factor = page_width / TARGET_WIDTH
                scaled_height = TARGET_HEIGHT * scale_factor
                
                img = Image(img_stream, width=page_width, height=scaled_height)
                financial_content.append(img)
                
                # Add figure caption and register in LOF
                figure_number = self.state_manager.add_figure(
                    "opportunity_zones_analysis",
                    "CDFI Opportunity Zones analysis for the proposed site",
                    self.get_section_name()
                )
                caption = f"{figure_number}: CDFI Opportunity Zones analysis for the proposed site"
                figure_caption = Paragraph(caption, self.styles['FigureCaption'])
                figure_caption._bookmark_key = "figure_opportunity_zones_analysis"
                figure_caption._bookmark_type = "figure"
                financial_content.append(figure_caption)
                financial_content.append(Spacer(1, 0.15*inch))
        
        # Add dynamic analysis conclusion for Opportunity Zones
        if section.financialIncentivesData and len(section.financialIncentivesData) > 0:
            # Get opportunity zones intersections
            oz_data = [f for f in section.financialIncentivesData if f.layer_type == "Opportunity Zones"]
            
            if oz_data:
                oz_conclusion = (
                    "According to the CDFI Opportunity Zones analysis, the proposed site is located within "
                    "a designated Opportunity Zone. This may qualify the project for preferential tax treatment "
                    "under the Opportunity Zones program, subject to meeting all program requirements."
                )
            else:
                oz_conclusion = (
                    "According to the CDFI Opportunity Zones analysis, the proposed site is not located within "
                    "a designated Opportunity Zone. The site may still qualify for other financial incentives."
                )
        else:
            oz_conclusion = (
                "According to the CDFI Opportunity Zones analysis, the proposed site is not located within "
                "a designated Opportunity Zone. The site may still qualify for other financial incentives."
            )
        
        financial_content.append(Paragraph(clean_asterisks(oz_conclusion), self.content_style))

        # SUBSECTION 4: STATE INCENTIVES (only for projects with a Solar and/or BESS part)
        financial_content.extend(
            self._state_incentives_content(section.stateIncentivesData, section.stateIncentivesScreenshot)
        )
        
        logger.info(f"=== FINANCIAL INCENTIVES COMPLETED - {len(financial_content)} content items ===")
        return financial_content

    def _state_incentives_content(self, data: Optional[dict], screenshot: Optional[str] = None) -> List[Flowable]:
        """State incentive programs that apply to the project's Solar and/or BESS parts.

        Nothing is added when the report has no state incentives (a data-center-only
        project, or a report generated before they were added).
        """
        if not isinstance(data, dict):
            return []
        technologies = [t for t in (data.get("technologies") or []) if t in STATE_INCENTIVE_TECH_LABELS]
        if not technologies:
            return []
        programs_by_tech = data.get("programs") if isinstance(data.get("programs"), dict) else {}
        state_name = str(data.get("state_name") or data.get("state_code") or "the project's state")
        tech_phrase = " and ".join(STATE_INCENTIVE_TECH_LABELS[t] for t in technologies)

        content: List[Flowable] = [PageBreakIfNotEmpty()]
        title = self.add_numbered_subsection("State Incentives")
        heading = Paragraph(title, self.subsection_style)
        heading._bookmark_key = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
        heading._bookmark_type = "subsection"
        content += [heading, Spacer(1, 0.1 * inch)]
        if not (data.get("state_code") or data.get("state_name")):
            # The project's location did not name a state we know: say so rather than
            # reporting that the state has no programs.
            message = str(data.get("message") or "").strip() or (
                "The project's state could not be determined, so its state incentive programs "
                "could not be looked up."
            )
            content.append(Paragraph(escape(message), self.content_style))
            return content
        content.append(Paragraph(
            f"In addition to federal incentives, states offer their own programs for clean energy projects, "
            f"such as tax credits and exemptions, rebates, grants, loans and performance-based incentives. "
            f"The programs below are offered in {escape(state_name)} for {tech_phrase} projects. "
            f"Eligibility, amounts and deadlines change often; confirm the current terms with the program "
            f"administrator before relying on an incentive.",
            self.content_style,
        ))
        content.append(Spacer(1, 0.1 * inch))
        content.extend(self._state_incentives_figure(screenshot, state_name))

        for tech in technologies:
            label = STATE_INCENTIVE_TECH_LABELS[tech]
            programs = [p for p in (programs_by_tech.get(tech) or []) if isinstance(p, dict)]
            if not programs:
                content.append(Paragraph(
                    f"No state incentive programs for {label} projects were found in {escape(state_name)}.",
                    self.content_style,
                ))
                continue
            count = len(programs)
            content.append(Paragraph(
                f"{count} state incentive program{'s' if count != 1 else ''} in {escape(state_name)} "
                f"appl{'y' if count != 1 else 'ies'} to {label} projects.",
                self.content_style,
            ))
            rows = [
                [
                    _program_cell(p),
                    _pdf_text(p.get("incentive_type")),
                    _pdf_text(p.get("applicable_sector")),
                    _key_terms(p.get("details"), _program_parameters(p)) or "Refer to program website",
                ]
                for p in programs
            ]
            table_flowables = self.report_table(
                ["Program", "Incentive Type", "Applicable Sector", "Key Terms"],
                rows,
                key=f"state_incentives_{tech}",
                title=f"{label} incentive programs in {escape(state_name)}",
                widths=[0.27, 0.19, 0.20, 0.34],
            )
            # The count line and the caption move to the next page with the table, never left alone.
            content[-1].keepWithNext = 1
            for flowable in table_flowables[:3]:  # spacer, caption, spacer
                flowable.keepWithNext = 1
            content += table_flowables
        return content

    def _state_incentives_figure(self, screenshot: Optional[str], state_name: str) -> List[Flowable]:
        """The state shaded by its number of programs (same as the map's Incentives layer)."""
        if not screenshot or not str(screenshot).strip() or str(screenshot).strip().upper() == "NA":
            return []
        img_stream = self.decode_and_save_image(screenshot)
        if not img_stream:
            return []
        page_width = letter[0] - 1.5 * inch
        scaled_height = TARGET_HEIGHT * (page_width / TARGET_WIDTH)
        title = f"State incentive programs in {escape(state_name)}"
        figure_number = self.state_manager.add_figure("state_incentives_analysis", title, self.get_section_name())
        caption = Paragraph(f"{figure_number}: {title}", self.styles['FigureCaption'])
        caption._bookmark_key = "figure_state_incentives_analysis"
        caption._bookmark_type = "figure"
        return [Image(img_stream, width=page_width, height=scaled_height), caption, Spacer(1, 0.15 * inch)]
