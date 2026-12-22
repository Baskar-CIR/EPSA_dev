"""
Financial Incentives Section Processor for PDF Reports

This processor handles the Financial Incentives section:
15. Financial Incentives

And its subsections:
15.1 - Low-Income Community Analysis
15.2 - Energy Community Analysis

Replicates exact logic from reports.py with modular integration, 
consistent fonts, and asterisk removal.
"""

import logging
import base64
import os
import re
from typing import List, Optional, Sequence, Tuple, Any
from io import BytesIO
from xml.sax.saxutils import escape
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

FEDERAL_OPPORTUNITY_ZONE_LEGEND = (
    "Opportunity Zones",
    (("#6DE1D2", "Federal Opportunity Zones"),),
)
STATE_OPPORTUNITY_ZONE_LEGEND = (
    "State Opportunity Zones",
    (("#3B82F6", "State Opportunity Zone"),),
)


def _legend_font(size: int, bold: bool = False):
    from PIL import ImageFont

    regular = (
        "C:/Windows/Fonts/arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    )
    bold_faces = (
        "C:/Windows/Fonts/arialbd.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    )
    for path in bold_faces if bold else regular:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def _corner_has_legend(image) -> bool:
    """Skip a second stamp when the screenshot capture already drew the legend."""
    width, height = image.size
    if width < 120 or height < 80:
        return False
    crop = image.crop((width - 280, height - 130, width - 12, height - 12)).convert("RGB")
    pixels = list(crop.getdata())
    if not pixels:
        return False
    white = sum(1 for red, green, blue in pixels if red > 220 and green > 220 and blue > 220)
    return white / len(pixels) > 0.2


def stamp_opportunity_zone_legend(
    image_stream: BytesIO,
    title: str,
    items: Sequence[Tuple[str, str]],
) -> BytesIO:
    """Draw the opportunity-zone legend onto the map image used in the PDF."""
    from PIL import Image, ImageDraw

    image_stream.seek(0)
    image = Image.open(image_stream).convert("RGBA")
    if not _corner_has_legend(image):
        title_font = _legend_font(14, bold=True)
        label_font = _legend_font(12)
        measure = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        label_width = max(measure.textlength(label, font=label_font) for _, label in items)
        title_width = measure.textlength(title, font=title_font)
        box_width = int(max(title_width, label_width + 28) + 24)
        box_height = 18 + 22 * len(items) + 16
        margin = 16
        left = max(margin, image.width - box_width - margin)
        top = max(margin, image.height - box_height - margin)
        overlay = Image.new("RGBA", image.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)
        draw.rectangle(
            (left, top, left + box_width, top + box_height),
            fill=(255, 255, 255, 235),
            outline=(0, 0, 0, 255),
        )
        draw.text((left + 10, top + 8), title, font=title_font, fill=(0, 0, 0, 255))
        for index, (color, label) in enumerate(items):
            item_top = top + 30 + index * 22
            red = int(color[1:3], 16)
            green = int(color[3:5], 16)
            blue = int(color[5:7], 16)
            draw.rectangle(
                (left + 10, item_top, left + 26, item_top + 12),
                fill=(red, green, blue, 255),
                outline=(0, 0, 0, 255),
            )
            draw.text((left + 34, item_top - 2), label, font=label_font, fill=(0, 0, 0, 255))
        image = Image.alpha_composite(image, overlay)

    output = BytesIO()
    image.convert("RGB").save(output, format="PNG")
    output.seek(0)
    return output

def clean_asterisks(text: str) -> str:
    """Remove all asterisk formatting from text."""
    if not text:
        return text
    # Remove **text** patterns (bold markdown)
    cleaned = re.sub(r'\*\*(.*?)\*\*', r'\1', text)
    # Remove any remaining single asterisks
    cleaned = cleaned.replace('*', '')
    return cleaned


STATE_OPPORTUNITY_ZONE_UNDETERMINED = (
    "State Opportunity Zone designation could not be determined for the project area."
)
STATE_OPPORTUNITY_ZONE_NOT_EVALUATED = "not_evaluated"


def state_opportunity_zone_lookup_unevaluated(data: Any) -> bool:
    """True when the lookup failed or the report has no state-zone result."""
    if not isinstance(data, dict) or not data:
        return True
    if str(data.get("status") or "").strip() == STATE_OPPORTUNITY_ZONE_NOT_EVALUATED:
        return True
    error = data.get("error")
    return isinstance(error, str) and bool(error.strip())


def state_opportunity_zone_summary(
    features: Any,
    error: Any = None,
    status: Any = None,
) -> str:
    """Describe the project relationship to mapped state-zone locations."""
    if (isinstance(error, str) and error.strip()) or str(status or "").strip() == STATE_OPPORTUNITY_ZONE_NOT_EVALUATED:
        return STATE_OPPORTUNITY_ZONE_UNDETERMINED
    if not isinstance(features, list) or not features:
        return "No State Opportunity Zone designation was identified for the project area."

    rows = [feature for feature in features if isinstance(feature, dict)]
    intersecting = [row for row in rows if row.get("project_relationship") == "intersects"]
    if not intersecting:
        return "No State Opportunity Zone designation was identified for the project area."

    locations = []
    for row in intersecting:
        tract = str(row.get("census_tract") or "").strip()
        county = str(row.get("county") or "").strip()
        state = str(row.get("state") or "").strip()
        if tract and not tract.lower().startswith("census tract"):
            tract = f"Census Tract {tract}"
        if county and not county.lower().endswith("county"):
            county = f"{county} County"
        location = ", ".join(part for part in (tract, county, state) if part)
        if location and location not in locations:
            locations.append(location)

    location_text = f" in {'; '.join(locations)}" if locations else ""
    return (
        f"The project area intersects a designated State Opportunity Zone"
        f"{location_text}."
    )


def cdfi_opportunity_zone_conclusion(section: Any) -> str:
    """Build the CDFI export conclusion and emphasize the qualifying census tract."""
    data = section.opportunityZonesData or {}
    opportunity_zones = data.get("opportunityZones") or {}
    rows = data.get("tableData") or opportunity_zones.get("features") or []
    names = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or row.get("layer_name") or "").strip()
        if not name or name == "-":
            continue
        if re.fullmatch(r"\d+(?:\.\d+)?", name):
            name = f"Census Tract {name}"
        if name not in names:
            names.append(name)

    qualified_rows = [
        row for row in (section.financialIncentivesData or [])
        if row.layer_type == "Opportunity Zones"
    ]
    if not names:
        names = [
            row.layer_name for row in qualified_rows
            if row.layer_name and row.layer_name != "-"
        ]
    if not names and not qualified_rows:
        return (
            "According to the CDFI Opportunity Zones analysis, the proposed site is not located within "
            "a designated Opportunity Zone. The site may still qualify for other financial incentives."
        )
    if not names:
        return (
            "<font name='AvenirNext-Bold'>The subject location falls within a designated "
            "Opportunity Zone and thus qualifies for the New Markets Tax Credit.</font>"
        )

    tract_text = " and ".join(escape(name) for name in names)
    return (
        "<font name='AvenirNext-Bold'>"
        f"The subject location falls within {tract_text} and thus qualifies for "
        "the New Markets Tax Credit.</font>"
    )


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
        
        # SUBSECTION 3: OPPORTUNITY ZONES
        subsection_title_3 = self.add_numbered_subsection("Opportunity Zones")
        subsection_paragraph_3 = Paragraph(subsection_title_3, self.subsection_style)
        subsection_paragraph_3._bookmark_key = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
        subsection_paragraph_3._bookmark_type = "subsection"
        financial_content.append(subsection_paragraph_3)
        financial_content.append(Spacer(1, 0.15*inch))
        
        opportunity_heading_style = ParagraphStyle(
            "OpportunityZonesHeading",
            parent=self.content_style,
            fontName="AvenirNext-Bold",
        )
        state_opportunity_heading_style = ParagraphStyle(
            "StateOpportunityZonesHeading",
            parent=self.content_style,
            fontName="AvenirNext-Bold",
        )

        # Opportunity Zones explanation
        financial_content.append(Paragraph("Opportunity Zones", opportunity_heading_style))
        financial_content.append(Spacer(1, 0.1 * inch))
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
                img_stream = stamp_opportunity_zone_legend(img_stream, *FEDERAL_OPPORTUNITY_ZONE_LEGEND)
                page_width = letter[0] - 1.5*inch
                scale_factor = page_width / TARGET_WIDTH
                scaled_height = TARGET_HEIGHT * scale_factor
                
                img = Image(img_stream, width=page_width, height=scaled_height)
                financial_content.append(img)
                
                # Add figure caption and register in LOF
                figure_number = self.state_manager.add_figure(
                    "opportunity_zones_analysis",
                    "Opportunity Zones analysis for the proposed site",
                    self.get_section_name()
                )
                caption = f"{figure_number}: Opportunity Zones analysis for the proposed site"
                figure_caption = Paragraph(caption, self.styles['FigureCaption'])
                figure_caption._bookmark_key = "figure_opportunity_zones_analysis"
                figure_caption._bookmark_type = "figure"
                financial_content.append(figure_caption)
                financial_content.append(Spacer(1, 0.15*inch))

        oz_conclusion = cdfi_opportunity_zone_conclusion(section)
        financial_content.append(Paragraph(oz_conclusion, self.content_style))

        financial_content.append(Spacer(1, 0.15 * inch))
        financial_content.append(
            Paragraph("State Opportunity Zones", state_opportunity_heading_style)
        )
        financial_content.append(Spacer(1, 0.1 * inch))
        financial_content.append(
            Paragraph(
                "State Opportunity Zones are designated by individual states to encourage investment and "
                "economic development. Programs, benefits, and eligibility requirements vary by state; "
                "inclusion in a mapped zone does not by itself confirm eligibility for a specific tax "
                "credit or incentive.",
                self.content_style,
            )
        )

        if section.stateOpportunityZonesScreenshot:
            img_stream = self.decode_and_save_image(section.stateOpportunityZonesScreenshot)
            if img_stream:
                img_stream = stamp_opportunity_zone_legend(img_stream, *STATE_OPPORTUNITY_ZONE_LEGEND)
                page_width = letter[0] - 1.5 * inch
                scale_factor = page_width / TARGET_WIDTH
                scaled_height = TARGET_HEIGHT * scale_factor
                financial_content.append(Spacer(1, 0.1 * inch))
                financial_content.append(Image(img_stream, width=page_width, height=scaled_height))
                figure_number = self.state_manager.add_figure(
                    "state_opportunity_zones_analysis",
                    "State Opportunity Zones map for the proposed site",
                    self.get_section_name(),
                )
                caption = f"{figure_number}: State Opportunity Zones map for the proposed site"
                figure_caption = Paragraph(caption, self.styles["FigureCaption"])
                figure_caption._bookmark_key = "figure_state_opportunity_zones_analysis"
                figure_caption._bookmark_type = "figure"
                financial_content.append(figure_caption)
                financial_content.append(Spacer(1, 0.15 * inch))

        state_oz_data = section.stateOpportunityZonesData
        if state_opportunity_zone_lookup_unevaluated(state_oz_data):
            state_oz_summary = STATE_OPPORTUNITY_ZONE_UNDETERMINED
        else:
            state_oz_features = state_oz_data.get("features") or state_oz_data.get("tableData") or []
            state_oz_summary = state_opportunity_zone_summary(
                state_oz_features,
                state_oz_data.get("error"),
                state_oz_data.get("status"),
            )
        state_oz_summary = escape(clean_asterisks(state_oz_summary))
        state_oz_summary_style = ParagraphStyle(
            "StateOpportunityZoneConclusion",
            parent=self.content_style,
            fontName="AvenirNext-Bold",
        )
        financial_content.append(
            Paragraph(state_oz_summary, state_oz_summary_style)
        )

        logger.info(f"=== FINANCIAL INCENTIVES COMPLETED - {len(financial_content)} content items ===")
        return financial_content 