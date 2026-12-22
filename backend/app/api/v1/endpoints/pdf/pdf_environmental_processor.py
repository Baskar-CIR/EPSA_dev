"""
Environmental Due Diligence Section Processor for PDF Reports

This processor handles the Environmental Due Diligence section with numbered subsections:
11.1 Federal Wetlands
11.2 State Wetlands  
11.3 Threatened & Endangered Species
11.4 Archaeological Sites
11.5 FEMA Flood Hazards
11.6 Conservation Easements

Replicates exact logic from reports.py with modular integration.
"""

import logging
import os
import base64
from typing import Any, List, Optional
from io import BytesIO
from reportlab.lib.units import inch
from reportlab.lib.pagesizes import letter
from reportlab.platypus import Flowable, KeepTogether, Paragraph, Spacer, Table, TableStyle, Image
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
    from app.services.environmental_report_summary import resolve_environmental_analysis_text
except ImportError:
    from pdf_base_processor import BasePDFProcessor
    from pdf_models import Section
    from pdf_numbering_manager import DocumentStateManager, NumberedItem
    from pdf_constants import TARGET_WIDTH, TARGET_HEIGHT
    from app.services.environmental_report_summary import resolve_environmental_analysis_text

from app.services.archaeological_site_analysis import (
    NRHP_SOURCE,
    archaeological_detail_columns,
)

logger = logging.getLogger(__name__)


def _scalar_blank_to_na(value: Any) -> str:
    """None, empty, whitespace-only, or DB placeholder '-' -> 'NA'."""
    if value is None:
        return "NA"
    if isinstance(value, str):
        s = value.strip()
        return "NA" if not s or s == "-" else s
    s = str(value).strip()
    return "NA" if not s or s == "-" else s

class EnvironmentalProcessor(BasePDFProcessor):
    """Processes Environmental Due Diligence section with numbered subsections"""
    
    def __init__(self, state_manager: DocumentStateManager, styles: dict):
        super().__init__(state_manager, styles)
        self.subsection_counter = 0
        
        # Create subsection style (blue, non-bold) - same as other numbered subsection processors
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
        
        # Create styles for environmental tables (EXACT from reports.py)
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
            alignment=TA_JUSTIFY
        )
        
        # Archaeological table specific styles (smaller font)
        self.arch_header_style = ParagraphStyle(
            'ArchHeaderStyle',
            parent=self.styles['Normal'],
            fontSize=10,
            leading=11,
            fontName='AvenirNext-Bold',
            alignment=TA_CENTER,
            textColor=colors.white
        )
        
        self.arch_data_style = ParagraphStyle(
            'ArchDataStyle',
            parent=self.styles['Normal'],
            fontName='AvenirNext-Roman',
            fontSize=9,
            leading=10,
            alignment=TA_LEFT
        )

        
    def get_section_name(self) -> str:
        return "environmental-due-diligence"

    def get_section_title(self) -> str:
        return "Environmental Due Diligence"
    
    def add_numbered_subsection(self, title: str) -> str:
        """Add a numbered subsection (e.g., 11.1, 11.2, etc.)"""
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

    def _archaeological_table_flowables(
        self, rows: List[Any], title: str, key: str
    ) -> List[Flowable]:
        """Caption + table for one archaeological inventory; nothing when empty."""
        if not rows:
            return []

        detail_cols = archaeological_detail_columns(
            [
                {
                    "site_number": getattr(row, "site_number", None)
                    or getattr(row, "inventory_class", None),
                    "resource_type": row.resource_type,
                }
                for row in rows
            ]
        )
        header_labels = ["Property Name", "Address"]
        header_labels.extend(label for _, label in detail_cols)
        header_labels.extend(["Source", "Distance (mi)"])
        extra_width = 1.1 * inch if detail_cols else 0
        headers = [Paragraph(h, self.arch_header_style) for h in header_labels]
        col_widths = [1.8 * inch, 2.2 * inch - extra_width * 0.3]
        col_widths.extend([extra_width or 1.0 * inch] * len(detail_cols))
        col_widths.extend([1.7 * inch, 0.8 * inch])

        table_data = [headers]
        for row in rows:
            address_parts = []
            if row.address and row.address != "-":
                address_parts.append(row.address)
            if row.city and row.city != "-":
                address_parts.append(row.city)
            if row.county and row.county != "-":
                county = row.county if "county" in row.county.lower() else f"{row.county} County"
                address_parts.append(county)
            if row.state and row.state != "-":
                address_parts.append(row.state)

            full_address = ", ".join(address_parts) if address_parts else "-"
            extra_values = []
            for col_key, _ in detail_cols:
                if col_key == "site_number":
                    extra_values.append(
                        getattr(row, "site_number", None)
                        or getattr(row, "inventory_class", None)
                        or "-"
                    )
                else:
                    extra_values.append(row.resource_type or "-")

            table_row = [
                Paragraph(row.property_name or "Unnamed Property", self.arch_data_style),
                Paragraph(full_address, self.arch_data_style),
            ]
            table_row.extend(
                Paragraph(value, self.arch_data_style) for value in extra_values
            )
            table_row.extend(
                [
                    Paragraph(row.source or "-", self.arch_data_style),
                    Paragraph(
                        f"{row.distance_miles:.1f}" if row.distance_miles else "-",
                        self.arch_data_style,
                    ),
                ]
            )
            table_data.append(table_row)

        table = Table(table_data, colWidths=col_widths, repeatRows=1)
        table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 5),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ('LEFTPADDING', (0, 0), (-1, -1), 3),
            ('RIGHTPADDING', (0, 0), (-1, -1), 3),
            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
            ('FONTSIZE', (0, 0), (-1, -1), 9),
        ]))

        # Table caption registered in the LOT, above the table.
        table_number = self.state_manager.add_table(key, title, self.get_section_name())
        table_caption = Paragraph(f"{table_number}: {title}", self.styles['TableCaption'])
        table_caption._bookmark_key = f"table_{key}"
        table_caption._bookmark_type = "table"
        return [table_caption, Spacer(1, 0.1 * inch), table]

    def _dataset_table_flowables(self, subsection) -> List[Flowable]:
        """One table per dataset of a DDR dataset tab (state T&E, mining, wells)."""
        out: List[Flowable] = []
        page_width = letter[0] - 1.5*inch
        for index, dataset in enumerate(subsection.datasetTables or []):
            rows = dataset.get("table_data") or []
            columns = dataset.get("columns") or []
            if not rows or not columns:
                continue
            headers = [Paragraph(c.get("label", ""), self.header_style) for c in columns]
            table_data = [headers]
            for row in rows:
                cells = []
                for column in columns:
                    value = row.get(column.get("key"))
                    if column.get("key") == "within_site":
                        value = "Yes" if value else "No"
                    elif column.get("key") == "distance_miles":
                        value = f"{float(value):.2f}" if value not in (None, "") else "-"
                    cells.append(Paragraph(_scalar_blank_to_na(value), self.data_style))
                table_data.append(cells)
            table = Table(table_data, colWidths=[page_width / len(columns)] * len(columns), repeatRows=1)
            table.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 6),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
            ]))
            title = dataset.get("title") or subsection.title
            key = f"{subsection.name}_{dataset.get('key') or index}"
            table_number = self.state_manager.add_table(key, title, self.get_section_name())
            caption = Paragraph(f"{table_number}: {title}", self.styles['TableCaption'])
            caption._bookmark_key = f"table_{key}"
            caption._bookmark_type = "table"
            out.extend([caption, Spacer(1, 0.1*inch), table])
            total = int(dataset.get("count") or 0)
            if total > len(rows):
                out.append(Paragraph(
                    f"Showing the {len(rows)} nearest of {total} records; the map shows all records.",
                    self.styles['TableCaption'],
                ))
            out.append(Spacer(1, 0.15*inch))
        return out

    def process_section(self, section: Section) -> List[Flowable]:
        """Process Environmental Due Diligence section with EXACT reports.py logic"""
        logger.info("=== ENVIRONMENTAL DUE DILIGENCE PROCESSOR - EXACT LEGACY LOGIC ===")
        
        env_content = []
        
        # Add numbered section title (using state manager)
        section_title = self.add_section_title()
        section_title._bookmark_key = f"section_{self.get_section_name()}"
        section_title._bookmark_type = "section"
        env_content.append(section_title)
        
        # Add environmental due diligence description (EXACT from reports.py)
        env_description = ("Assessing wetlands, flood lands, and environmental due diligence is vital for a ground mount solar PV "
                          "project installation. Wetland and Foodland assessments are crucial to ensure compliance with "
                          "environmental regulations, protect local ecosystems, and mitigate potential flooding risks. The following "
                          "section covers desktop based environmental due diligence for the proposed land parcels.")
        env_content.append(Paragraph(env_description, self.styles['DefinitionParagraph']))
        env_content.append(Spacer(1, 0.1*inch))
        
        # Process each environmental subsection (EXACT from reports.py logic)
        if section.subsections:
            for i, subsection in enumerate(section.subsections):
                # Map subsection names to user-friendly titles (in proper order - FEMA moved to position 3)
                subsection_titles = {
                    "federal-wetlands": "Federal Wetlands",
                    "state-wetlands": "State Wetlands", 
                    "fema-flood": "FEMA Flood Hazards",  # Moved to position 3
                    "te-species": "Threatened & Endangered Species",  # Now position 4
                    "archaeological": "Archaeological Sites",  # Now position 5
                    "conservation": "Conservation Easements",  # Position 6
                    "land-cover": "Land Cover",
                    "cropland": "Cropland",
                }
                
                # Get user-friendly title
                display_title = subsection_titles.get(subsection.name, subsection.title)
                
                # Add numbered subsection title
                subsection_title = self.add_numbered_subsection(display_title)
                subsection_paragraph = Paragraph(subsection_title, self.subsection_style)
                subsection_paragraph._bookmark_key = f"subsection_{self.get_section_name()}_{self.subsection_counter}"
                subsection_paragraph._bookmark_type = "subsection"
                env_content.append(subsection_paragraph)
                
                # Add environmental analysis summary aligned with table/map data
                if subsection.datasetTables is not None and subsection.environmentalData:
                    # DDR dataset tabs already carry copy that matches their tables.
                    analysis_text = subsection.environmentalData.analysis_summary or ""
                else:
                    analysis_text = resolve_environmental_analysis_text(subsection)
                env_content.append(Paragraph(analysis_text, self.styles['DefinitionParagraph']))
                
                env_content.append(Spacer(1, 0.2*inch))
                
                # Add map screenshot (consistent sizing with other sections)
                if subsection.screenshot:
                    img_stream = self.decode_and_save_image(subsection.screenshot)
                    if img_stream:
                        page_width = letter[0] - 1.5*inch  # Account for margins (consistent with other sections)
                        scale_factor = page_width / TARGET_WIDTH
                        scaled_height = TARGET_HEIGHT * scale_factor
                        
                        img = Image(img_stream, width=page_width, height=scaled_height)
                        env_content.append(img)
                        
                        # Add figure caption and register in LOF
                        map_title = (
                            "National Register of Historic Places Map"
                            if subsection.name == "archaeological"
                            else f"{display_title} Map"
                        )
                        figure_number = self.state_manager.add_figure(f"{subsection.name}_map", map_title, self.get_section_name())
                        caption = f"{figure_number}: {map_title}"
                        figure_caption = Paragraph(caption, self.styles['FigureCaption'])
                        figure_caption._bookmark_key = f"figure_{subsection.name}_map"
                        figure_caption._bookmark_type = "figure"
                        env_content.append(figure_caption)
                        env_content.append(Spacer(1, 0.1*inch))

                if subsection.name == "archaeological" and getattr(subsection, "secondaryScreenshot", None):
                    state_img = self.decode_and_save_image(subsection.secondaryScreenshot)
                    if state_img:
                        page_width = letter[0] - 1.5*inch
                        scale_factor = page_width / TARGET_WIDTH
                        scaled_height = TARGET_HEIGHT * scale_factor
                        env_content.append(Image(state_img, width=page_width, height=scaled_height))
                        figure_number = self.state_manager.add_figure(
                            "archaeological_state_map",
                            "State Historic Inventory Map",
                            self.get_section_name(),
                        )
                        caption = f"{figure_number}: State Historic Inventory Map"
                        figure_caption = Paragraph(caption, self.styles['FigureCaption'])
                        figure_caption._bookmark_key = "figure_archaeological_state_map"
                        figure_caption._bookmark_type = "figure"
                        env_content.append(figure_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                
                # Add environmental table data if present (EXACT from reports.py)
                if subsection.name == "te-species":
                    # Check if we have table data to display  
                    if subsection.teSpeciesTableData:
                        # T&E Species table (EXACT from reports.py)
                        headers = [Paragraph(h, self.header_style) for h in 
                                 ["Common Name", "Scientific Name", "Species Code", "VIP Code", "Distance (miles)"]]
                        col_widths = [1.5*inch, 1.8*inch, 1*inch, 0.8*inch, 1.2*inch]
                        
                        table_data = [headers]
                        
                        for row in subsection.teSpeciesTableData:
                            table_row = [
                                Paragraph(row.common_name, self.data_style),
                                Paragraph(row.scientific_name or "NA", self.data_style),
                                Paragraph(row.species_code or "NA", self.data_style),
                                Paragraph(row.vip_code or "NA", self.data_style),
                                Paragraph(f"{row.distance_miles:.2f}" if row.distance_miles else "-", self.data_style)
                            ]
                            table_data.append(table_row)
                        
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        
                        # Add table caption and register in LOT (ABOVE table)
                        table_number = self.state_manager.add_table("te_species", "Threatened & Endangered Species", self.get_section_name())
                        caption = f"{table_number}: Threatened & Endangered Species"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_te_species"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)
                    # else: No table data - no need for message
                
                elif subsection.name == "archaeological":
                    # National and state inventories are reported as separate
                    # items; a level with no sites gets no heading or table.
                    rows = subsection.archaeologicalTableData or []
                    env_content.extend(
                        self._archaeological_table_flowables(
                            [r for r in rows if (r.source or "") == NRHP_SOURCE],
                            "National Register of Historic Places Sites",
                            "archaeological_sites_national",
                        )
                    )
                    env_content.extend(
                        self._archaeological_table_flowables(
                            [r for r in rows if (r.source or "") != NRHP_SOURCE],
                            "State Historic Inventory Sites",
                            "archaeological_sites_state",
                        )
                    )
                
                elif subsection.name == "conservation":
                    # Check if we have table data to display
                    if subsection.conservationTableData:
                        # Conservation table (optimized - removed County/State, Acres, and Term columns)
                        headers = [Paragraph(h, self.header_style) for h in [
                            "Site Name", "Holder", "Purpose", "Duration", "Type", "Distance (mi)", "Year Est."
                        ]]
                        col_widths = [1.5*inch, 2.0*inch, 1.0*inch, 1.0*inch, 0.7*inch, 1.0*inch, 0.7*inch]
                        
                        table_data = [headers]
                        
                        for row in subsection.conservationTableData:
                            table_row = [
                                Paragraph(row.site_name, self.data_style),
                                Paragraph(row.esmt_holder_name or "NA", self.data_style),
                                Paragraph(row.esmt_purpose or "UNK", self.data_style),
                                Paragraph(row.esmt_duration or "NA", self.data_style),
                                Paragraph(row.esmt_holder_type or "NA", self.data_style),
                                Paragraph(f"{row.distance_miles:.2f}" if row.distance_miles else "-", self.data_style),
                                Paragraph(row.year_est or "NA", self.data_style)
                            ]
                            table_data.append(table_row)
                        
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        
                        # Add table caption and register in LOT (ABOVE table)
                        table_number = self.state_manager.add_table("conservation_easements", "Conservation Easements", self.get_section_name())
                        caption = f"{table_number}: Conservation Easements"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_conservation_easements"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)
                    # else: No table data - no need for message
                
                elif subsection.name == "land-cover":
                    if subsection.landCoverTableData:
                        headers = [Paragraph(h, self.header_style) for h in [
                            "Class", "Acres", "Percent of Land"
                        ]]
                        col_widths = [3.5*inch, 1.5*inch, 1.5*inch]
                        table_data = [headers]
                        for row in subsection.landCoverTableData:
                            table_data.append([
                                Paragraph(row.class_name or "-", self.data_style),
                                Paragraph(row.acres or "-", self.data_style),
                                Paragraph(row.percentage or "-", self.data_style),
                            ])
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        table_number = self.state_manager.add_table("land_cover", "Land Cover", self.get_section_name())
                        caption = f"{table_number}: Land Cover"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_land_cover"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)

                elif subsection.name == "cropland":
                    if subsection.croplandTableData:
                        headers = [Paragraph(h, self.header_style) for h in [
                            "Class", "Acres", "Percent of Land"
                        ]]
                        col_widths = [3.5*inch, 1.5*inch, 1.5*inch]
                        table_data = [headers]
                        for row in subsection.croplandTableData:
                            table_data.append([
                                Paragraph(row.class_name or "-", self.data_style),
                                Paragraph(row.acres or "-", self.data_style),
                                Paragraph(row.percentage or "-", self.data_style),
                            ])
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        table_number = self.state_manager.add_table("cropland", "Cropland", self.get_section_name())
                        caption = f"{table_number}: Cropland"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_cropland"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)

                elif subsection.name == "fema-flood":
                    # Check if we have table data to display
                    if subsection.femaFloodTableData:
                        # FEMA Flood Zones table (updated to match simplified frontend)
                        headers = [Paragraph(h, self.header_style) for h in [
                            "Flood Zone", "Zone Type", "Acres", "Percent of Land"
                        ]]
                        col_widths = [1.0*inch, 3.0*inch, 1.5*inch, 1.5*inch]
                        
                        table_data = [headers]
                        
                        for row in subsection.femaFloodTableData:
                            table_row = [
                                Paragraph(_scalar_blank_to_na(row.fld_zone) or "NA", self.data_style),
                                Paragraph(_scalar_blank_to_na(row.zone_subty) or "Not Available", self.data_style),
                                Paragraph(_scalar_blank_to_na(row.acres) or "NA", self.data_style),
                                Paragraph(_scalar_blank_to_na(row.percentage) or "NA", self.data_style)
                            ]
                            table_data.append(table_row)
                        
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        
                        # Add table caption and register in LOT (ABOVE table)
                        table_number = self.state_manager.add_table("fema_flood_zones", "FEMA Flood Zones", self.get_section_name())
                        caption = f"{table_number}: FEMA Flood Zones"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_fema_flood_zones"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)
                    # else: No table data - no need for message
                
                elif subsection.name == "federal-wetlands":
                    # Check if we have table data to display
                    if subsection.federalWetlandsTableData:
                        # Federal Wetlands table (EXACT from reports.py)
                        headers = [Paragraph(h, self.header_style) for h in [
                            "Wetland Code", "Wetland Type", "State"
                        ]]
                        col_widths = [2.0*inch, 3.0*inch, 1.5*inch]
                        
                        table_data = [headers]
                        
                        for row in subsection.federalWetlandsTableData:
                            table_row = [
                                Paragraph(row.wetland_code or "-", self.data_style),
                                Paragraph(row.wetland_type or "-", self.data_style),
                                Paragraph(row.state or "-", self.data_style)
                            ]
                            table_data.append(table_row)
                        
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        
                        # Add table caption and register in LOT (ABOVE table)
                        table_number = self.state_manager.add_table("federal_wetlands", "Federal Wetlands", self.get_section_name())
                        caption = f"{table_number}: Federal Wetlands"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_federal_wetlands"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)
                    # else: No table data - no need for message
                
                elif subsection.name == "state-wetlands":
                    # Check if we have table data to display
                    if subsection.stateWetlandsTableData:
                        # State Wetlands table (EXACT from reports.py)
                        headers = [Paragraph(h, self.header_style) for h in [
                            "Wetland Code", "Wetland Type", "State"
                        ]]
                        col_widths = [2.0*inch, 3.0*inch, 1.5*inch]
                        
                        table_data = [headers]
                        
                        for row in subsection.stateWetlandsTableData:
                            table_row = [
                                Paragraph(row.wetland_code or "-", self.data_style),
                                Paragraph(row.wetland_type or "-", self.data_style),
                                Paragraph(row.state or "-", self.data_style)
                            ]
                            table_data.append(table_row)
                        
                        table = Table(table_data, colWidths=col_widths, repeatRows=1)
                        table.setStyle(TableStyle([
                            ('BACKGROUND', (0, 0), (-1, 0), HexColor('#0F9ED5')),
                            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
                            ('FONTNAME', (0, 0), (-1, 0), 'AvenirNext-Bold'),
                            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                            ('TOPPADDING', (0, 0), (-1, -1), 6),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                            ('GRID', (0, 0), (-1, -1), 0.5, HexColor('#BFBFBF')),
                            ('LINEBELOW', (0, 0), (-1, 0), 1, HexColor('#BFBFBF')),
                        ]))
                        
                        # Add table caption and register in LOT (ABOVE table)
                        table_number = self.state_manager.add_table("state_wetlands", "State Wetlands", self.get_section_name())
                        caption = f"{table_number}: State Wetlands"
                        table_caption = Paragraph(caption, self.styles['TableCaption'])
                        table_caption._bookmark_key = "table_state_wetlands"
                        table_caption._bookmark_type = "table"
                        env_content.append(table_caption)
                        env_content.append(Spacer(1, 0.1*inch))
                        env_content.append(table)
                    # else: No table data - no need for message
                
                if subsection.datasetTables:
                    env_content.extend(self._dataset_table_flowables(subsection))

                # Subsections flow on (no page per subsection); headings stay with their content.
                if i < len(section.subsections) - 1:
                    env_content.append(Spacer(1, 0.2*inch))
                elif env_content and isinstance(env_content[-1], Table):
                    env_content.append(Spacer(1, 0.1*inch))
            
            # Add consolidated disclaimer at the end of the Environmental Due Diligence section
            env_content.append(Spacer(1, 0.3*inch))
            disclaimer = ("Note: Wetlands, floodlands, and other environmental constraints identified in this analysis "
                         "are considered as unusable areas in the constraint map analysis and buildable area calculations "
                         "for system design and energy yield projections. However, with proper permits and conditional "
                         "use cases, these areas may be utilized for solar development subject to regulatory approval.")
            
            # Use italic style for the disclaimer note
            italic_style = ParagraphStyle(
                'DisclaimerStyle',
                parent=self.styles['DefinitionParagraph'],
                fontName='AvenirNext-Italic',
                fontSize=10,
                leading=12,
                alignment=TA_JUSTIFY,
                leftIndent=0.25*inch,
                rightIndent=0.25*inch,
                spaceBefore=6,
                spaceAfter=6
            )
            env_content.append(Paragraph(disclaimer, italic_style))
        
        logger.info(f"=== ENVIRONMENTAL DUE DILIGENCE COMPLETED - {len(env_content)} content items ===")
        return env_content 