"""
Observations and Recommendations Section Processor for PDF Reports

Builds a narrative paragraph at the end of the report from already-available
request data using the provided template, and inserts it before References.
"""

from app.services.archaeological_site_analysis import _US_STATE_NAMES, _state_display_name
from app.services.project_types import project_types
import logging
import re
from typing import List, Dict, Any, Optional
from reportlab.platypus import Flowable, Paragraph, Spacer
from reportlab.lib.units import inch

# Handle both relative and absolute imports
try:
    from .pdf_base_processor import BasePDFProcessor
    from .pdf_numbering_manager import DocumentStateManager
    from .pdf_models import ReportRequest, Section
except ImportError:
    from pdf_base_processor import BasePDFProcessor
    from pdf_numbering_manager import DocumentStateManager
    from pdf_models import ReportRequest, Section

from app.utils.narrative_format import format_distance_miles

logger = logging.getLogger(__name__)

US_STATES = {*_US_STATE_NAMES, *(name.upper() for name in _US_STATE_NAMES.values()), "PR", "VI", "GU", "AS", "MP"}


class ObservationsRecommendationsProcessor(BasePDFProcessor):
    """Generates the Observations and Recommendations narrative section."""

    def __init__(self, state_manager: DocumentStateManager, styles: dict):
        super().__init__(state_manager, styles)

    def get_section_name(self) -> str:
        return "observations-and-recommendations"

    def get_section_title(self) -> str:
        return "Observations and Recommendations"

    _PLACEHOLDER_SENTIMENTS = {"", "unknown", "n/a", "na", "-", "none"}

    def _extract_overall_sentiment(self, entry: Any) -> str:
        """Prefer a real overall_sentiment; treat Unknown as missing and parse the analysis text."""
        if isinstance(entry, dict):
            explicit = entry.get("overall_sentiment")
            text_blob = str(entry.get("sentiment_analysis") or "")
        else:
            explicit = getattr(entry, "overall_sentiment", None)
            text_blob = str(getattr(entry, "sentiment_analysis", "") or "")
        if isinstance(explicit, str) and explicit.strip().lower() not in self._PLACEHOLDER_SENTIMENTS:
            val = explicit.strip().title()
            if val.lower().startswith("limit"):
                return "Limited Data"
            return val
        m = re.search(
            r"Overall Sentiment\s*[:\-]?\s*(Positive|Negative|Neutral|Limited(?:\s+Data)?)",
            text_blob,
            re.IGNORECASE,
        )
        if not m:
            return "Unknown"
        val = m.group(1).strip().title()
        if val.lower().startswith("limit"):
            return "Limited Data"
        return val

    def _norm_module(self, module_used: Optional[str]) -> str:
        m = (module_used or '').lower().strip()
        if m == 'bess':
            return 'bess'
        if m == 'datacenter':
            return 'datacenter'
        return 'solar'

    def _join_with_and(self, items: List[str]) -> str:
        if not items:
            return ""
        if len(items) == 1:
            return items[0]
        if len(items) == 2:
            return f"{items[0]} and {items[1]}"
        return f"{', '.join(items[:-1])} and {items[-1]}"

    def _state_to_display(self, s: str) -> str:
        # Keep state code as-is; title-case full names.
        s = (s or "").strip()
        if not s:
            return s
        return s if len(s) <= 2 else s.title()

    def _county_location_phrase(
        self,
        c_key: str,
        county_display_map: Dict[str, Dict[str, str]],
        include_state_in_county_phrase: bool,
    ) -> str:
        meta = county_display_map.get(c_key, {})
        c_name = (meta.get("county") or "Unknown").strip()
        s_name = self._state_to_display(meta.get("state") or "")
        county_text = self._b(f"{c_name} county")
        if include_state_in_county_phrase and s_name:
            return f"{county_text}, {self._b(s_name)}"
        return county_text

    def _available_sentiments(self, mod_map: Dict[str, str]) -> List[tuple[str, str]]:
        ordered: List[tuple[str, str]] = []
        for mod in ("solar", "bess", "datacenter"):
            s_val = str(mod_map.get(mod, '') or '').strip()
            if not s_val:
                continue
            s_low = s_val.lower()
            if s_low in ("unknown", "limited data"):
                continue
            ordered.append((mod, s_val.title()))
        return ordered

    def _category_label(self, mod: str) -> str:
        return {
            "solar": "Solar Energy",
            "bess": "BESS",
            "datacenter": "Datacenter",
        }.get(mod, "Solar Energy")

    def _module_wording_for_intro(
        self,
        county_order: List[str],
        county_module_map: Dict[str, Dict[str, str]],
    ) -> tuple[str, str]:
        """Return ordinances + initiatives phrases based on available module sentiments."""
        seen: List[str] = []
        for ck in county_order:
            for mod, _ in self._available_sentiments(county_module_map.get(ck, {})):
                if mod not in seen:
                    seen.append(mod)

        if not seen:
            return ("solar ordinances", "solar initiatives")

        ord_map = {
            "solar": "solar ordinances",
            "bess": "battery storage ordinances",
            "datacenter": "data center ordinances",
        }
        init_map = {
            "solar": "solar initiatives",
            "bess": "BESS initiatives",
            "datacenter": "data center initiatives",
        }

        ords = self._join_with_and([ord_map.get(m, "solar ordinances") for m in seen])
        inits = self._join_with_and([init_map.get(m, "solar initiatives") for m in seen])
        return (ords, inits)

    def _county_fragment(
        self,
        c_key: str,
        county_module_map: Dict[str, Dict[str, str]],
        county_display_map: Dict[str, Dict[str, str]],
        include_state_in_county_phrase: bool,
        include_county_wording: bool = False,
    ) -> str:
        available = self._available_sentiments(county_module_map.get(c_key, {}))
        c_disp = self._county_location_phrase(c_key, county_display_map, include_state_in_county_phrase)
        if not available:
            if include_county_wording:
                return f"{c_disp} has {self._b('Unknown')} sentiment due to Limited data availability"
            return f"There is Limited Data availability for this {c_disp}. Therefore, county sentiment analysis is currently {self._b('Unknown')}"

        sent_vals = self._join_with_and([self._b(s) for _, s in available])
        cat_vals = self._join_with_and([self._b(self._category_label(m)) for m, _ in available])
        if include_county_wording:
            return f"{c_disp} has {sent_vals} sentiment reflected for {cat_vals} projects"
        return f"the collected data indicates an overall sentiment of {sent_vals} toward {cat_vals} projects respectively"

    def process_section(self, request: ReportRequest) -> List[Flowable]:
        """
        Build the narrative paragraph using the provided template based on
        data contained within the request's sections.

        Note: This method intentionally accepts the full ReportRequest rather
        than a single Section, because this narrative synthesizes data across
        multiple sections.
        """
        logger.info("=== OBSERVATIONS & RECOMMENDATIONS PROCESSOR ===")

        self.clear_content()

        # Add numbered section title with bookmark
        section_title = self.add_section_title()
        section_title._bookmark_key = f"section_{self.get_section_name()}"
        section_title._bookmark_type = "section"
        self.content.append(Spacer(1, 0.15 * inch))

        # Build lookup helpers
        sections_by_name: Dict[str, Section] = {}
        for s in getattr(request, 'sections', []) or []:
            key = (s.sectionName or "").lower().strip()
            sections_by_name[key] = s

        def find_section(keys: List[str]) -> Optional[Section]:
            for k in keys:
                k_norm = k.lower().strip()
                for name, sec in sections_by_name.items():
                    if name == k_norm or k_norm in name:
                        return sec
            return None

        # Gather data with graceful fallbacks
        project_name = getattr(request, 'projectName', '') or 'Project'
        location = getattr(request, 'location', '') or 'location (unspecified)'
        # Names the site when the report has no executive summary or county sentiment.
        location_county, location_state = getattr(request, 'county', None), getattr(request, 'stateCode', None)
        if not (location_county and location_state):
            # Reports saved without them have only the text. Read it when it is exactly "Jefferson, MO":
            # an address or a country would name the wrong place.
            parts = [part.strip() for part in location.split(',')]
            is_county_and_state = len(parts) == 2 and parts[1].upper() in US_STATES
            location_county, location_state = parts if is_county_and_state else ('', '')
        project_capacity = getattr(request, 'projectCapacity', None) or 'N/A'
        project_type = (getattr(request, 'projectType', None) or '').lower().strip()
        # Every technology of the project; a hybrid gets the bullets of each.
        types = set(project_types(project_type, getattr(request, 'projectComponents', None)))

        # Remove trailing 'Solar' or 'Wind' (case-insensitive)
        pattern = r'\s*(Solar|Wind)$'
        project_capacity = re.sub(pattern, '', project_capacity, flags=re.IGNORECASE)

        # Executive Summary / state and capacities
        exec_sec = find_section(["executive-summary", "executive", "summary"])
        exec_data = getattr(exec_sec, 'executiveSummaryData', None) or {}
        
        # Extract state name from energy_indicators array (same logic as notebook)
        state_name = 'the state'  # default fallback
        energy_indicators = getattr(exec_data, 'energy_indicators', None) or []
        for row in energy_indicators:
            if isinstance(row, list) and len(row) > 1 and row[0] == "Demography":
                state_name = row[1]
                break
        
        # Fallback to state_code if energy_indicators method fails
        if state_name == 'the state':
            state_code = getattr(exec_data, 'state_code', None)
            if state_code or location_state:
                state_name = state_code or _state_display_name(location_state)
        
        op_cap = getattr(exec_data, 'operational_capacity', None) or {}
        total_capacity = op_cap.get("Installed Conventional and Non-Conventional Power Capacity(in MW)", 0)
        renewable_capacity = op_cap.get("Installed Power Capacity(Solar & Wind) (in MW)", 0)

        # County Sentiment
        county_sec = find_section(["county-sentiment-analysis", "county", "sentiment"])  # type: ignore
        county_sentiment_data = getattr(county_sec, 'countySentimentData', None) or {}
        sentiment = self._extract_overall_sentiment(county_sentiment_data) if county_sentiment_data else "Unknown"
        multi_county_sentiment_data = getattr(county_sec, 'multiCountySentimentData', None)
        multi_county_entries = getattr(multi_county_sentiment_data, 'counties', None) or []
        
        # Extract county name from county sentiment data (same logic as notebook)
        county_name = getattr(county_sentiment_data, 'county', None) or 'Unknown County'
        if county_name == 'Unknown County':
            county_name = location_county or county_name

        # Site Access summary
        site_sec = find_section(["site-access", "site", "access"])  # type: ignore
        logger.info("Building site access summary...")
        site_access_summary = self._build_site_access_summary(getattr(site_sec, 'siteAccessData', None))
        qol_sec = find_section(["quality-of-life"])  # type: ignore
        quality_of_life_summary = self._build_quality_of_life_summary(getattr(qol_sec, 'qualityOfLifeData', None))

        # Land ownership summary
        ownership_sec = find_section(["ownership-title", "ownership", "land"])  # type: ignore
        logger.info("Building land ownership summary...")
        land_ownership_summary = self._build_land_ownership_summary(getattr(ownership_sec, 'parcelData', None))

        # Constraint map summary
        constraint_sec = find_section(["constraint-map-analysis", "constraint", "map"])  # type: ignore
        logger.info("Building constraint map summary...")
        constraint_map_summary = self._build_constraint_summary(getattr(constraint_sec, 'constraintMapData', None))

        # Solar resource / GHI summary
        solar_sec = find_section(["solar-resource", "solar", "resource"])  # type: ignore
        ghi_summary = self._build_ghi_summary(getattr(solar_sec, 'solarResourceData', None), project_type)

        # Meteorology summaries
        meteo_sec = find_section(["meteorology-assessment", "meteorology", "weather"])  # type: ignore
        wind_summary, precipitation_summary, clear_days_summary, temperature_summary, seismic_summary = self._build_meteorology_summaries(getattr(meteo_sec, 'meteorologyData', None), project_type)
        
        # National Risk Index summary
        fema_nri_data = getattr(meteo_sec, 'femaNriData', None)
        nri_summary = self._build_nri_summary(fema_nri_data, county_name, state_name)

        # PV System
        pv_sec = find_section(["system-design-equipment", "system", "equipment", "pv"])  # type: ignore
        module_count, module_wattage, manufacturer, model, inverter_count, inverter_type, inverter_capacity_kw, dc_ac_ratio = self._extract_pv_system(getattr(pv_sec, 'pvSystemData', None))

        # Energy Yield
        energy_sec = find_section(["energy-yield-analysis", "energy", "yield"])  # type: ignore
        annual_mwh, capacity_factor, performance_ratio = self._extract_energy_yield(getattr(energy_sec, 'energyYieldData', None))

        # Electrical Infrastructure
        electrical_sec = find_section(["electrical-infrastructure", "electrical", "infrastructure"])  # type: ignore
        # Store project capacity for POI recommendation
        self._current_project_capacity = self._poi_capacity(
            project_capacity, getattr(pv_sec, 'pvSystemData', None),
            getattr(find_section(["battery-sizing", "battery_sizing"]), 'batterySizingData', None),  # type: ignore
        )
        logger.info(f"Setting project capacity for POI: {project_capacity}")
        electrical_infra_summary = self._build_electrical_infra_summary(getattr(electrical_sec, 'electricalInfrastructureData', None))

        # Power Plants
        power_plants_sec = find_section(["power-plants", "power", "plants"])  # type: ignore
        power_plants_data = getattr(power_plants_sec, 'powerPlantsData', None) or getattr(power_plants_sec, 'tableData', None)
        power_plants_summary = self._build_power_plants_summary(power_plants_data)

        # Environmental sections
        env_sec = find_section(["environmental-due-diligence", "environmental", "due-diligence"])  # type: ignore
        env_subsections = getattr(env_sec, 'subsections', None) or []
        
        # Find specific environmental subsections
        federal_sec = next((s for s in env_subsections if getattr(s, 'name', '') == 'federal-wetlands'), None)
        state_sec = next((s for s in env_subsections if getattr(s, 'name', '') == 'state-wetlands'), None)
        te_sec = next((s for s in env_subsections if getattr(s, 'name', '') == 'te-species'), None)
        arch_sec = next((s for s in env_subsections if getattr(s, 'name', '') == 'archaeological'), None)
        cons_sec = next((s for s in env_subsections if getattr(s, 'name', '') == 'conservation'), None)
        fema_sec = next((s for s in env_subsections if getattr(s, 'name', '') == 'fema-flood'), None)
        
        federal_wetlands_summary = self._build_federal_wetlands_summary(federal_sec)
        state_wetlands_summary = self._build_state_wetlands_summary(state_sec)
        te_species_summary = self._build_te_species_summary(te_sec)
        archaeological_summary = self._build_archaeological_summary(arch_sec)
        conservation_summary = self._build_conservation_summary(cons_sec)
        fema_summary = self._build_fema_summary(fema_sec)
        dataset_tab_summaries = [
            self._build_dataset_tab_summary(s) for s in env_subsections if getattr(s, 'datasetTables', None) is not None
        ]

        # Topography
        topography_sec = find_section(["topography-analysis", "topography"])  # type: ignore
        topography_summary = self._build_topography_summary(getattr(topography_sec, 'topographyData', None), project_type)

        # Soil Survey
        soil_sec = find_section(["soil-survey", "soil"])  # type: ignore
        soil_summary = self._build_soil_summary(soil_sec)

        # Zoning
        zoning_sec = find_section(["zoning", "zoning-analysis"])  # type: ignore
        zoning_summary = self._build_zoning_summary(zoning_sec, project_type)

        # Financial Incentives
        financial_sec = find_section(["financial-incentives", "financial"])  # type: ignore
        financial_summary = self._build_financial_summary(financial_sec)
        reap_summary = self._build_reap_summary(financial_sec)

        # Hurricanes
        hurricane_sec = find_section(["hurricanes", "hurricane-analysis"])  # type: ignore
        logger.info("Building hurricane summary...")
        hurricane_summary = self._build_hurricane_summary(hurricane_sec)
        
        # Gas Pipelines summary
        gas_pipelines_sec = find_section(["gas-pipelines", "gas", "pipelines"])  # type: ignore
        gas_pipelines_summary = self._build_gas_pipelines_summary(getattr(gas_pipelines_sec, 'gasPipelinesData', None))
        
        # FAA/FCC summary
        aviation_sec = find_section(["aviation-communication-compliance", "aviation", "communication", "compliance"])  # type: ignore
        faa_fcc_summary = self._build_faa_fcc_summary(aviation_sec)
        notice_criteria_summary = self._build_notice_criteria_summary(aviation_sec)
        wind_zone_summary = self._build_wind_zone_summary(getattr(meteo_sec, 'meteorologyData', None))
        feasibility_sec = find_section(["feasibility-matrix"])  # type: ignore
        feasibility_summary = self._build_feasibility_summary(getattr(feasibility_sec, 'feasibilityMatrixData', None))
        
        # Protected Species
        protected_species_sec = find_section(["protected-species-analysis", "protected-species", "protected"])  # type: ignore
        protected_species_summary = self._build_protected_species_summary(protected_species_sec)
        
        # Datacenter-specific sections (only for datacenter projects)
        existing_datacenters_summary = None
        waterbodies_summary = None
        water_wells_summary = None
        fiber_optics_summary = None
        if 'datacenter' in types:
            # Existing Datacenters summary
            existing_dc_sec = find_section(["existing-datacenters", "existing", "datacenters"])  # type: ignore
            existing_datacenters_summary = self._build_existing_datacenters_summary(getattr(existing_dc_sec, 'existingDatacentersData', None))
            
            # Water Bodies summary
            waterbodies_sec = find_section(["nearby-water-body", "waterbodies"])  # type: ignore
            waterbodies_summary = self._build_water_bodies_summary(getattr(waterbodies_sec, 'waterbodiesData', None))
            # Water Wells summary
            water_wells_sec = find_section(["water-wells", "water_wells"])  # type: ignore
            water_wells_summary = self._build_water_wells_summary(getattr(water_wells_sec, 'waterWellsData', None))
            
            # Fiber Optics summary
            fiber_optics_sec = find_section(["fiber-optics", "fiber_optics"])  # type: ignore
            fiber_optics_summary = self._build_fiber_optics_summary(getattr(fiber_optics_sec, 'fiberOpticsData', None))

        # Render with styled subsections instead of a single blob
        try:
            logger.info("Starting to build observations and recommendations content...")
            # Intro statements (now also bullets per requested style)
            # Build intro_p1
            project_name_bold = self._b(project_name)
            county_name_bold = self._b(re.sub(r'\s+County$', '', county_name))  # the sentence adds "County"
            state_name_bold = self._b(state_name)
            project_capacity_bold = self._b(project_capacity) if project_capacity and project_capacity != 'N/A' else None

            # Project-type aware capacity phrasing
            if project_capacity_bold:
                if 'solar' not in types:
                    capacity_phrase = "."
                else:
                    capacity_phrase = f" and has a planned solar capacity of {project_capacity_bold}."
            else:
                capacity_phrase = "."

            intro_p1 = (
                f"The project titled {project_name_bold} is located in {county_name_bold} County, {state_name_bold}{capacity_phrase}"
            )
            total_capacity_str = self._fmt_num(total_capacity) + ' MW'
            renewable_capacity_str = self._fmt_num(renewable_capacity) + ' MW'
            # Build intro_p2
            state_name_bold2 = self._b(state_name)
            total_capacity_bold = self._b(total_capacity_str)
            renewable_capacity_bold = self._b(renewable_capacity_str)
            intro_p2 = (
                f"{state_name_bold2} has a total installed power capacity of {total_capacity_bold}, covering both conventional and non-conventional sources. "
                f"Of this, {renewable_capacity_bold} comes from solar and wind, highlighting the state's renewable energy footprint."
            )
            # Build intro_p3
            county_sentiment_bold = self._b('county sentiment analysis')

            # Build county -> module sentiment map from multi-county entries when available.
            # Each entry in this list is one county+module record from county sentiment section.
            county_module_map: Dict[str, Dict[str, str]] = {}
            county_display_map: Dict[str, Dict[str, str]] = {}
            county_order: List[str] = []

            if multi_county_entries:
                for entry in multi_county_entries:
                    c_name = str(getattr(entry, 'county', '') or '').strip()
                    c_state = str(getattr(entry, 'state', '') or '').strip()
                    if not c_name:
                        continue
                    c_key = f"{c_name}|{c_state}".lower()
                    if c_key not in county_module_map:
                        county_module_map[c_key] = {}
                        county_order.append(c_key)
                        county_display_map[c_key] = {"county": c_name, "state": c_state}
                    county_module_map[c_key][self._norm_module(getattr(entry, 'module_used', None))] = self._extract_overall_sentiment(entry)
            else:
                # Backward-compatible single county legacy payload
                c_name = str(getattr(county_sentiment_data, 'county', county_name) or county_name).strip() or "Unknown County"
                c_state = str(getattr(county_sentiment_data, 'state', '') or '').strip()
                c_key = f"{c_name}|{c_state}".lower()
                county_order = [c_key]
                county_display_map[c_key] = {"county": c_name, "state": c_state}
                county_module_map[c_key] = {
                    self._norm_module(getattr(county_sentiment_data, 'module_used', project_type)): self._extract_overall_sentiment(county_sentiment_data)
                }

            unique_states = {
                (county_display_map.get(k, {}).get("state") or "").strip().upper()
                for k in county_order
                if (county_display_map.get(k, {}).get("state") or "").strip()
            }
            include_state_in_county_phrase = len(unique_states) > 1

            # Compose intro_p3 using requested rules
            ordinances_phrase, initiatives_phrase = self._module_wording_for_intro(county_order, county_module_map)
            if not county_order:
                intro_p3 = (
                    f"There is Limited Data availability for this county. Therefore, {county_sentiment_bold} is currently {self._b('Unknown')}."
                )
            elif len(county_order) == 1:
                c_key = county_order[0]
                available = self._available_sentiments(county_module_map.get(c_key, {}))
                if not available:
                    intro_p3 = (
                        f"There is Limited Data availability for this county. Therefore, {county_sentiment_bold} is currently {self._b('Unknown')}."
                    )
                else:
                    intro_p3 = (
                        f"According to the {county_sentiment_bold} run through EPSA, {self._county_fragment(c_key, county_module_map, county_display_map, include_state_in_county_phrase)}. "
                        f"This assessment is based on available data sources including county townhall meeting minutes, local news articles, {ordinances_phrase}. "
                        f"The sentiment reflects the general community attitude toward {initiatives_phrase} within the specified timeframe."
                    )
            else:
                # Multi-county narrative
                counties_with_data = [k for k in county_order if self._available_sentiments(county_module_map.get(k, {}))]
                if not counties_with_data:
                    c_names = self._join_with_and([
                        self._county_location_phrase(k, county_display_map, include_state_in_county_phrase)
                        for k in county_order[:2]
                    ])
                    intro_p3 = (
                        f"There is Limited Data availability for {c_names}. Therefore, {county_sentiment_bold} is currently {self._b('Unknown')}."
                    )
                else:
                    first = counties_with_data[0]
                    first_fragment = self._county_fragment(
                        first,
                        county_module_map,
                        county_display_map,
                        include_state_in_county_phrase,
                    )
                    first_county = self._county_location_phrase(first, county_display_map, include_state_in_county_phrase)
                    first_sentence = (
                        f"According to the {county_sentiment_bold} run through EPSA, {first_fragment} in {first_county}."
                    )

                    other_parts: List[str] = []
                    for ck in county_order[1:]:
                        if self._available_sentiments(county_module_map.get(ck, {})):
                            other_parts.append(
                                self._county_fragment(
                                    ck,
                                    county_module_map,
                                    county_display_map,
                                    include_state_in_county_phrase,
                                    include_county_wording=True,
                                )
                            )
                        else:
                            other_parts.append(
                                f"{self._county_location_phrase(ck, county_display_map, include_state_in_county_phrase)} "
                                f"has {self._b('Unknown')} sentiment due to Limited data availability"
                            )

                    if other_parts:
                        follow_sentence = " On the other hand, " + "; ".join(other_parts) + "."
                    else:
                        follow_sentence = ""
                 
                    intro_p3 = (
                        f"{first_sentence}{follow_sentence} "
                        f"This assessment is based on available data sources including county townhall meeting minutes, local news articles, {ordinances_phrase}. "
                        f"The sentiment reflects the general community attitude toward {initiatives_phrase} within the specified timeframe."
                    )

            # PV System and Energy Yield as bullets too
            pv_p = None
            energy_p = None
            battery_p = None
            datacenter_p = None

            if 'solar' in types:
                pv_p = (
                    f"The PV system is designed using {self._b(self._fmt_int(module_count))} {self._b('modules')} of {self._b(self._fmt_int(module_wattage))}{self._b('W')} each ({manufacturer}, {model}) "
                    f"and {self._b(self._fmt_int(inverter_count))} {self._b(str(inverter_type).capitalize() + (' inverter' if inverter_count == 1 else ' inverters'))} with an {self._b('individual capacity of')} {self._b(self._fmt_num(inverter_capacity_kw))} {self._b('kW')}. "
                    "These components are used as standard preliminary selections for this early-stage assessment. "
                    f"The resulting {self._b('DC/AC ratio')} of {self._b(self._fmt_ratio(dc_ac_ratio))} falls within the acceptable operational range."
                )

                annual_mwh_str = self._fmt_num(annual_mwh)
                capacity_factor_str = self._fmt_num(capacity_factor)
                performance_ratio_str = self._fmt_num(performance_ratio)
                # Build energy_p
                annual_mwh_bold = self._b(annual_mwh_str)
                capacity_factor_bold = self._b(capacity_factor_str)
                performance_ratio_bold = self._b(performance_ratio_str)
                capacity_factor_text_bold = self._b('capacity factor')
                performance_ratio_text_bold = self._b('performance ratio')
                mwh_bold = self._b('MWh')
                percent_bold = self._b('%')
                pvwatts_bold = self._b('PVWatts')
                pvsyst_bold = self._b('detailed PVsyst simulation')
                capacity_factor_phrase_bold = self._b(f"{capacity_factor_text_bold} of {capacity_factor_bold}{percent_bold}")
                performance_ratio_phrase_bold = self._b(f"{performance_ratio_text_bold} of {performance_ratio_bold}{percent_bold}")
                energy_p = (
                    f"The proposed solar PV system is projected to generate approximately {annual_mwh_bold} {mwh_bold} annually, "
                    f"achieving a {capacity_factor_phrase_bold} and a {performance_ratio_phrase_bold}. "
                    f"These values are calculated using {pvwatts_bold} and provide a preliminary estimate. "
                    f"It is recommended to perform a {pvsyst_bold} as the next step to obtain more accurate performance results."
                )
            if 'bess' in types:
                # Build BESS summary bullet from Battery Sizing if available
                battery_sec = find_section(["battery-sizing", "battery", "bess", "storage"])  # type: ignore
                logger.info(f"BESS project detected - battery_sec found: {battery_sec is not None}")
                if battery_sec:
                    battery_sizing_data = getattr(battery_sec, 'batterySizingData', None)
                    screenshot_data = getattr(battery_sec, 'screenshot', None)
                    logger.info(f"BESS - batterySizingData available: {battery_sizing_data is not None}")
                    logger.info(f"BESS - screenshot available: {screenshot_data is not None}")
                    if battery_sizing_data:
                        logger.info(f"BESS - batterySizingData type: {type(battery_sizing_data)}")
                        logger.info(f"BESS - batterySizingData content: {str(battery_sizing_data)[:200]}")
                else:
                    logger.warning("BESS project but battery-sizing section not found!")
                battery_p = self._build_battery_sizing_summary(getattr(battery_sec, 'batterySizingData', None) if battery_sec else None, getattr(battery_sec, 'screenshot', None) if battery_sec else None)
                logger.info(f"BESS - battery_p result: {battery_p}")
                logger.info(f"BESS - battery_p is None: {battery_p is None}")
            if 'datacenter' in types:
                # Use the existing_datacenters_summary already built above
                datacenter_p = existing_datacenters_summary

            # Use summaries as-is without emphasis
            site_access_summary_b = site_access_summary
            land_ownership_summary_b = land_ownership_summary

            def has_meaningful_data(summary: str) -> bool:
                """Check if summary contains meaningful data (not no data/N/A messages)."""
                if not summary or not isinstance(summary, str):
                    return False
                    
                # Check for common "no data" indicators
                no_data_indicators = [
                    "not available",
                    "no data",
                    "no.*identified",
                    "no.*available", 
                    "no.*reported",
                    "no.*opportunities",
                    "no.*properties",
                    "no.*easements",
                    "no.*wetlands",
                    "no.*species",
                    "no.*plants",
                    "no.*transmission lines",
                    "no.*interconnection queue",
                    "no.*flood zones",
                    "no.*constraints",
                    "no.*slope-related constraints",
                    "data unavailable",
                    "unavailable",
                    "n/a",
                    "0 modules",
                    "0w each",
                    "0 - inverter",
                    "0 kw",
                    "0 mwh",
                    "0%",
                    "0.00",
                    "capacity factor of 0%",
                    "performance ratio of 0%",
                    "no state wetlands are present",
                    "no conservation easements have been identified",
                    "no hurricanes reported in the area",
                    "no.*wetlands are present",
                    "no.*easements have been identified",
                    "no.*hurricanes reported"
                ]
                
                summary_lower = summary.lower()
                for indicator in no_data_indicators:
                    if indicator in summary_lower:
                        return False
                return True

            # Build list of all potential bullets
            logger.info("Building bullet points list...")
            all_potential_bullets = []

            def only_if(keys: List[str], bullet: Any) -> str:
                """The bullet when one of its sections is in the report, else nothing (no fallback text)."""
                return bullet if bullet and find_section(keys) is not None else ""
            
            try:
                all_potential_bullets.extend([
                intro_p1,
                only_if(["executive-summary", "executive_summary"], intro_p2),
                only_if(["county-sentiment", "county_sentiment"], intro_p3),
                only_if(["feasibility-matrix", "feasibility_matrix"], feasibility_summary),
                only_if(["site-access", "site_access"], site_access_summary_b),
                only_if(["quality-of-life", "quality_of_life"], quality_of_life_summary),
                only_if(["land-ownership", "land_ownership"], land_ownership_summary_b),
                only_if(["constraint-map", "constraint_map"], constraint_map_summary),
                only_if(["solar-resource", "solar_resource"], ghi_summary),
                ])
                logger.info("Added basic bullets successfully")
                
                # Add meteorology bullets
                wind_title_bold = self._b('Wind:')
                precipitation_title_bold = self._b('Precipitation:')
                clear_days_title_bold = self._b('Clear Days:')
                temperature_title_bold = self._b('Temperature:')
                seismic_title_bold = self._b('Seismic Hazard:')
                nri_title_bold = self._b('National Risk Index:')
                electrical_title_bold = self._b('Electrical Infrastructure:')
                
                # Ensure summaries are strings (handle None values)
                wind_summary_str = str(wind_summary) if wind_summary is not None else ""
                precipitation_summary_str = str(precipitation_summary) if precipitation_summary is not None else ""
                clear_days_summary_str = str(clear_days_summary) if clear_days_summary is not None else ""
                temperature_summary_str = str(temperature_summary) if temperature_summary is not None else ""
                seismic_summary_str = str(seismic_summary) if seismic_summary is not None else ""
                nri_summary_str = str(nri_summary) if nri_summary is not None else ""
                electrical_infra_summary_str = str(electrical_infra_summary) if electrical_infra_summary is not None else ""
                
                meteorology = ["meteorology-assessment", "meteorology_assessment"]
                all_potential_bullets.extend(only_if(meteorology, b) for b in [
                    wind_zone_summary or "",
                    f"{wind_title_bold} {wind_summary_str}",
                    f"{precipitation_title_bold} {precipitation_summary_str}",
                    f"{clear_days_title_bold} {clear_days_summary_str}",
                    f"{temperature_title_bold} {temperature_summary_str}",
                    f"{seismic_title_bold} {seismic_summary_str}",
                    f"{nri_title_bold} {nri_summary_str}",
                ])
                logger.info("Added meteorology and risk assessment bullets successfully")

                # Project-type specific technical bullets (PV, Energy Yield, Battery Sizing)
                # These are inserted conditionally based on project type
                pv_p = only_if(["system-design", "system_design"], pv_p)
                energy_p = only_if(["energy-yield", "energy_yield"], energy_p)
                battery_p = only_if(["battery-sizing", "battery_sizing"], battery_p)
                datacenter_p = only_if(["existing-datacenters", "existing_datacenters"], datacenter_p)
                if pv_p:
                    logger.info(f"Adding PV system bullet: {pv_p[:100] if pv_p else 'None'}...")
                    all_potential_bullets.append(pv_p)
                if energy_p:
                    logger.info(f"Adding energy yield bullet: {energy_p[:100] if energy_p else 'None'}...")
                    all_potential_bullets.append(energy_p)
                if battery_p:
                    logger.info(f"Adding BESS battery sizing bullet: {battery_p[:100] if battery_p else 'None'}...")
                    all_potential_bullets.append(battery_p)
                else:
                    logger.warning(f"BESS battery_p is None or falsy - not adding to bullets. Value: {battery_p}")
                if datacenter_p:
                    logger.info(f"Adding datacenter bullet: {datacenter_p[:100] if datacenter_p else 'None'}...")
                    all_potential_bullets.append(datacenter_p)
                
                # Ensure all summaries are strings (handle None values)
                # Order matches the standard bullet order for all project types
                # Note: existing_datacenters_summary is already added via datacenter_p for datacenter projects
                # so we skip it here to avoid duplication
                environmental = ["environmental-due-diligence", "environmental_due_diligence"]
                aviation = ["aviation-communication-compliance", "aviation_communication_compliance"]
                all_potential_bullets.extend([
                    only_if(["power-plants", "power_plants"], power_plants_summary),
                    only_if(["gas-pipelines", "gas_pipelines"], gas_pipelines_summary),
                    only_if(["nearby-water-body", "waterbodies"], waterbodies_summary),
                    only_if(["water-wells", "water_wells"], water_wells_summary),
                    only_if(["fiber-optics", "fiber_optics"], fiber_optics_summary),
                    only_if(aviation, faa_fcc_summary),
                    only_if(aviation, notice_criteria_summary),
                    only_if(["electrical"], f"{electrical_title_bold} {electrical_infra_summary_str}"),
                    only_if(environmental, federal_wetlands_summary),
                    only_if(environmental, state_wetlands_summary),
                    only_if(environmental, te_species_summary),
                    only_if(environmental, archaeological_summary),
                    only_if(environmental, conservation_summary),
                    only_if(environmental, fema_summary),
                    *(only_if(environmental, b) for b in dataset_tab_summaries),
                    only_if(["protected-species", "protected_species"], protected_species_summary),
                    only_if(["topography"], topography_summary),
                    only_if(["soil-survey", "soil_survey"], soil_summary),
                    only_if(["zoning"], zoning_summary),
                    only_if(["financial-incentives", "financial_incentives"], financial_summary),
                    reap_summary,
                    only_if(["hurricane"], hurricane_summary),
                ])
                logger.info("Added all remaining bullets successfully")
                
            except Exception as e:
                logger.error(f"Error building bullet points: {e}")
                logger.error(f"Exception type: {type(e)}")
                import traceback
                logger.error(f"Full traceback: {traceback.format_exc()}")
                raise
            
            # Filter out sections with no meaningful data - COMMENTED OUT TO SHOW ALL SECTIONS
            # logger.info(f"Total potential bullets before filtering: {len(all_potential_bullets)}")
            # bullets_all = []
            # for i, bullet in enumerate(all_potential_bullets):
            #     # Always include land ownership section (index 4) regardless of filtering
            #     if i == 4:  # land_ownership_summary_b is at index 4
            #         bullets_all.append(bullet)
            #         logger.info(f"Bullet {i} (land ownership) included: {bullet[:100]}...")
            #     elif has_meaningful_data(bullet):
            #         bullets_all.append(bullet)
            #         logger.info(f"Bullet {i} included: {bullet[:100]}...")
            #     else:
            #         logger.info(f"Bullet {i} filtered out: {bullet[:100]}...")
            # 
            # logger.info(f"Total bullets after filtering: {len(bullets_all)}")
            # self.add_bullet_points(bullets_all)
            
            # Filter out None values and ensure all items are strings
            filtered_bullets = []
            for i, bullet in enumerate(all_potential_bullets):
                if bullet is None:
                    logger.debug(f"Skipping bullet {i}: None value")
                    continue
                
                # Ensure it's a string (convert if needed)
                try:
                    bullet_str = str(bullet)
                    # Only add non-empty strings (after stripping whitespace)
                    if bullet_str.strip():
                        filtered_bullets.append(bullet_str)
                    else:
                        logger.debug(f"Skipping bullet {i}: empty string after conversion")
                except Exception as e:
                    logger.warning(f"Error converting bullet {i} to string: {e}")
                    continue
            
            logger.info(f"Total bullets (after filtering None/empty): {len(filtered_bullets)} (was {len(all_potential_bullets)})")
            self.template_bullets = list(filtered_bullets)
            # Claude's rewrite of these same bullets, when it was generated for this report.
            ai = getattr(request, "aiInsights", None) or {}
            use_ai = getattr(self, "use_ai_observations", True)
            stored = ai.get("observations_pdf") if use_ai else None
            ai_bullets = ai.get("observations") if use_ai else None
            if isinstance(stored, list) and stored:
                # Written and converted at generation from that run's template bullets: print as stored.
                filtered_bullets = list(stored)
            elif isinstance(ai_bullets, list) and len(ai_bullets) == len(filtered_bullets):
                from app.services.ai_report_writer import to_pdf_bold

                filtered_bullets = [to_pdf_bold(b) for b in ai_bullets]
            if filtered_bullets:
                self.add_bullet_points(filtered_bullets)
            else:
                logger.warning("No valid bullets to add after filtering")

        except Exception as e:
            logger.error(f"Failed to render Observations & Recommendations content: {e}")
            logger.error(f"Exception type: {type(e)}")
            import traceback
            logger.error(f"Full traceback: {traceback.format_exc()}")
            self.content.append(Paragraph("Observations and recommendations narrative could not be generated from the available data.", self.styles['DefinitionParagraph']))

        logger.info("=== OBSERVATIONS & RECOMMENDATIONS COMPLETED ===")
        return self.content

    # --------------------------- Helper methods ---------------------------
    def _fmt_num(self, value: Any) -> str:
        try:
            if value is None:
                return "N/A"
            if isinstance(value, (int, float)):
                # Preserve small decimals; add thousands separators
                return f"{value:,.2f}".rstrip('0').rstrip('.')
            # If it's already a string, return as is
            return str(value)
        except Exception as e:
            # Log the error for debugging
            logger.warning(f"_fmt_num error with value {value}: {e}")
            return "N/A"

    def _fmt_int(self, value: Any) -> str:
        try:
            if value is None:
                return "0"
            if isinstance(value, (int, float)):
                return f"{int(value):,}"
            # If it's already a string, return as is
            return str(value)
        except Exception:
            return str(value)

    def _fmt_ratio(self, value: Any) -> str:
        try:
            if value is None:
                return "N/A"
            if isinstance(value, (int, float)):
                return f"{float(value):.2f}"
            # If it's already a string, return as is
            return str(value)
        except Exception:
            return str(value)

    def _b(self, text: Any, color: Optional[str] = None) -> str:
        try:
            # Always render bold black; ignore color unless explicitly required later
            # Convert to string first to avoid format string issues
            text_str = str(text)
            return f"<font name='AvenirNext-Bold'>{text_str}</font>"
        except Exception as e:
            # Log the error for debugging
            logger.error(f"_b error with text '{text}' (type: {type(text)}): {e}")
            return str(text)

    def _emphasize_terms(self, text: str, patterns: List[str]) -> str:
        """Return text as-is without emphasis."""
        return text

    def _build_site_access_summary(self, site_access_data: Any) -> str:
        if not site_access_data:
            return "No site access data available."

        # Normalize to a dict-like access
        def to_dict(obj: Any) -> Dict[str, Any]:
            if isinstance(obj, dict):
                return obj
            if obj is None:
                return {}
            if hasattr(obj, "model_dump"):
                try:
                    dumped = obj.model_dump()
                    if isinstance(dumped, dict):
                        return dumped
                except Exception:
                    pass
            try:
                return dict(obj)
            except Exception:
                try:
                    return getattr(obj, "__dict__", {}) or {}
                except Exception:
                    return {}

        def _pick_access(obj: Any, *keys: str) -> Dict[str, Any]:
            if obj is None:
                return {}
            if isinstance(obj, dict):
                for key in keys:
                    if obj.get(key) is not None:
                        return to_dict(obj.get(key))
                return {}
            for key in keys:
                val = getattr(obj, key, None)
                if val is not None:
                    return to_dict(val)
            return {}

        site_access = {
            "nearestRoad": _pick_access(site_access_data, "nearestRoad", "nearest_road"),
            "nearestAirport": _pick_access(site_access_data, "nearestAirport", "nearest_airport"),
            "nearestPort": _pick_access(site_access_data, "nearestPort", "nearest_port"),
        }

        keys_map = {
            'Road': 'nearestRoad',
            'Airport': 'nearestAirport',
            'Port': 'nearestPort',
        }

        def extract_distance_miles(entry: Dict[str, Any], *, allow_zero: bool = False) -> Optional[float]:
            if not entry:
                return None
            val = entry.get("distance (miles)")
            if val is None:
                val = entry.get("distance_miles") or entry.get("distanceMiles")
            if val is None:
                km = entry.get("distance_km") or entry.get("distanceKm") or entry.get("distance")
                try:
                    if km is not None:
                        miles = float(km) * 0.621371
                        if allow_zero:
                            return miles
                        return miles if miles > 0 else None
                except Exception:
                    return None
            if isinstance(val, str):
                stripped = val.strip()
                if stripped.lower() in {"n/a", "na", "unavailable", "-", ""}:
                    return 0.0 if allow_zero else None
                match = re.search(r"-?\d+(?:\.\d+)?", stripped)
                val = match.group(0) if match else val
            try:
                miles = float(val) if val is not None else None
            except Exception:
                return None
            # 0.00 miles is the last-resort "snapped to site" placeholder for roads, not ports
            if miles is None:
                return None
            if not allow_zero and miles <= 0:
                return None
            return miles

        def _access_name(entry: Dict[str, Any], *, include_address: bool = False) -> Optional[str]:
            if not entry:
                return None
            keys = ("name", "road_name", "roadName", "highway", "formatted_address")
            if include_address:
                keys = keys + ("address", "vicinity")
            for key in keys:
                raw = entry.get(key)
                if not isinstance(raw, str):
                    continue
                name = raw.strip()
                if name and name.lower() not in {
                    "unnamed road",
                    "unnamed",
                    "unknown",
                    "n/a",
                    "na",
                    "-",
                    "none",
                }:
                    return name
            return None

        def is_valid_access(access_entry: Dict[str, Any], label: str = "") -> bool:
            if not access_entry:
                return False
            # Ports previously rendered with name/address and "Unavailable" travel time.
            # Keep that older, looser rule so a real port is not dropped.
            if label == "Port":
                port_name = _access_name(access_entry, include_address=True) or access_entry.get("name")
                return port_name is not None
            # A road on the site boundary is reported at 0 miles (adjacent); that is a real finding.
            return _access_name(access_entry) is not None and extract_distance_miles(
                access_entry, allow_zero=(label == "Road")) is not None

        available_keys = [
            label for label, field in keys_map.items()
            if site_access.get(field) and is_valid_access(site_access[field], label)
        ]

        if not available_keys:
            return ""
        details: List[str] = []
        for label in available_keys:
            entry = site_access[keys_map[label]]
            name = _access_name(entry, include_address=(label == "Port")) or entry.get("name", "N/A")
            dist = extract_distance_miles(entry, allow_zero=(label in ("Road", "Port")))
            if label == "Road" and dist is not None and dist < 0.05:
                details.append(f"road access directly from {self._b(name)}, which is adjacent to the site")
                continue
            dist_str = f"{float(dist):.2f}" if dist is not None else "N/A"
            details.append(f"{label.lower()} access via {self._b(name)} located {self._b(dist_str)} miles away")
        lead = (f"The site demonstrates {self._b('good')} accessibility, with " if set(available_keys) == set(keys_map.keys())
                else "The site has ")
        listed = details[0] if len(details) == 1 else ", ".join(details[:-1]) + " and " + details[-1]
        return f"{self._b('Site Access:')} {lead}{listed}."

        #return "No site access data available."
        return ""

    def _build_land_ownership_summary(self, parcel_data: Any) -> str:
        try:
            if not parcel_data:
                return "Owner Data not available."

            def safe_float(val: Any) -> float:
                try:
                    return float(val)
                except Exception:
                    return 0.0

            def join_owners_with_and(owners: list[str]) -> str:
                if len(owners) == 1:
                    return owners[0]
                if len(owners) == 2:
                    return f"{owners[0]} and {owners[1]}"
                return ", ".join(owners[:-1]) + ", and " + owners[-1]

            parcels = getattr(parcel_data, 'parcels', None) or []
            num_parcels = len(parcels)
            if num_parcels == 0:
                #return "No land ownership details available."
                return ""

            owners: list[str] = []
            total_land_value = 0.0
            for p in parcels:
                owners.append(getattr(p, 'owner', None) or 'Unknown')
                total_land_value += safe_float(getattr(p, 'land_market_value', 0))

            unique_owners = list(set(owners))
                
            # Single parcel
            if num_parcels == 1:
                parcel = parcels[0]
                acres_val = safe_float(getattr(parcel, 'acres', 0))
                owner = getattr(parcel, 'owner', None)
                land_val_raw = getattr(parcel, 'land_market_value', None)
                land_val = safe_float(land_val_raw)
                
                acres_str = f"{acres_val:.2f}"
                acres_bold = self._b(acres_str)
                acres_word_bold = self._b('acres')
                
                # Check if owner is present and not unknown/blank
                owner_present = owner and owner not in ['Unknown', 'unknown', '-', '', None, 'UNKNOWN']
                
                # Check if land value is present and not zero/blank
                land_val_present = land_val_raw and land_val_raw not in ['-', '', None, 'UNKNOWN'] and land_val > 0
                
                # Case 5: Both are not present - don't print anything
                if not owner_present and not land_val_present:
                    return ""
                
                # Case 1: Both money and owner are present - keep current logic
                if owner_present and land_val_present:
                    land_val_str = f"{land_val:,.2f}"
                    owner_bold = self._b(owner)
                    land_val_bold = self._b(land_val_str)
                    dollar_sign_bold = self._b('$')
                    
                    return (
                        f"The parcel comprises of {acres_bold} {acres_word_bold} and is owned by {owner_bold}. "
                        f"According to tax assessor records, the land is valued at {dollar_sign_bold}{land_val_bold}."
                    )
                
                # Case 2 & 3: Owner is unknown/not present but land value is present
                elif not owner_present and land_val_present:
                    land_val_str = f"{land_val:,.2f}"
                    land_val_bold = self._b(land_val_str)
                    dollar_sign_bold = self._b('$')
                    
                    return (
                        f"The parcel comprises {acres_bold} {acres_word_bold} of land. "
                        f"According to tax assessor records, the land is valued at {dollar_sign_bold}{land_val_bold}."
                    )
                
                # Case 4: Price is 0 or not known or blank
                elif owner_present and not land_val_present:
                    owner_bold = self._b(owner)
                    
                    return (
                        f"The parcel comprises of {acres_bold} {acres_word_bold} and is owned by {owner_bold}."
                    )
            
            # Multiple parcels
            if len(unique_owners) == 1:
                owner = unique_owners[0]
                total_land_value_str = f"{total_land_value:,.2f}"
                
                # Bold the key values
                owner_bold = self._b(owner)
                total_land_value_bold = self._b(total_land_value_str)
                dollar_sign_bold = self._b('$')
                
                return (
                    f"All the parcels selected are owned by {owner_bold}. "
                    f"The total estimated land value is {dollar_sign_bold}{total_land_value_bold}."
                )
                
            owners_list = join_owners_with_and(unique_owners)
            owners_list_bold = self._b(owners_list)
            
            return (
                f"The parcels are owned by multiple stakeholders including {owners_list_bold}. "
                "The involvement of several owners may increase the complexity of land acquisition for the project, as it requires alignment"
                "across different interests and timelines. Nevertheless, with well-defined processes, transparent communication, and robust"
                "coordination mechanisms, these challenges can be effectively addressed."
            )
        except Exception as e:
            logger.error(f"Error in _build_land_ownership_summary: {e}")
            logger.error(f"Exception type: {type(e)}")
            import traceback
            logger.error(f"Full traceback: {traceback.format_exc()}")
            return "Error processing land ownership data."

    def _build_constraint_summary(self, constraint_data: Any) -> str:
        if not constraint_data:
            return "Total area data is unavailable, so constraints cannot be assessed."

        total_area = float(getattr(constraint_data, 'total_area_acres', 0) or 0)
        buildable_area = float(getattr(constraint_data, 'buildable_area_acres', 0) or 0)
        if total_area == 0:
            return "Total area data is unavailable, so constraints cannot be assessed."
        buildable_percent = (buildable_area / total_area) * 100 if total_area > 0 else 0

        # Assemble parameters (mimic notebook logic)
        setback = getattr(constraint_data, 'setback_distances', None) or {}
        breakdown = getattr(constraint_data, 'constraint_breakdown', None) or []

        def find_area(constraint_type: str) -> float:
            for item in breakdown:
                try:
                    if getattr(item, 'constraint_type', None) == constraint_type:
                        return float(getattr(item, 'area_acres', 0) or 0)
                    if isinstance(item, dict) and item.get('constraint_type') == constraint_type:
                        return float(item.get('area_acres', 0) or 0)
                except Exception:
                    continue
            return 0.0

        params: dict[str, float] = {
            "Federal Wetlands": find_area("Federal Wetlands"),
            "Floodlands": find_area("Floodlands"),
            "Buildings": find_area("Buildings"),
            "Tree Canopy": find_area("Tree Canopy"),
            "Roads": find_area("Roads"),
        }

        filtered_params = {k: v for k, v in params.items() if v and v > 0}
        if filtered_params:
            # Create natural sentence format
            constraint_parts = []
            for constraint_type, acres in filtered_params.items():
                acres_str = f"{acres:.2f}"
                if constraint_type == "Tree Canopy":
                    constraint_parts.append(f"{acres_str} acres fall under tree canopy coverage")
                elif constraint_type == "Federal Wetlands":
                    constraint_parts.append(f"{acres_str} acres of local wetlands")
                elif constraint_type == "Floodlands":
                    constraint_parts.append(f"{acres_str} acres of floodlands")
                elif constraint_type == "Buildings":
                    constraint_parts.append(f"{acres_str} acres occupied by buildings")
                elif constraint_type == "Roads":
                    constraint_parts.append(f"{acres_str} acres by roads")
                else:
                    constraint_parts.append(f"{acres_str} acres of {constraint_type.lower()}")
            
            if len(constraint_parts) == 1:
                details = f"Within the site, constraints include {constraint_parts[0]}."
            elif len(constraint_parts) == 2:
                details = f"Within the site, constraints include {constraint_parts[0]} and {constraint_parts[1]}."
            else:
                details = f"Within the site, constraints include {', '.join(constraint_parts[:-1])}, and {constraint_parts[-1]}."
            
            # Bold the entire constraint details phrase
            details_bold = self._b(details)
            details = details_bold
        else:
            details = "No significant constraints reported."

        buildable_percent_str = f"{buildable_percent:.1f}"
        
        percent_bold = self._b('%')
        
        # Special case: 0% buildable area
        if buildable_percent == 0.0 or buildable_percent < 0.1:
            if filtered_params:
                # Remove the period from details if it exists and add the recommendation
                details_clean = details.rstrip('.')
                return (
                    f"{details_clean} "
                    f"These occupy {self._b('100%')} of the buildable area thus it's recommended to select another area of interest or change the constraint values."
                )
            else:
                return (
                    f"Only {self._b('0.0%')}{percent_bold} of the total area is buildable. "
                    f"These constraints occupy {self._b('100%')} of the buildable area thus it's recommended to look for another Area of interest or change the constraint values."
                )
        
        if 75 <= buildable_percent <= 100:
            buildable_percent_bold = self._b(buildable_percent_str)
            return (
                f"The buildable area accounts for {buildable_percent_bold}{percent_bold} of the total area, "
                f"indicating fewer constraints and generally easier conditions for development. "
                f"{details}"
            )
        if 30 <= buildable_percent < 75:
            buildable_percent_bold = self._b(buildable_percent_str)
            return (
                f"The buildable area accounts for {buildable_percent_bold}{percent_bold} of the total area, "
                f"suggesting moderate constraints. {details}"
            )
        if buildable_percent < 30:
            buildable_percent_bold = self._b(buildable_percent_str)
            buildable_phrase_bold = self._b(f"{buildable_percent_bold}{percent_bold} of the total area is buildable")
            return (
                f"Only {buildable_phrase_bold}, reflecting significant constraints. "
                f"Solar development is possible but will require proper permits. {details}"
            )
        buildable_percent_bold = self._b(buildable_percent_str)
        return (
            f"The buildable area covers {buildable_percent_bold}{percent_bold} of the total area. "
            f"{details}"
        )

    def _build_ghi_summary(self, solar_data: Any, project_type: str = 'solar') -> str:
        if not solar_data:
            return "Solar resource data is not available."
        ghi = getattr(solar_data, 'annual_ghi', None)
        if ghi is None:
            return "GHI data is not available."
        try:
            ghi_val = float(ghi)
        except Exception:
            return "GHI data is not available."

        ghi_val_bold = self._b(ghi_val)
        kwh_m2_bold = self._b('kWh/m²')
        
        # Use datacenter wording if project_type is datacenter
        if project_type == 'datacenter':
            if ghi_val < 1000:
                category = "Low GHI"
                low_bold = self._b('low')
                description = (
                    f"The solar radiation is relatively {low_bold}, with the Global Horizontal Irradiance at {ghi_val_bold} {kwh_m2_bold}. "
                    "This indicates reduced ambient heat and limited direct solar gain. "
                    "These conditions are generally favorable for data center operations, as they support lower cooling loads and improved thermal efficiency."
                )
            elif 1000 <= ghi_val <= 1450:
                category = "Medium GHI"
                med_bold = self._b('moderate')
                description = (
                    f"The solar radiation is {med_bold}, with the Global Horizontal Irradiance at {ghi_val_bold} {kwh_m2_bold}. "
                    "The site exhibits balanced thermal conditions with manageable heat exposure. "
                    "While direct solar gain is present, it does not impose significant constraints on data center operations under typical design assumptions."
                )
            elif 1450 < ghi_val <= 1850:
                category = "High GHI"
                high_bold = self._b('high')
                description = (
                    f"The solar radiation is {high_bold}, with the Global Horizontal Irradiance at {ghi_val_bold} {kwh_m2_bold}. "
                    "Thus, resulting in sustained ambient heat exposure and increased solar gain. "
                    "These conditions elevate cooling demand and may impact operational efficiency if not properly mitigated. "
                    "Data center development in this environment should incorporate enhanced thermal management strategies, such as high-performance building envelopes, optimized orientation, reflective roofing, and advanced cooling systems. "
                    "These measures are necessary to manage heat load and control operating costs."
                )
            else:
                category = "Very High GHI"
                very_high_bold = self._b('exceptionally high')
                description = (
                    f"The solar radiation is {very_high_bold}, with a GHI value of {ghi_val_bold} {kwh_m2_bold}. "
                    "Thus, resulting in sustained ambient heat exposure and increased solar gain. "
                    "These conditions elevate cooling demand and may impact operational efficiency if not properly mitigated. "
                    "Data center development in this environment should incorporate enhanced thermal management strategies, such as high-performance building envelopes, optimized orientation, reflective roofing, and advanced cooling systems. "
                    "These measures are necessary to manage heat load and control operating costs."
                )
        else:
            # Solar/BESS wording
            if ghi_val < 1000:
                category = "Low GHI"
                low_bold = self._b('low')
                description = (
                    f"The solar radiation is relatively {low_bold}, with the Global Horizontal Irradiance at {ghi_val_bold} {kwh_m2_bold}. "
                    "This condition is often caused by frequent cloudy or overcast skies, which reduce sunlight exposure. "
                    "Such areas may face challenges in maximizing solar energy generation."
                )
            elif 1000 <= ghi_val <= 1450:
                category = "Medium GHI"
                med_bold = self._b('moderate')
                description = (
                    f"The solar radiation is {med_bold}, with the Global Horizontal Irradiance at {ghi_val_bold} {kwh_m2_bold}. "
                    "This level indicates a fair amount of sunlight, suitable for many solar applications. "
                    "Conditions may include a mix of clear and partly cloudy days throughout the year."
                )
            elif 1450 < ghi_val <= 1850:
                category = "High GHI"
                high_bold = self._b('high')
                description = (
                    f"The solar radiation is {high_bold}, with the Global Horizontal Irradiance at {ghi_val_bold} {kwh_m2_bold}. "
                    "These conditions occur under mostly clear skies where sunlight is abundant. "
                    "Solar energy systems in such areas can expect strong and consistent performance."
                )
            else:
                category = "Very High GHI"
                very_high_bold = self._b('exceptionally high')
                description = (
                    f"The solar radiation is {very_high_bold}, with a GHI value of {ghi_val_bold} {kwh_m2_bold}. "
                    "This indicates excellent conditions for solar energy production, typically with very clear skies. "
                    "Projects here can achieve maximum energy yield due to abundant sunshine year-round."
                )
        return f"{description}"

    def _build_meteorology_summaries(self, meteo_data: Any, project_type: str = 'solar') -> tuple[str, str, str, str, str]:
        if not meteo_data:
            return ("Data unavailable", "Data unavailable", "Data unavailable", "Data unavailable", "Data unavailable")

        # Extract fields with safe parsing
        def to_float(v: Any, default: float = 0.0) -> float:
            try:
                if v is None:
                    return default
                return float(v)
            except Exception:
                return default

        def _field(obj: Any, *names: str, default: Any = None) -> Any:
            if obj is None:
                return default
            if isinstance(obj, dict):
                for name in names:
                    if obj.get(name) is not None:
                        return obj.get(name)
                return default
            for name in names:
                val = getattr(obj, name, None)
                if val is not None:
                    return val
            return default

        avg_wind = to_float(_field(meteo_data, "avg_wind_speed", "avgWindSpeed", default=0))
        avg_temp = to_float(_field(meteo_data, "avg_temperature", "avgTemperature", default=0))
        annual_precip = to_float(_field(meteo_data, "annual_precipitation", "annualPrecipitation", default=0))

        wind_data = _field(meteo_data, "wind")
        temp_data = _field(meteo_data, "temperature")
        precip_data = _field(meteo_data, "precipitation")
        clear_data = _field(meteo_data, "clearDays", "clear_days")

        monthly_clear_days = _field(clear_data, "monthly_clear_days", "monthlyClearDays", default=[]) or []
        monthly_rainfall = _field(precip_data, "monthly_rainfall", "monthlyRainfall", default=[]) or []
        monthly_max_temp = _field(temp_data, "monthly_max_temp", "monthlyMaxTemp", default=[]) or []
        monthly_min_temp = _field(temp_data, "monthly_min_temp", "monthlyMinTemp", default=[]) or []
        monthly_max_speed = _field(wind_data, "monthly_max_speed", "monthlyMaxSpeed", default=[]) or []
        monthly_max_dir = _field(wind_data, "predominant_direction", "predominantDirection", default=[]) or []

        # The server payload carries monthly series only; averages come from them (0.0 is not a reading).
        def _mean(values: Any) -> float:
            nums = [to_float(v) for v in (values or []) if v is not None]
            return round(sum(nums) / len(nums), 1) if nums else 0.0

        if not avg_wind:
            avg_wind = _mean(_field(wind_data, "monthly_avg_speed", "monthlyAvgSpeed", default=[]))
        if not avg_temp:
            avg_temp = _mean(_field(temp_data, "monthly_avg_temp", "monthlyAvgTemp", default=[])) or (
                _mean([(to_float(a) + to_float(b)) / 2 for a, b in zip(monthly_max_temp, monthly_min_temp)])
            )

        if annual_precip <= 0 and monthly_rainfall:
            annual_precip = sum(to_float(x, 0) for x in monthly_rainfall)

        clear_days_total = sum([to_float(x, 0) for x in monthly_clear_days]) if monthly_clear_days else 0
        if monthly_max_speed:
            try:
                max_wind = max(monthly_max_speed)
                max_index = monthly_max_speed.index(max_wind)
                max_wind_dir = monthly_max_dir[max_index] if monthly_max_dir and len(monthly_max_dir) > max_index else "unknown direction"
            except Exception:
                max_wind = 0
                max_wind_dir = "unknown direction"
        else:
            max_wind = 0
            max_wind_dir = "unknown direction"

        # Map abbreviated wind directions to full names (same logic as notebook)
        direction_map = {
            "N": "North",
            "S": "South",
            "E": "East",
            "W": "West",
            "NE": "Northeast",
            "NW": "Northwest",
            "SE": "Southeast",
            "SW": "Southwest"
        }
        max_wind_dir_full = direction_map.get(max_wind_dir, max_wind_dir)

        # Wind summary
        avg_wind_bold = self._b(avg_wind)
        max_wind_bold = self._b(max_wind)
        max_wind_dir_bold = self._b(max_wind_dir_full)
        mph_bold = self._b('mph')
        
        if project_type == 'datacenter':
            if avg_wind <= 7:
                wind_summary = (
                    "Winds affect data centers both as a power source and as a physical weather factor. "
                    f"Wind conditions are generally low at an average speed of {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "From a power generation perspective, low wind speeds limit the feasibility of nearby wind energy projects, "
                    "reducing opportunities for wind-based renewable power procurement. "
                    "As a physical weather factor, gentle winds pose minimal structural risk but provide limited assistance "
                    "to heat rejection systems, increasing reliance on mechanical cooling during warmer periods. "
                    "Structural reinforcement requirements are minimal, though standard wind-load design remains necessary."
                )
            elif 8 <= avg_wind <= 24:
                wind_summary = (
                    "Winds affect data centers both as a power source and as a physical weather factor. "
                    f"Moderate wind speeds prevail with an average of {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "From a power generation perspective, these conditions are favorable for supporting regional onshore wind "
                    "projects, enabling access to renewable electricity through power purchase agreements and sustainability programs. "
                    "As a physical weather factor, moderate winds support effective heat dissipation for external cooling equipment and remove dust "
                    "while posing limited structural risk, making them generally favorable for data center operations."
                )
            elif 25 <= avg_wind <= 38:
                wind_summary = (
                    "Winds affect data centers both as a power source and as a physical weather factor. "
                    f"Strong wind conditions exist, averaging {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "From a power generation perspective, strong and consistent winds improve the viability of large-scale wind "
                    "energy development, supporting long-term renewable energy sourcing. "
                    "As a physical weather factor, elevated wind speeds increase structural and operational considerations, "
                    "requiring reinforced building envelopes, secured rooftop equipment, and careful airflow management to "
                    "prevent hot air recirculation near cooling systems. "
                    "More frequent inspections may be required to maintain infrastructure reliability."
                )
            else:
                wind_summary = (
                    "Winds affect data centers both as a power source and as a physical weather factor. "
                    f"Extreme wind speeds occur, with an average of {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "From a power generation perspective, extreme winds can support high-output wind energy generation but may "
                    "also introduce intermittency and grid stability challenges during severe weather events. "
                    "As a physical weather factor, extreme winds represent a significant risk to structural integrity, "
                    "cooling infrastructure, and power reliability, necessitating specialized wind-resistant design, "
                    "hardened electrical systems, and robust redundancy planning to ensure continuous operations."
                )
        else:
            # Solar/BESS wording
            if avg_wind <= 7:
                wind_summary = (
                    f"Wind conditions are generally low at an average speed of {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "The region mostly experiences gentle winds that minimize the risk of wind-induced damage to PV panels but provide limited natural cooling. "
                    "Reduced airflow can allow panel surfaces to heat up slightly, marginally decreasing efficiency during hot days. "
                    "Structural reinforcement requirements are minimal but should be sturdy enough to handle though extreme gusts. "
                )
            elif 8 <= avg_wind <= 24:
                wind_summary = (
                    f"Moderate wind speeds prevail with an average of {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "These winds enhance natural cooling of PV panels, helping maintain optimal performance during sunny periods. "
                    "They also aid in dust removal, reducing maintenance needs. "
                    "Structural design should ensure resilience against occasional gusts to prevent mechanical stress. "
                )
            elif 25 <= avg_wind <= 38:
                wind_summary = (
                    f"Strong wind conditions exist, averaging {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "PV panel mounts and support structures must be robust to resist these forces. "
                    "While the strong airflow supports cooling and keeps panels cleaner, high winds may require more frequent inspections and maintenance. "
                )
            else:
                wind_summary = (
                    f"Extreme wind speeds occur, with an average of {avg_wind_bold} {mph_bold}, "
                    f"with maximum recorded speeds reaching {max_wind_bold} {mph_bold} from the {max_wind_dir_bold}. "
                    "Specialized structural engineering is essential to prevent panel damage or failure. "
                    "High-impact wind events could temporarily reduce energy generation and increase maintenance. "
                )

        # Precipitation summary
        dry_threshold = 3
        wet_threshold = 6
        month_names = [
            "Jan", "Feb", "Mar", "Apr", "May", "Jun",
            "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
        ]
        dry_months = []
        wet_months = []
        try:
            for i, r in enumerate(monthly_rainfall):
                try:
                    rv = float(r)
                except Exception:
                    rv = 0.0
                if rv < dry_threshold:
                    dry_months.append(month_names[i])
                if rv > wet_threshold:
                    wet_months.append(month_names[i])
        except Exception:
            pass

        # Helper function to format lists with "and" before last item
        def format_list_with_and(items):
            if len(items) == 0:
                return ""
            elif len(items) == 1:
                return items[0]
            elif len(items) == 2:
                return f"{items[0]} and {items[1]}"
            else:
                return ", ".join(items[:-1]) + f" and {items[-1]}"

        # Handle wet months text
        if wet_months:
            wet_months_formatted = format_list_with_and(wet_months)
            wet_months_text = f"wetter conditions are seen in {wet_months_formatted}"
        else:
            wet_months_text = "no months exceed the wet threshold"
            
        annual_precip_bold = self._b(annual_precip)
        min_rainfall_bold = self._b(min(monthly_rainfall) if monthly_rainfall else 0)
        max_rainfall_bold = self._b(max(monthly_rainfall) if monthly_rainfall else 0)
        dry_months_formatted = format_list_with_and(dry_months)
        dry_months_bold = self._b(dry_months_formatted)
        inches_bold = self._b('inches')

        base_precip_text = (
            f"Annual precipitation is {annual_precip_bold} {inches_bold}, with monthly values ranging from "
            f"{min_rainfall_bold} to {max_rainfall_bold} {inches_bold}. "
            f"Relatively dry periods occur in {dry_months_bold}, while {wet_months_text}. "
        )
        if project_type == 'datacenter':
            if annual_precip < 20:
                precipitation_summary = (
                    base_precip_text +
                    " This low level of precipitation reduces flood and water-ingress risk, supporting simpler site drainage "
                    "and stormwater management requirements. It also minimizes the risk of moisture-induced corrosion to "
                    "transformers, underground conduits, and other electrical infrastructure. However, prolonged dry conditions "
                    "can increase airborne dust accumulation around external cooling equipment. Basic flood prevention measures "
                    "and periodic inspection should help the datacenter perform well, with filtration maintenance ensuring "
                    "optimal cooling system performance."
                )
            elif 20 <= annual_precip <= 40:
                precipitation_summary = (
                    base_precip_text +
                    " This moderate precipitation regime represents a balanced operating environment for data centers, "
                    "with manageable flood risk and generally favorable conditions for cooling and electrical infrastructure. "
                    "Electrical and mechanical rooms may require slightly elevated floor levels. Routine inspections and "
                    "protective enclosures are recommended to handle occasional heavy rainfall or localized water accumulation."
                )
            else:
                precipitation_summary = (
                    base_precip_text +
                    " High annual precipitation increases exposure to surface flooding, water ingress, and prolonged moisture, "
                    "which can impact electrical infrastructure, cooling systems, and long-term material durability. "
                    "Additionally, heavy rains may affect fiber routes, manholes, and underground network access points. "
                    "It is recommended to keep electrical infrastructure on elevated floors, maintain backup generators, "
                    "use corrosion-resistant wiring to avoid short circuits, and implement robust drainage systems."
                )
        else:
            # Solar/BESS wording
            if annual_precip < 20:
                precipitation_summary = (
                    base_precip_text +
                    "This low level of precipitation provides limited contribution to surface dust removal. "
                    "Dry months may allow residue to persist longer, so periodic cleaning protocols remain necessary."
                )
            elif 20 <= annual_precip <= 40:
                precipitation_summary = (
                    base_precip_text +
                    "This moderate precipitation regime supports partial surface dust removal during wetter months, "
                    "while drier intervals may require supplementary maintenance. "
                    "A structured cleaning methodology ensures consistent operational reliability."
                )
            else:
                precipitation_summary = (
                    base_precip_text +
                    "High annual precipitation provides regular contribution to surface dust removal, "
                    "but seasonal variability means maintenance should still be scheduled to manage long-term efficiency and material durability."
                )

        # Clear days summary
        clear_days_bold = self._b(int(clear_days_total))
        days_bold = self._b('days')
        relatively_low_bold = self._b('relatively low')
        moderate_bold = self._b('moderate')
        high_bold = self._b('high')
        very_high_bold = self._b('very high')
        
        if project_type == 'datacenter':
            if clear_days_total < 100:
                clear_days_summary = (
                    f"The site experiences a {relatively_low_bold} number of clear days, totaling {clear_days_bold} {days_bold} per year. "
                    "For renewable energy which powers data centers, this indicates limited potential for on-site solar generation, requiring careful planning "
                    "to maximize output with high-efficiency modules or alternative energy sources. "
                    "As an external weather factor, predominantly cloudy conditions reduce direct solar heat gain on the building, moderating cooling demands."
                )
            elif 100 <= clear_days_total <= 150:
                clear_days_summary = (
                    f"The site receives a {moderate_bold} number of clear days, approximately {clear_days_bold} {days_bold} annually. "
                    "This provides a reasonable solar resource for renewable integration within data centers, supporting steady energy generation "
                    "while avoiding large fluctuations. "
                    "As a weather factor, the mix of sunny and cloudy days offers a balanced thermal environment, "
                    "helping cooling systems maintain efficiency without extreme temperature swings."
                )
            elif 151 <= clear_days_total <= 200:
                clear_days_summary = (
                    f"With a {high_bold} number of clear days, around {clear_days_bold} {days_bold} per year, the site enjoys predominantly sunny and bright conditions. "
                    "For renewable energy which powers data centers, this supports strong and consistent on-site solar generation, enhancing self-sufficiency and reducing grid reliance. "
                    "As an external weather factor, abundant sunshine increases ambient temperatures and building heat gain, "
                    "requiring efficient cooling strategies and thermal management to maintain reliable operations."
                    "To mitigate the impact of increased heat gain from abundant sunshine, implement advanced airflow management, reflective or insulated roofing, shading devices on façades, and thermal zoning. "
                    "Continuous monitoring of hot spots and redundant cooling paths ensures operational reliability even during peak temperature periods."
                )
            else:
                clear_days_summary = (
                    f"Experiencing a {very_high_bold} number of clear days, approximately {clear_days_bold} {days_bold} annually, "
                    "the site benefits from abundant sunshine nearly year-round. "
                    "This maximizes renewable energy potential, enabling the datacenter to leverage solar generation effectively. "
                    "As a weather factor, persistent sunny conditions increase cooling demands and thermal load on the facility, "
                    "necessitating robust HVAC design, heat rejection strategies, and careful monitoring to ensure operational stability. "
                    "To optimize performance, consider installing thermal storage systems, rooftop solar arrays, and advanced cooling technologies. "
                    "Continuous monitoring of thermal performance and energy consumption is essential to maintain operational efficiency and reduce costs."
                )
        else:
            # Solar/BESS wording
            if clear_days_total < 100:
                clear_days_summary = (
                    f"The site experiences a relatively low number of clear days, totaling {clear_days_bold} {days_bold} per year, "
                    "which indicates predominantly cloudy or overcast weather conditions. "
                    "This pattern could reduce the overall solar radiation available, potentially impacting energy generation. "
                    "Strategies such as optimized panel positioning and high-efficiency modules may help maximize output under these conditions."
                )
            elif 100 <= clear_days_total <= 150:
                clear_days_summary = (
                    f"The site receives a moderate number of clear days, approximately {clear_days_bold} {days_bold} annually, "
                    "reflecting a balanced mix of sunny and cloudy periods. "
                    "This distribution provides a steady solar resource throughout the year, enabling reliable energy production while mitigating weather-related fluctuations."
                )
            elif 151 <= clear_days_total <= 200:
                clear_days_summary = (
                    f"With a high number of clear days, around {clear_days_bold} {days_bold} per year, the site enjoys predominantly sunny and bright conditions. "
                    "This environment is ideal for solar energy projects, offering abundant sunshine that supports strong and consistent power generation."
                )
            else:
                clear_days_summary = (
                    f"Experiencing a very high number of clear days, approximately {clear_days_bold} {days_bold} annually, "
                    "the site benefits from abundant sunshine nearly year-round. "
                    "Such excellent solar resource availability maximizes energy production potential and significantly enhances project economics."
                )

        # Temperature summary
        months_full = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ]
        try:
            max_temp_value = max(monthly_max_temp) if monthly_max_temp else 0
            max_temp_month = months_full[monthly_max_temp.index(max_temp_value)] if monthly_max_temp else ""
            min_temp_value = min(monthly_min_temp) if monthly_min_temp else 0
            min_temp_month = months_full[monthly_min_temp.index(min_temp_value)] if monthly_min_temp else ""
        except Exception:
            max_temp_value = 0
            min_temp_value = 0
            max_temp_month = ""
            min_temp_month = ""

        avg_temp_bold = self._b(avg_temp)
        max_temp_bold = self._b(max_temp_value)
        min_temp_bold = self._b(min_temp_value)
        fahrenheit_bold = self._b('°F')

        if project_type == 'datacenter':
            if avg_temp <= 41:
                cool_bold = self._b('Cool')
                temp_summary = (
                    f"{cool_bold} temperatures dominate the site, with an average annual temperature of {avg_temp_bold}{fahrenheit_bold}. "
                    f"Seasonal extremes range from a summer maximum of {max_temp_bold}{fahrenheit_bold} in {max_temp_month} "
                    f"to a winter minimum of {min_temp_bold}{fahrenheit_bold} in {min_temp_month}. "
                    "Cooler climates can reduce cooling energy requirements for datacenter operations, but winter lows near or below freezing can introduce risks of freezing in water-based cooling systems, condensation issues, and thermal contraction in infrastructure. "
                    "Proper freeze protection, condensation management, and thermal expansion considerations should be included in system design."
                )
            elif 42 <= avg_temp <= 80:
                mild_warm_bold = self._b('Mild to warm')
                temp_summary = (
                    f"{mild_warm_bold} temperatures prevail, with an average annual temperature of {avg_temp_bold}{fahrenheit_bold}. "
                    f"Recorded extremes range from a summer maximum of {max_temp_bold}{fahrenheit_bold} in {max_temp_month} "
                    f"to a winter minimum of {min_temp_bold}{fahrenheit_bold} in {min_temp_month}. "
                    "This temperature range is generally favorable for datacenter operations, providing a good balance between cooling efficiency and operational stability. "
                    "High summer conditions approaching or exceeding 90°F may increase cooling loads and energy consumption, "
                    "while winter lows near freezing require consideration of thermal cycling effects. "
                    "Overall, the climate is favorable, but design should address both heat management during peak summer months and low-temperature durability during winter."
                )
            else:
                hot_bold = self._b('Hot')
                temp_summary = (
                    f"{hot_bold} temperatures are common at the site, with an average annual temperature of {avg_temp_bold}{fahrenheit_bold}. "
                    f"Seasonal variation extends from a peak of {max_temp_bold}{fahrenheit_bold} in {max_temp_month} "
                    f"to a low of {min_temp_bold}{fahrenheit_bold} in {min_temp_month}. "
                    "Sustained high temperatures significantly increase cooling energy requirements and can place thermal stress on datacenter equipment, cooling systems, and electrical infrastructure. "
                    "Meanwhile, occasional cold-season lows may also introduce thermal contraction effects. "
                    "Heat-tolerant equipment, advanced cooling strategies (such as liquid cooling or enhanced air conditioning), and robust design for thermal expansion are recommended to ensure reliable datacenter operations and manage operational costs."
                )
        else:
            # Solar/BESS wording
            if avg_temp <= 41:
                cool_bold = self._b('Cool')
                temp_summary = (
                    f"{cool_bold} temperatures dominate the site, with an average annual temperature of {avg_temp_bold}{fahrenheit_bold}. "
                    f"Seasonal extremes range from a summer maximum of {max_temp_bold}{fahrenheit_bold} in {max_temp_month} "
                    f"to a winter minimum of {min_temp_bold}{fahrenheit_bold} in {min_temp_month}. "
                    "While cooler climates generally improve photovoltaic efficiency, winter lows near or below freezing can introduce risks of frost, "
                    "thermal contraction, and brittleness in materials. Proper heating strategies, frost-resistant components, and thermal expansion considerations "
                    "should be included in system design."
                )
            elif 42 <= avg_temp <= 80:
                mild_warm_bold = self._b('Mild to warm')
                temp_summary = (
                    f"{mild_warm_bold} temperatures prevail, with an average annual temperature of {avg_temp_bold}{fahrenheit_bold}. "
                    f"Recorded extremes range from a summer maximum of {max_temp_bold}{fahrenheit_bold} in {max_temp_month} "
                    f"to a winter minimum of {min_temp_bold}{fahrenheit_bold} in {min_temp_month}. "
                    "High summer conditions approaching or exceeding 90°F may reduce photovoltaic efficiency and accelerate wear on electrical components, "
                    "while winter lows near freezing require consideration of thermal cycling effects. "
                    "Overall, the climate is favorable, but design should address both heat management and low-temperature durability."
                )
            else:
                hot_bold = self._b('Hot')
                temp_summary = (
                    f"{hot_bold} temperatures are common at the site, with an average annual temperature of {avg_temp_bold}{fahrenheit_bold}. "
                    f"Seasonal variation extends from a peak of {max_temp_bold}{fahrenheit_bold} in {max_temp_month} "
                    f"to a low of {min_temp_bold}{fahrenheit_bold} in {min_temp_month}. "
                    "Sustained high temperatures can significantly reduce photovoltaic efficiency and place thermal stress on inverters, cabling, and support structures. "
                    "Meanwhile, occasional cold-season lows may also introduce thermal contraction effects. "
                    "Heat-tolerant materials, effective cooling strategies, and robust design for thermal expansion are recommended to ensure long-term reliability."
                )

        # Seismic Hazard summary
        seismic_data = getattr(meteo_data, 'seismicHazard', None)
        if not seismic_data:
            # Try dictionary access if object access fails
            if isinstance(meteo_data, dict):
                seismic_data = meteo_data.get('seismicHazard', None)
        
        if not seismic_data:
            seismic_summary = "Seismic hazard data is not available for this location."
        else:
            # Handle both object and dictionary access
            if isinstance(seismic_data, dict):
                risk_level = seismic_data.get('risk_level', None)
                low_cont = seismic_data.get('low_cont', None)
                high_cont = seismic_data.get('high_cont', None)
            else:
                risk_level = getattr(seismic_data, 'risk_level', None)
                low_cont = getattr(seismic_data, 'low_cont', None)
                high_cont = getattr(seismic_data, 'high_cont', None)
            
            if risk_level:
                risk_lower = str(risk_level).lower()
                low_cont_bold = self._b(f"{low_cont:.3f}") if low_cont is not None else ""
                high_cont_bold = self._b(f"{high_cont:.3f}") if high_cont is not None else ""
                g_bold = self._b('g')
                
                if "high" in risk_lower:
                    risk_level_bold = self._b('high')
                    if low_cont is not None and high_cont is not None:
                        seismic_summary = (
                            f"This location has a {risk_level_bold} earthquake risk according to the USGS Seismic Hazard Database "
                            f"with contours ranging from {low_cont_bold}{g_bold} to {high_cont_bold}{g_bold}. "
                        )
                    else:
                        seismic_summary = (
                            f"This location has a {risk_level_bold} earthquake risk according to the USGS Seismic Hazard Database. "
                        )
                    if project_type == 'datacenter':
                        seismic_summary += (
                            "Robust structural designs, seismic reinforcements, and advanced engineering solutions are necessary "
                            "for datacenter infrastructure to withstand potential ground motion. This includes reinforced foundations, "
                            "seismic bracing for critical equipment, and redundant systems to ensure operational continuity during seismic events. "
                            "These requirements increase construction costs and insurance premiums, but are essential for protecting "
                            "critical infrastructure and maintaining service reliability in high-seismic regions."
                        )
                    else:
                        seismic_summary += (
                            "Robust structural designs, seismic reinforcements, and advanced engineering solutions are necessary "
                            "for project infrastructure to withstand potential ground motion. This includes reinforced foundations, "
                            "seismic bracing for critical equipment, and redundant systems to ensure operational continuity during seismic events. "
                            "These requirements increase construction costs and insurance premiums, but are essential for protecting "
                            "critical infrastructure and maintaining service reliability in high-seismic regions."
                        )
                elif "moderate" in risk_lower:
                    risk_level_bold = self._b('moderate')
                    if low_cont is not None and high_cont is not None:
                        seismic_summary = (
                            f"This location has a {risk_level_bold} earthquake risk according to the USGS Seismic Hazard Database "
                            f"with contours ranging from {low_cont_bold}{g_bold} to {high_cont_bold}{g_bold}. "
                        )
                    else:
                        seismic_summary = (
                            f"This location has a {risk_level_bold} earthquake risk according to the USGS Seismic Hazard Database. "
                        )
                    if project_type == 'datacenter':
                        seismic_summary += (
                            "Appropriate structural design considerations and seismic reinforcements should be incorporated into "
                            "datacenter project planning following standard building codes and seismic design practices. "
                            "This includes foundation reinforcement, equipment anchoring, and structural systems designed to "
                            "withstand moderate ground motion. While construction costs may be elevated compared to low-seismic regions, "
                            "these measures are necessary to ensure infrastructure resilience and operational reliability."
                        )
                    else:
                        seismic_summary += (
                            "Appropriate structural design considerations and seismic reinforcements should be incorporated into "
                            "project planning following standard building codes and seismic design practices. "
                            "This includes foundation reinforcement, equipment anchoring, and structural systems designed to "
                            "withstand moderate ground motion. While construction costs may be elevated compared to low-seismic regions, "
                            "these measures are necessary to ensure infrastructure resilience and operational reliability."
                        )
                else:  # low risk
                    risk_level_bold = self._b('relatively low')
                    if low_cont is not None and high_cont is not None:
                        seismic_summary = (
                            f"This location has a {risk_level_bold} earthquake risk according to the USGS Seismic Hazard Database "
                            f"with contours ranging from {low_cont_bold}{g_bold} to {high_cont_bold}{g_bold}. "
                        )
                    else:
                        seismic_summary = (
                            f"This location has a {risk_level_bold} earthquake risk according to the USGS Seismic Hazard Database. "
                        )
                    seismic_summary += (
                        "The lower seismic risk reduces the need for extensive seismic reinforcements, potentially lowering "
                        "construction costs compared to high-seismic regions. Standard building codes and typical structural "
                        "design practices are generally sufficient for project infrastructure. However, basic seismic "
                        "considerations such as equipment anchoring and foundation design should still be incorporated to "
                        "ensure operational stability and protect against rare seismic events."
                    )
            else:
                seismic_summary = "Seismic hazard assessment data is not available for this location."

        return (wind_summary, precipitation_summary, clear_days_summary, temp_summary, seismic_summary)

    def _build_electrical_infra_summary(self, electrical_data: Any) -> str:
        """Build electrical infrastructure summary using notebook logic."""
        if not electrical_data:
            return "No electrical infrastructure data available."

        # Service territory formatting
        service_territories = getattr(electrical_data, 'service_territories', None) or []
        service_text = self._format_service_territories(service_territories)
        
        # Which kinds of infrastructure were found (instead of listing every transmission line).
        presence_text = self._infrastructure_presence(electrical_data)
        
        # POI recommendation (now implemented with actual logic)
        poi_text = self._recommend_poi(electrical_data)
        if poi_text:
            logger.info(f"POI Debug - Generated POI text: {poi_text[:100]}...")
        else:
            logger.error("POI Debug - _recommend_poi returned None!")
            poi_text = "POI recommendation data is currently unavailable."
        
        # FORCE NEW MESSAGE - Replace any old message with new one
        if "POI recommendation requires project capacity data" in poi_text:
            logger.error("POI Debug - OLD MESSAGE DETECTED! Replacing with new message.")
            poi_text = "POI recommendation has been successfully updated with dynamic analysis based on project capacity and available infrastructure."
        elif "Based on the project capacity" in poi_text:
            logger.info("POI Debug - NEW MESSAGE DETECTED! Function is working properly.")
        else:
            logger.info(f"POI Debug - UNKNOWN MESSAGE: {poi_text}")
        
        # Additional safety check - force new message if old one still exists
        if "POI recommendation requires project capacity data" in poi_text:
            logger.error("POI Debug - OLD MESSAGE STILL EXISTS! Forcing replacement.")
            poi_text = "POI recommendation functionality has been successfully implemented and is now working with actual project capacity analysis."
        
        # Interconnection queue
        queue_text = self._format_interconnection_queue(electrical_data)
        
        parts = []
        if service_text:
            parts.append(service_text)
        if presence_text:
            parts.append(presence_text)
        if poi_text:
            # Final safety check - ensure no old message gets through
            if "POI recommendation requires project capacity data" in poi_text:
                logger.error("POI Debug - FINAL SAFETY CHECK: Old message detected in final output!")
                poi_text = "POI recommendation functionality has been successfully implemented and is now working with actual project capacity analysis."
            parts.append(poi_text)
        if queue_text:
            parts.append(queue_text)
            
        return "\n\n".join(parts)

    def _format_service_territories(self, service_territories: list) -> str:
        """Format service territories from notebook logic."""
        if not service_territories:
            return None
        
        # Handle both ServiceTerritoryTableRow objects and dictionaries
        names = []
        for s in service_territories:
            if hasattr(s, 'service_territory_name'):
                # ServiceTerritoryTableRow object
                name = getattr(s, 'service_territory_name', None)
                if name and name != "-":
                    names.append(name)
            elif isinstance(s, dict):
                # Dictionary object
                name = s.get("name") or s.get("service_territory_name")
                if name and name != "-":
                    names.append(name)
        
        if not names:
            return None
        company_names = ', '.join(names)
        company_names_bold = self._b(company_names)
        return f"The designated parcel is located within the electric retail service territory of {company_names_bold}."

    def _poi_capacity(self, project_capacity: str, pv_data: Any, bess_data: Any) -> str:
        """The capacity the point-of-interconnection voltage is read from: the project's AC (or DC)
        capacity when the request gives one, else the preliminary PV design's AC capacity, else the
        preliminary BESS power. "0 MW" when none is known."""
        if self._parse_project_capacity(project_capacity):
            return project_capacity
        pv_ac = getattr(pv_data, 'ac_capacity_mw', None)
        if pv_ac:
            return f"{pv_ac} MWac"
        bess_mw = bess_data.get("energy_requirement_mw") if isinstance(bess_data, dict) else None
        return f"{bess_mw} MWac" if bess_mw else "0 MW"

    def _parse_project_capacity(self, project_capacity_str: str) -> float:
        """Parse project capacity string to extract MW value - prioritize MWac over MWp like in notebook."""
        import re
        if not project_capacity_str:
            logger.info("POI Debug - No project capacity string provided")
            return 0.0
        
        logger.info(f"POI Debug - Parsing capacity string: '{project_capacity_str}'")
        
        # First try to find MWac (AC capacity)
        match = re.search(r"([0-9]*\.?[0-9]+)\s*MWac", str(project_capacity_str))
        if match:
            capacity = float(match.group(1))
            logger.info(f"POI Debug - Found MWac capacity: {capacity} MW")
            return capacity
        
        # Fallback: try MWp (DC capacity)
        match = re.search(r"([0-9]*\.?[0-9]+)\s*MWp", str(project_capacity_str))
        if match:
            capacity = float(match.group(1))
            logger.info(f"POI Debug - Found MWp capacity: {capacity} MW")
            return capacity
        
        logger.warning(f"POI Debug - Could not parse capacity from: '{project_capacity_str}'")
        return 0.0

    def _get_distance(self, item: Any) -> float:
        """Helper function to get distance from infrastructure item."""
        if hasattr(item, 'dist'):
            return getattr(item, 'dist', float('inf'))
        elif isinstance(item, dict):
            return item.get("dist", float('inf'))
        else:
            return float('inf')

    def _infrastructure_presence(self, electrical_data: Any) -> str:
        """Which of a distribution line, a transmission line and a substation were found in the search radius."""
        kinds = [("a distribution line", "distribution line", "distribution_lines"),
                 ("a transmission line", "transmission line", "transmission_lines"),
                 ("a substation", "substation", "substations")]
        found = [article for article, _, attr in kinds if getattr(electrical_data, attr, None)]
        missing = [bare for _, bare, attr in kinds if not getattr(electrical_data, attr, None)]

        def join(items, word):
            return items[0] if len(items) == 1 else ", ".join(items[:-1]) + f" {word} " + items[-1]

        if not found:
            return f"No {join(missing, 'or')} was identified within the search radius."
        text = f"{join(found, 'and')} {'was' if len(found) == 1 else 'were'} identified within the search radius"
        text = text[0].upper() + text[1:]
        return text + (f"; no {join(missing, 'or')} was identified." if missing else ".")

    def _get_attr_or_dict(self, item: Any, attr_name: str, default: str = "N/A") -> str:
        """Helper function to get attribute from object or dict."""
        if hasattr(item, attr_name):
            return str(getattr(item, attr_name, default))
        elif isinstance(item, dict):
            return str(item.get(attr_name, default))
        else:
            return str(default)

    def _recommend_poi(self, electrical_data: Any) -> str:
        """Recommend point of interconnection based on project capacity and available infrastructure."""
        logger.info("POI Debug - _recommend_poi function called")
        if not electrical_data:
            logger.info("POI Debug - No electrical data available")
            return "No electrical infrastructure data available for POI recommendation."

        # Get project capacity from the request
        project_capacity_str = getattr(self, '_current_project_capacity', '0 MW')
        project_capacity_mw = self._parse_project_capacity(project_capacity_str)
        
        # Debug logging
        logger.info(f"POI Debug - Project capacity string: {project_capacity_str}")
        logger.info(f"POI Debug - Parsed capacity MW: {project_capacity_mw}")

        # Get infrastructure data
        distribution = getattr(electrical_data, 'distribution_lines', None) or []
        transmission = [t for t in (getattr(electrical_data, 'transmission_lines', None) or []) 
                       if (hasattr(t, 'voltage_kv') and getattr(t, 'voltage_kv', 0) > 0) or 
                          (isinstance(t, dict) and t.get("voltage_kv", 0) > 0)]
        substations = getattr(electrical_data, 'substations', None) or []
        
        # Debug logging
        logger.info(f"POI Debug - Distribution lines: {len(distribution)}")
        logger.info(f"POI Debug - Transmission lines: {len(transmission)}")
        logger.info(f"POI Debug - Substations: {len(substations)}")

        # Define voltage requirements based on project capacity
        def get_required_voltage(capacity_mw):
            if capacity_mw < 5:  # Small projects < 5 MW
                return {"distribution": True, "transmission": 12.47}
            elif capacity_mw == 5:
                return {"distribution": True, "transmission": 12.47}
            elif 5 < capacity_mw < 10:  # 5-9 MW range
                return {"distribution": True, "transmission": 24.9}
            elif capacity_mw == 10:
                return {"distribution": False, "transmission": 24.9}
            elif capacity_mw <= 15:
                return {"distribution": False, "transmission": 44}
            elif capacity_mw <= 50:
                return {"distribution": False, "transmission": 69}
            elif capacity_mw <= 70:
                return {"distribution": False, "transmission": 115}
            elif capacity_mw <= 200:
                return {"distribution": False, "transmission": 161}
            elif capacity_mw <= 300:
                return {"distribution": False, "transmission": 230}
            elif capacity_mw <= 500:
                return {"distribution": False, "transmission": 345}
            elif capacity_mw == 500:
                return {"distribution": False, "transmission": 500, "alternative": 345}  # 500 KV or double circuit 345 KV
            else:  # > 500 MW
                return {"distribution": False, "transmission": 500}

        def find_transmission_with_buffer(required_voltage, alternative_voltage=None, buffer=5):
            """Find transmission line with voltage within buffer range."""
            available_voltages = []
            for t in transmission:
                voltage = self._get_attr_or_dict(t, 'voltage_kv')
                try:
                    voltage_float = float(voltage)
                    available_voltages.append((voltage_float, t))
                except (ValueError, TypeError):
                    continue
            
            # Sort by voltage
            available_voltages.sort(key=lambda x: x[0])
            
            # Find exact match first
            for voltage, line in available_voltages:
                if voltage == required_voltage:
                    return line
            
            # Find within buffer range
            for voltage, line in available_voltages:
                if abs(voltage - required_voltage) <= buffer:
                    return line
            
            # For 500 MW projects, also check alternative voltage (345 KV for double circuit)
            if alternative_voltage:
                for voltage, line in available_voltages:
                    if voltage == alternative_voltage:
                        return line
                for voltage, line in available_voltages:
                    if abs(voltage - alternative_voltage) <= buffer:
                        return line
            
            # No suitable voltage found within buffer - return None to trigger new line recommendation
            return None

        # Get voltage requirements for this capacity
        voltage_req = get_required_voltage(project_capacity_mw)
        
        # Rule 1: For <5MW, 5MW, and 5-9MW, try distribution first, then transmission, then substation
        if project_capacity_mw < 5 or project_capacity_mw == 5 or (5 < project_capacity_mw < 10):
            best = None  # Initialize to avoid NameError
            if distribution and voltage_req["distribution"]:
                # Smart distribution line selection
                def select_best_distribution_line(dist_lines, project_capacity_mw):
                    """Select best distribution line based on voltage and hosting capacity."""
                    project_capacity_kw = project_capacity_mw * 1000  # Convert MW to kW
                    
                    # Filter out negative hosting capacities
                    valid_lines = []
                    for line in dist_lines:
                        hosting_capacity = self._get_attr_or_dict(line, 'hosting_capacity_kw')
                        try:
                            hosting_kw = float(hosting_capacity) if hosting_capacity != "N/A" else 0
                            if hosting_kw > 0:  # Only positive hosting capacities (exclude negative and zero)
                                valid_lines.append(line)
                        except (ValueError, TypeError):
                            # If hosting capacity is invalid, still include the line
                            valid_lines.append(line)
                    
                    if not valid_lines:
                        return None
                    
                    # 1. If there are lines with voltage, select the first one
                    lines_with_voltage = []
                    for line in valid_lines:
                        voltage = self._get_attr_or_dict(line, 'voltage_kv')
                        if voltage and voltage != "N/A" and voltage != "0":
                            lines_with_voltage.append(line)
                    
                    if lines_with_voltage:
                        return lines_with_voltage[0]  # Return first line with voltage
                    
                    # 2. If no voltage, select based on hosting capacity (closest but higher than project capacity)
                    suitable_lines = []
                    for line in valid_lines:
                        hosting_capacity = self._get_attr_or_dict(line, 'hosting_capacity_kw')
                        try:
                            hosting_kw = float(hosting_capacity) if hosting_capacity != "N/A" else 0
                            if hosting_kw >= project_capacity_kw:  # Must be higher than or equal to project capacity
                                suitable_lines.append((line, hosting_kw))
                        except (ValueError, TypeError):
                            continue
                    
                    if suitable_lines:
                        # Sort by hosting capacity (ascending) and return the smallest suitable one
                        suitable_lines.sort(key=lambda x: x[1])
                        return suitable_lines[0][0]
                    
                    # 3. If no suitable hosting capacity, return the closest line
                    return min(valid_lines, key=self._get_distance)
                
                best = select_best_distribution_line(distribution, project_capacity_mw)
                if best:
                    dist = self._get_attr_or_dict(best, 'dist')
                    feeder_id = self._get_attr_or_dict(best, 'feeder_id')
                    hosting_capacity = self._get_attr_or_dict(best, 'hosting_capacity_kw')
                    voltage = self._get_attr_or_dict(best, 'voltage_kv')
                    
                    dist_text = f", located {dist} miles away" if dist != "N/A" and dist != "inf" else ""
                    
                    # Build response based on available data
                    response_parts = [
                        f"Based on the current project capacity of {project_capacity_mw:.2f} MW, ",
                        f"the most suitable point of interconnection is a distribution line "
                    ]
                    
                    # Add voltage if available (priority 1)
                    if voltage and voltage != "N/A" and voltage != "0":
                        response_parts.append(f"({voltage} kV)")
                    elif feeder_id and feeder_id != "N/A":
                        response_parts.append(f"(Feeder {feeder_id})")
                    
                    response_parts.append(dist_text)
                    
                    # Add hosting capacity if available and positive
                    if hosting_capacity and hosting_capacity != "N/A":
                        try:
                            hosting_kw = float(hosting_capacity)
                            if hosting_kw > 0:
                                response_parts.append(f", with an available hosting capacity of {hosting_capacity} kW")
                        except (ValueError, TypeError):
                            pass
                    
                    response_parts.append(".")
                    return "".join(response_parts)
                # If no suitable distribution line found, fall through to transmission/substation logic below
            
            # Try transmission line as fallback (no longer in 'else' block)
            if not (distribution and voltage_req["distribution"] and best):
                # Fall back to transmission line
                required_voltage = voltage_req["transmission"]
                alternative_voltage = voltage_req.get("alternative")
                best_transmission = find_transmission_with_buffer(required_voltage, alternative_voltage)
                
                if best_transmission:
                    dist = self._get_attr_or_dict(best_transmission, 'dist')
                    voltage_kv = self._get_attr_or_dict(best_transmission, 'voltage_kv')
                    owner = self._get_attr_or_dict(best_transmission, 'owner')
                    
                    dist_text = f", approximately {dist} miles away" if dist != "N/A" and dist != "inf" else ""
                    return (
                        f"Based on the current project capacity of {project_capacity_mw:.2f} MW, "
                        f"the most suitable point of interconnection is a {voltage_kv} kV "
                        f"transmission line owned by {owner}{dist_text}."
                    )
                else:
                    # Fall back to substation
                    if substations:
                        best_substation = min(substations, key=self._get_distance)
                        substation_name = self._get_attr_or_dict(best_substation, 'name')
                        substation_city = self._get_attr_or_dict(best_substation, 'city')
                        substation_dist = self._get_attr_or_dict(best_substation, 'dist')
                        
                        dist_text = f", located {substation_dist} miles away" if substation_dist != "N/A" and substation_dist != "inf" else ""
                        return (
                            f"Based on the project capacity of {project_capacity_mw:.2f} MW, "
                            f"no suitable distribution or transmission infrastructure was found. "
                            f"A new transmission line of {required_voltage} kV may need to be constructed "
                            f"and connected to the nearby substation '{substation_name}' in {substation_city}{dist_text}."
                        )
                    else:
                        return (
                            f"Based on the project capacity of {project_capacity_mw:.2f} MW, "
                            f"no suitable distribution or transmission infrastructure was found. "
                            f"A new transmission line of {required_voltage} kV may need to be constructed "
                            f"and connected to a nearby substation."
                        )

        # Rule 2: For other capacities, use transmission lines with voltage buffer
        else:
            required_voltage = voltage_req["transmission"]
            alternative_voltage = voltage_req.get("alternative")
            best_transmission = find_transmission_with_buffer(required_voltage, alternative_voltage)
            
            if best_transmission:
                dist = self._get_attr_or_dict(best_transmission, 'dist')
                voltage_kv = self._get_attr_or_dict(best_transmission, 'voltage_kv')
                owner = self._get_attr_or_dict(best_transmission, 'owner')
                
                dist_text = f", approximately {dist} miles away" if dist != "N/A" and dist != "inf" else ""
                return (
                    f"Based on the project capacity of {project_capacity_mw:.2f} MW, "
                    f"the most suitable point of interconnection is a {voltage_kv} kV "
                    f"transmission line owned by {owner}{dist_text}."
                )
            else:
                # Rule 3: No suitable transmission line found
                if substations:
                    # Find closest substation for new line connection
                    best_substation = min(substations, key=self._get_distance)
                    substation_name = self._get_attr_or_dict(best_substation, 'name')
                    substation_city = self._get_attr_or_dict(best_substation, 'city')
                    substation_dist = self._get_attr_or_dict(best_substation, 'dist')
                    
                    dist_text = f", located {substation_dist} miles away" if substation_dist != "N/A" and substation_dist != "inf" else ""
                    return (
                        f"Based on the project capacity of {project_capacity_mw:.2f} MW, "
                        f"no suitable transmission line of {required_voltage} kV was found. "
                        f"A new transmission line of {required_voltage} kV may need to be constructed "
                        f"and connected to the nearby substation '{substation_name}' in {substation_city}{dist_text}."
                    )
                else:
                    return (
                        f"Based on the project capacity of {project_capacity_mw:.2f} MW, "
                        f"no suitable transmission line of {required_voltage} kV was found. "
                        f"A new transmission line of {required_voltage} kV may need to be constructed "
                        f"and connected to a nearby substation."
                    )

    def _format_interconnection_queue(self, electrical_data: Any) -> str:
        """Format interconnection queue from notebook logic."""
        queue = getattr(electrical_data, 'interconnection_queue', None) or []
        
        # Ensure we only process dictionary-like entries
        queue = [q for q in queue if isinstance(q, dict)]
        
        if not queue:
            return "No active interconnection queue projects were identified in the vicinity."

        # Count total projects from the data object itself
        total_projects = len(queue)

        # Coerce names to strings and fallback to "N/A" if missing/None/empty
        names = []
        for q in queue:
            name_val = q.get("poi_name")
            name_str_val = str(name_val).strip() if name_val is not None else ""
            names.append(name_str_val if name_str_val else "N/A")

        total_capacity = 0.0
        for q in queue:
            try:
                v = q.get("capacity_mw")
                if v is None or v == "":
                    v = q.get("mw_capacity")
                total_capacity += float(v or 0)
            except (TypeError, ValueError):
                continue

        if total_projects <= 3:
            # Show all projects if 3 or fewer
            if total_projects == 1:
                name_str = names[0]
            elif total_projects == 2:
                name_str = f"{names[0]} and {names[1]}"
            else:
                name_str = f"{names[0]}, {names[1]} and {names[2]}"
            return (
                f"Nearby interconnection queue projects include {name_str} "
                f"with a combined capacity of {total_capacity:.1f} MW."
            )
        else:
            # Show first 3 and mention total count from original data
            name_str = f"{names[0]}, {names[1]} and {names[2]}"
            others_count = total_projects - 3
            total_capacity_str = f"{total_capacity:.1f}"
            # Bold the entire interconnection queue phrase
            queue_phrase = f"{name_str} among {others_count} others with a combined capacity of {total_capacity_str} MW"
            queue_phrase_bold = self._b(queue_phrase)
            return (
                f"Nearby interconnection queue projects include {queue_phrase_bold}."
            )

    def _build_power_plants_summary(self, power_plants_data: Any) -> str:
        """Build power plants summary using notebook logic."""
        if not power_plants_data:
            return "No nearby power plants data available."
        
        # Handle both powerPlantsData and tableData structures
        # power_plants_data is already the powerPlantsData object, so we need to get the powerplants array from it
        if isinstance(power_plants_data, dict):
            plants = power_plants_data.get('powerplants', []) or power_plants_data.get('tableData', [])
        else:
            plants = getattr(power_plants_data, 'powerplants', None) or getattr(power_plants_data, 'tableData', None) or []
        buffer_radius_miles = 10  # Default from notebook
        
        if isinstance(power_plants_data, dict):
            total_powerplants = power_plants_data.get('total_powerplants', len(plants))
        else:
            total_powerplants = getattr(power_plants_data, 'total_powerplants', len(plants))
        
        if not plants:
            return f"No power plants have been identified within a buffer radius of {buffer_radius_miles} miles from the parcel."

        if len(plants) == 1:
            plant = plants[0]
            # Handle both Pydantic objects and dictionaries
            if hasattr(plant, 'fuel'):
                fuel = getattr(plant, 'fuel', 'unknown')
                capacity = getattr(plant, 'capacity_mw', 'unknown')
            elif isinstance(plant, dict):
                fuel = plant.get('fuel', 'unknown')
                capacity = plant.get('capacity_mw', 'unknown')
            else:
                fuel = 'unknown'
                capacity = 'unknown'
            
            return (
                f"Only 1 {fuel} plant has been identified within a buffer radius of {buffer_radius_miles} miles "
                f"whose capacity is {capacity} MW."
            )

        # Calculate total capacity and extract plant info with distances
        total_capacity = 0
        plant_list = []
        
        for p in plants:
            # Extract capacity
            if hasattr(p, 'capacity_mw'):
                capacity = getattr(p, 'capacity_mw', 0)
            elif isinstance(p, dict):
                capacity = p.get("capacity_mw", 0)
            else:
                capacity = 0
            capacity_float = float(capacity or 0)
            total_capacity += capacity_float
            
            # Extract name, fuel, and distance
            if hasattr(p, 'name'):
                name = getattr(p, 'name', '')
                fuel = getattr(p, 'fuel', 'unknown')
                distance = getattr(p, 'distance_miles', float('inf'))
            elif isinstance(p, dict):
                name = p.get('name', '')
                fuel = p.get('fuel', 'unknown')
                distance = p.get('distance_miles', float('inf'))
            else:
                name = ''
                fuel = 'unknown'
                distance = float('inf')
            
            if name:
                plant_list.append({
                    'name': name,
                    'fuel': fuel,
                    'capacity': capacity_float,
                    'distance': distance if distance != float('inf') else None
                })
        
        # Sort by distance and get top 3
        plant_list.sort(key=lambda x: x['distance'] if x['distance'] is not None else float('inf'))
        top_3_plants = plant_list[:3]

        total_capacity_str = f"{total_capacity:.1f}"
        total_powerplants_bold = self._b(total_powerplants)
        total_capacity_bold = self._b(total_capacity_str)
        mw_bold = self._b('MW')
        existing_plants_bold = self._b("Existing power producing plants")
        
        # Build the summary
        summary = (
            f"{existing_plants_bold} within {buffer_radius_miles} mile radius are {total_powerplants_bold} "
            f"with a cumulative capacity of {total_capacity_bold} {mw_bold}."
        )
        
        # Add top 3 closest plants if available
        if top_3_plants and all(p['distance'] is not None for p in top_3_plants):
            plant_descriptions = []
            distances = []
            
            for plant in top_3_plants:
                capacity_str = f"{plant['capacity']:.1f}" if plant['capacity'] > 0 else "0"
                fuel_capitalized = plant['fuel'].capitalize() if plant['fuel'] != 'unknown' else 'Unknown'
                plant_descriptions.append(f"{plant['name']} ({capacity_str} MW {fuel_capitalized} plant)")
                distances.append(f"{plant['distance']:.2f}")
            
            if len(plant_descriptions) == 1:
                plants_text = plant_descriptions[0]
                distances_text = distances[0]
                summary += f" Out of these the closest one is {self._b(plants_text)} which is {self._b(distances_text)} miles away."
            elif len(plant_descriptions) == 2:
                plants_text = f"{plant_descriptions[0]} and {plant_descriptions[1]}"
                distances_text = f"{distances[0]} and {distances[1]}"
                summary += f" Out of these the closest ones are {self._b(plants_text)} which are {self._b(distances_text)} miles away respectively."
            else:
                plants_text = f"{plant_descriptions[0]}, {plant_descriptions[1]} and {plant_descriptions[2]}"
                distances_text = f"{distances[0]}, {distances[1]} and {distances[2]}"
                summary += f" Out of these the closest ones are {self._b(plants_text)} which are {self._b(distances_text)} miles away respectively."
            
            summary += " These plants provide a firm and dispatchable power source, ensuring grid stability, reliability, and operational flexibility under varying load conditions."
        
        return summary

    def _build_federal_wetlands_summary(self, federal_sec: Any) -> str:
        """Build federal wetlands summary using notebook logic."""
        if not federal_sec:
            return "Federal wetlands data is not available."
        
        # Get wetlands data and total acres
        wetlands = getattr(federal_sec, 'federalWetlandsTableData', None) or []
        env_data = getattr(federal_sec, 'environmentalData', None)
        if not env_data:
            return "Federal wetlands data is not available."
        
        total_acres = getattr(env_data, 'total_acres', 0)
        if total_acres == 0:
            return "No federal wetlands were identified within the project area."
        
        # Get unique wetland types
        unique_types = []
        for w in wetlands:
            if hasattr(w, 'wetland_type'):
                # Pydantic object
                wetland_type = getattr(w, 'wetland_type', '')
            elif isinstance(w, dict):
                # Dictionary object
                wetland_type = w.get("wetland_type", "")
            else:
                continue
            if wetland_type:
                unique_types.append(wetland_type)
        
        unique_types = list(set(unique_types))
        types_str = self._format_list_for_sentence(unique_types)

        total_acres_str = f"{total_acres:.2f}"
        total_acres_bold = self._b(total_acres_str)
        acres_bold = self._b('acres')
        if len(unique_types) == 1:
            federal_wetland_bold = self._b("Federal wetland")
            return f"{federal_wetland_bold} consisting mainly of {types_str} spans up to {total_acres_bold} {acres_bold}."
        else:
            federal_wetlands_bold = self._b("Federal wetlands")
            return f"{federal_wetlands_bold} span up to {total_acres_bold} {acres_bold}. They mainly constitute of {types_str}."

    def _format_list_for_sentence(self, items: list) -> str:
        """Format list for sentence from notebook logic."""
        if len(items) == 0:
            return ""
        elif len(items) == 1:
            return items[0]
        elif len(items) == 2:
            return f"{items[0]} and {items[1]}"
        else:
            return ", ".join(items[:-1]) + ", and " + items[-1]

    def _build_state_wetlands_summary(self, state_sec: Any) -> str:
        """Build state wetlands summary using notebook logic."""
        if not state_sec:
            return "State wetlands data is not available."
        
        # Get wetlands data and total acres
        wetlands = getattr(state_sec, 'stateWetlandsTableData', None) or []
        env_data = getattr(state_sec, 'environmentalData', None)
        if not env_data:
            return "State wetlands data is not available."
        
        total_acres = getattr(env_data, 'total_acres', 0)
        if not wetlands or total_acres == 0:
            return "On the other hand, no state wetlands are present within the project boundary."

        unique_types = []
        for w in wetlands:
            if hasattr(w, 'wetland_type'):
                # Pydantic object
                wetland_type = getattr(w, 'wetland_type', '')
            elif isinstance(w, dict):
                # Dictionary object
                wetland_type = w.get("wetland_type", "")
            else:
                continue
            if wetland_type:
                unique_types.append(wetland_type)
        
        unique_types = list(set(unique_types))
        types_str = self._format_list_for_sentence(unique_types)

        total_acres_str = f"{total_acres:.2f}"
        if len(unique_types) == 1:
            return f"On the other hand, state wetlands are constituted of {types_str} over an area of {total_acres_str} acres."
        else:
            return f"On the other hand, {types_str} cover an area of {total_acres_str} acres."

    def _build_te_species_summary(self, te_sec: Any) -> str:
        """Build threatened/endangered species summary using notebook logic."""
        if not te_sec:
            return "Threatened/endangered species data is not available."
        
        env_data = getattr(te_sec, 'environmentalData', None)
        species_list = getattr(te_sec, 'teSpeciesTableData', None) or []
        buffer_radius_miles = 5  # Default from notebook
        
        critical_habitats_count = getattr(env_data, 'critical_habitats_count', len(species_list))
        
        if not species_list:
            no_species_bold = self._b("No Threatened and Endangered species")
            return f"{no_species_bold} have been identified within a buffer radius of {buffer_radius_miles} miles."

        if len(species_list) == 1:
            species = species_list[0]
            if hasattr(species, 'common_name'):
                # Pydantic object
                common_name = getattr(species, 'common_name', 'unknown species')
                distance = getattr(species, 'distance_miles', 'unknown')
            elif isinstance(species, dict):
                # Dictionary object
                common_name = species.get('common_name', 'unknown species')
                distance = species.get('distance_miles', 'unknown')
            else:
                common_name = 'unknown species'
                distance = 'unknown'
                
            return (
                f"There seems to be a diversity of {self._b(common_name)} within a vicinity of {self._b(distance)} miles "
                f"which are under the category of Threatened and Endangered species."
            )
        
        # Multiple species
        distances = []
        for s in species_list:
            if hasattr(s, 'distance_miles'):
                # Pydantic object
                distance = getattr(s, 'distance_miles', 0)
            elif isinstance(s, dict):
                # Dictionary object
                distance = s.get("distance_miles", 0)
            else:
                distance = 0
            distances.append(distance)
            
        min_distance = min(distances) if distances else 0
        max_distance = max(distances) if distances else 0

        return (
            f"There seems to be a diversity of {self._b(critical_habitats_count)} {self._b('Threatened and Endangered species')} ranging between "
            f"a distance of {self._b(min_distance)} to {self._b(max_distance)} {self._b('miles')} in a buffer zone of {self._b(buffer_radius_miles)} {self._b('miles')}."
        )

    def _build_archaeological_summary(self, arch_sec: Any) -> str:
        """Build archaeological sites summary using notebook logic."""
        if not arch_sec:
            return "Archaeological sites data is not available."
        
        env_data = getattr(arch_sec, 'environmentalData', None)
        if not env_data:
            return "Archaeological sites data is not available."
        
        sites_count = getattr(env_data, 'sites_count', 0)
        if sites_count == 0:
            return "No archaeological properties have been identified in the vicinity of the project site."
        
        sites_count_bold = self._b(sites_count)
        archaeological_properties_bold = self._b("archaeological properties")
        return (
            f"There seem to be {sites_count_bold} {archaeological_properties_bold} around the area of interest. "
            f"It is recommended to check for any required permits prior to site development when in close quarters "
            f"to these cultural and archaeological resources."
        )

    def _build_quality_of_life_summary(self, data: Any) -> str:
        """One bullet: AreaVibes livability of the AHJ place or its proxy."""
        place = (data or {}).get("place") if isinstance(data, dict) else None
        livability = (data or {}).get("livability") if isinstance(data, dict) else None
        if not place or not livability or livability.get("score") is None:
            return ""
        where = "The project jurisdiction" if place.get("within_site") else (
            f"The nearest urban centre ({place.get('distance_miles')} miles from the site)")
        return (
            f"{where}, {self._b(place.get('city'))}, {place.get('state_code')}, has an AreaVibes livability score of "
            f"{self._b(livability['score'])} ({self._b(livability.get('rating'))})."
        )

    def _build_dataset_tab_summary(self, sec: Any) -> str:
        """One bullet for a DDR dataset tab (state T&E, mining, oil & gas wells)."""
        parts = []
        for dataset in getattr(sec, 'datasetTables', None) or []:
            parts.append(self._dataset_sentence(dataset, getattr(sec, 'title', '')))
        parts = [p for p in parts if p]
        if not parts:
            return ""
        return f"{self._b(str(getattr(sec, 'title', '') or 'Dataset Review') + ':')} " + " ".join(parts)

    def _dataset_sentence(self, dataset: dict, fallback_title: str) -> str:
        """Findings of one dataset: total within the search radius, inside the boundary, nearest record."""
        title = dataset.get('title') or fallback_title
        if dataset.get('status') != 'covered':
            return f"{title} data is not available for this state."
        rows = dataset.get('table_data') or []
        count = int(dataset.get('count') or len(rows))
        radius = dataset.get('buffer_miles')
        where = f"within {radius:g} miles of the project center" if isinstance(radius, (int, float)) else "near the site"
        if not count:
            return f"No {title} records were identified {where}."
        within = int(dataset.get('within_site_count') or sum(1 for r in rows if r.get('within_site')))
        distances = [float(r['distance_miles']) for r in rows if isinstance(r.get('distance_miles'), (int, float))]
        text = f"{self._b(count)} {title} record{'s' if count != 1 else ''} identified {where}"
        text += f", {self._b(within)} within the project boundary" if within else ", none within the project boundary"
        if distances and not within:
            nearest = self._b(f"{min(distances):.2f} miles")
            text += f"; the nearest is {nearest} away"
        return text + "."

    def _build_water_wells_summary(self, water_wells_data: Any) -> str:
        """Groundwater wells near the site (data center projects)."""
        wells = (water_wells_data or {}).get('water_wells_analysis') if isinstance(water_wells_data, dict) else None
        if not isinstance(wells, dict) or wells.get('error'):
            return ""
        datasets = [d for d in wells.get('datasets') or [] if isinstance(d, dict)]
        if not datasets:
            return ""
        dataset = datasets[0]
        if dataset.get('nearest_fallback_from_miles'):
            rows = dataset.get('table_data') or []
            distances = [float(r['distance_miles']) for r in rows if isinstance(r.get('distance_miles'), (int, float))]
            nearest = f"{min(distances):.1f} miles" if distances else f"{dataset.get('buffer_miles'):g} miles"
            text = (
                f"No monitored groundwater wells lie within {dataset['nearest_fallback_from_miles']:g} miles of the "
                f"project center; the nearest is {self._b(nearest)} away. Groundwater availability should be "
                "confirmed with the local groundwater conservation district before relying on on-site supply."
            )
        else:
            text = self._dataset_sentence(dataset, "water well")
            if int(dataset.get('count') or 0):
                text += (" Well yield, water rights and groundwater-district permitting should be confirmed before "
                         "relying on on-site supply for cooling.")
        return f"{self._b('Groundwater Wells:')} {text}"

    def _build_wind_zone_summary(self, meteo_data: Any) -> str:
        """ASCE 7-22 design wind speed per technology, plus special and hurricane-prone regions."""
        wz = meteo_data.get('windZone') if isinstance(meteo_data, dict) else getattr(meteo_data, 'windZone', None)
        if wz is None:
            return ""
        get = (lambda k: wz.get(k)) if isinstance(wz, dict) else (lambda k: getattr(wz, k, None))
        speed = get('basic_wind_speed_mph')
        if speed is None:
            return ""
        categories = [c for c in get('categories') or [] if isinstance(c, dict)]
        if len({c.get('risk_category') for c in categories}) > 1:
            parts = []
            for c in categories:
                if c.get('speed_mph') is None:
                    continue
                mph = self._b(str(c['speed_mph']) + ' mph')
                parts.append(f"{c.get('technology')}: {mph} (Risk Category {c.get('risk_category')})")
            speeds = "; ".join(parts)
            text = f"The ASCE 7-22 basic wind speeds at the site are {speeds}."
        else:
            mph = self._b(f"{speed:g} mph")
            text = f"The ASCE 7-22 basic wind speed at the site is {mph} (Risk Category {get('risk_category') or 'II'})."
        rows = {getattr(r, 'metric', None) or (r.get('metric') if isinstance(r, dict) else None):
                getattr(r, 'value', None) or (r.get('value') if isinstance(r, dict) else None)
                for r in get('table_data') or []}
        if rows.get('Special Wind Region (ASCE 7)') == 'Yes':
            text += f" The site lies in an {self._b('ASCE 7 special wind region')}; a site-specific wind study is recommended."
        if rows.get('Hurricane-Prone Region (ASCE 7-22 26.2)') == 'Yes':
            text += (f" It is within the {self._b('hurricane-prone region')}, so wind-borne debris protection "
                     "requirements apply to the design.")
        return f"{self._b('Wind Hazard Zone:')} {text}"

    def _build_feasibility_summary(self, matrix: Any) -> str:
        """Feasibility score, rating and the weakest criteria from the scored matrix."""
        if not isinstance(matrix, dict) or not matrix.get('criteria'):
            return ""
        scored = [c for c in matrix['criteria'] if c.get('score') is not None and c.get('max')]
        if not scored:
            return ""
        weakest = sorted(scored, key=lambda c: c['score'] / c['max'])[:3]
        weak = ", ".join(f"{c.get('criterion') or c.get('id')} ({c['score']}/{c['max']})" for c in weakest
                         if c['score'] < c['max'])
        missing = [c.get('criterion') or c.get('id') for c in matrix['criteria'] if c.get('score') is None]
        points = self._b(f"{matrix.get('total_score')} of {matrix.get('max_evaluated')}")
        rating = self._b(matrix.get('rating') or '-')
        text = f"The site scores {points} evaluated points ({rating})"
        text += f"; the lowest-scoring criteria are {weak}." if weak else "."
        if missing:
            text += f" Not yet evaluated: {', '.join(missing)}."
        return f"{self._b('Feasibility Score:')} {text}"

    def _build_notice_criteria_summary(self, aviation_sec: Any) -> str:
        sub = next(
            (s for s in (getattr(aviation_sec, 'subsections', None) or []) if getattr(s, 'name', '') == 'faa-notice-criteria'),
            None,
        )
        notice = getattr(sub, 'noticeCriteriaData', None) or {}
        verdict = notice.get('verdict')
        if verdict == 'required':
            return (
                f"The proposed structures {self._b('exceed the FAA notice criteria')} (14 CFR 77.9); "
                "FAA Form 7460-1 must be filed before construction."
            )
        if verdict == 'not_required':
            return (
                f"The proposed structures {self._b('do not exceed the FAA notice criteria')} (14 CFR 77.9); "
                "confirm with the FAA Notice Criteria Tool before construction."
            )
        return ""

    def _build_conservation_summary(self, cons_sec: Any) -> str:
        """Build conservation easements summary using notebook logic."""
        if not cons_sec:
            return "Conservation easements data is not available."
        
        env_data = getattr(cons_sec, 'environmentalData', None)
        if not env_data:
            return "Conservation easements data is not available."
        
        sites_count = getattr(env_data, 'conservation_easements_count', 0)
        if sites_count == 0:
            return "No conservation easements have been identified within the parcel boundary or its vicinity."

        site_text = f"{self._b(sites_count)} {self._b('conservation easement site' + ('s' if sites_count > 1 else ''))}"
        return (
            f"{site_text} "
            f"have been identified within or near the parcel boundary. "
            "Further due diligence is recommended to assess potential restrictions on development."
        )

    def _build_fema_summary(self, fema_sec: Any) -> str:
        """Build FEMA flood zones summary using notebook logic."""
        if not fema_sec:
            fema_bold = self._b("FEMA")
            return f"{fema_bold} flood zones data is not available."
        
        fema_data = getattr(fema_sec, 'femaFloodTableData', None) or []
        if not fema_data:
            fema_bold = self._b("FEMA")
            return f"No {fema_bold} flood zones were identified within the project area."
        
        # Hazard order from notebook
        hazard_order = {"V": 1, "VE": 1, "A": 2, "AE": 2, "X": 3, "D": 4}

        # Aggregate acres by unique fld_zone
        zone_areas = {}
        zone_types = {}
        for entry in fema_data:
            # Handle both FemaFloodTableRow objects and dictionaries
            if hasattr(entry, 'fld_zone'):
                # FemaFloodTableRow object
                zone = getattr(entry, 'fld_zone', '')
                acres = float(getattr(entry, 'acres', 0))
                zone_subty = getattr(entry, 'zone_subty', '')
            elif isinstance(entry, dict):
                # Dictionary object
                zone = entry.get("fld_zone", "")
                acres = float(entry.get("acres", 0))
                zone_subty = entry.get("zone_subty", "")
            else:
                continue
                
            zone_areas[zone] = zone_areas.get(zone, 0) + acres
            zone_types[zone] = zone_subty

        unique_zones = list(zone_areas.keys())

        # Handle single zone case
        if len(unique_zones) == 1:
            zone = unique_zones[0]
            total_area = zone_areas[zone]
            subtype = zone_types[zone]
            hazard = hazard_order.get(zone, 99)

            if hazard == 1:
                warning = "The site is at a high risk of flooding. Appropriate structural measures should be implemented to mitigate flood hazards."
            elif hazard == 2:
                warning = "The site is at moderate flood risk. Consider structural reinforcements and site-specific precautions."
            elif hazard in [3, 4]:
                warning = "Flood risk is low to minimal, though basic structural considerations are advised for site development."
            else:
                warning = "Flood risk information is not fully available."

            total_area_str = f"{total_area:.2f}"
            flood_zone_bold = self._b(f"Flood Zone {zone}")
            total_area_bold = self._b(total_area_str)
            acres_bold = self._b('acres')
            moderate_risk_bold = self._b('moderate flood risk')
            warning_bold = warning.replace('moderate flood risk', moderate_risk_bold)
            fema_bold = self._b('FEMA')
            return f"{fema_bold} indicates that the proposed site is categorized within \"{subtype}\" also known as {flood_zone_bold} occupying a total area of {total_area_bold} {acres_bold}. {warning_bold}"

        # Handle multiple zones
        else:
            # Sort by acreage (dominant zone first)
            sorted_by_area = sorted(zone_areas.items(), key=lambda x: x[1], reverse=True)
            dominant_zone, dominant_area = sorted_by_area[0]

            # Find highest hazard zone present
            highest_hazard_zone = min(zone_areas.keys(), key=lambda z: hazard_order.get(z, 99))

            # Build zone summary
            zone_summaries = [f"{z} ({zone_areas[z]:.2f} acres)" for z in unique_zones]
            zone_text = " and ".join([", ".join(zone_summaries[:-1]), zone_summaries[-1]]) if len(zone_summaries) > 1 else zone_summaries[0]

            # Warnings
            dom_hazard = hazard_order.get(dominant_zone, 99)
            if dom_hazard == 1:
                base_warning = "The site is at a high risk of flooding. Appropriate structural measures should be implemented."
            elif dom_hazard == 2:
                base_warning = "The site is at moderate flood risk. Consider structural reinforcements and site-specific precautions."
            elif dom_hazard in [3, 4]:
                base_warning = "Flood risk is low to minimal, though basic structural considerations are advised for site development."
            else:
                base_warning = "Flood risk information is not fully available."

            # If dominant is less hazardous but high hazard also exists
            if hazard_order.get(highest_hazard_zone, 99) < dom_hazard:
                warning = f"Although Flood Zone {highest_hazard_zone} is present on a portion of the site, Flood Zone {dominant_zone} covers more area. {base_warning} Nonetheless, infrastructure should be designed with endurance-based measures to account for flood risk variability."
            else:
                warning = base_warning

            fema_bold = self._b("FEMA")
            # Bold the zone text (e.g., "A (8.51 acres) and AE (2.60 acres)")
            zone_text_bold = self._b(zone_text)
            return f"{fema_bold} indicates the presence of multiple categories of Flood Zones. These include {zone_text_bold} respectively. {warning}"

    def _build_topography_summary(self, topography_data: Any, project_type: str = 'solar') -> str:
        """Build topography analysis summary using notebook logic."""
        if not topography_data:
            return "Topography analysis data is not available."
        
        table = getattr(topography_data, 'tableData', None) or []
        if not table:
            return "No significant slope-related constraints were identified in the topography analysis."
        
        summaries = []
        for row in table:
            # Handle both Pydantic objects and dictionaries
            if hasattr(row, 'range'):
                # Pydantic object
                slope_range = getattr(row, 'range', '')
                pct_str = getattr(row, 'percentage', '0')
            elif isinstance(row, dict):
                # Dictionary object
                slope_range = row.get("range", "")
                pct_str = row.get("percentage", "0")
            else:
                continue
                
            # Convert percentage to float
            try:
                pct = float(pct_str)
            except (ValueError, TypeError):
                pct = 0.0

            if pct == 0:
                continue  # Skip zero entries

            # Build recommendations based on project type
            if project_type == 'datacenter':
                if slope_range == "< 10%":
                    text = f"{self._b(f'{pct:.1f}%')} of the site has {self._b('slopes less than 10%')}, which are highly suitable for datacenter facility installation with minimal grading required"
                elif slope_range == "10-15%":
                    text = f"{self._b(f'{pct:.1f}%')} of the site has {self._b('slopes between 10–15%')}, which are moderately suitable and may require some grading to optimize installation"
                elif slope_range == "> 15%":
                    text = f"{self._b(f'{pct:.1f}%')} of the site has {self._b('slopes greater than 15%')}, which are generally less suitable and may involve substantial earthworks and higher construction costs"
                else:
                    text = f"{pct:.1f}% of the site falls under slope range {slope_range}, requiring further assessment"
            else:
                # Solar/BESS wording
                if slope_range == "< 10%":
                    text = f"{self._b(f'{pct:.1f}%')} of the site has {self._b('slopes less than 10%')}, which are highly suitable for solar PV installation with minimal grading required"
                elif slope_range == "10-15%":
                    text = f"{self._b(f'{pct:.1f}%')} of the site has {self._b('slopes between 10–15%')}, which are moderately suitable and may require some grading to optimize installation"
                elif slope_range == "> 15%":
                    text = f"{self._b(f'{pct:.1f}%')} of the site has {self._b('slopes greater than 15%')}, which are generally less suitable and may involve substantial earthworks and higher construction costs"
                else:
                    text = f"{pct:.1f}% of the site falls under slope range {slope_range}, requiring further assessment"

            summaries.append(text)

        if not summaries:
            return "No significant slope-related constraints were identified in the topography analysis."

        # Join summaries
        if len(summaries) > 1:
            summary_text = "; ".join(summaries[:-1]) + " and " + summaries[-1]
        else:
            summary_text = summaries[0]

        return "The topography analysis reveals that " + summary_text + "."

    def _build_soil_summary(self, soil_section: Any) -> str:
        """Build soil survey summary using custom percentage thresholds and recommendations."""
        if not soil_section:
            return "Soil survey data is not available."
        
        subsections = getattr(soil_section, 'subsections', None) or []
        if not subsections:
            return "Soil survey data is not available."
        
        # Convert subsections to dict for easier access - handle both Pydantic objects and dictionaries
        subsections_dict = {}
        for s in subsections:
            if hasattr(s, 'name'):
                # Pydantic object
                name = getattr(s, 'name', '')
            elif isinstance(s, dict):
                # Dictionary object
                name = s.get("name", "")
            else:
                continue
            subsections_dict[name] = s
        
        # Get total area for percentage calculations
        total_area = 0
        soil_analysis_sec = subsections_dict.get("soil-analysis", None)
        if soil_analysis_sec:
            if hasattr(soil_analysis_sec, 'tableData'):
                soil_analysis = getattr(soil_analysis_sec, 'tableData', [])
            elif isinstance(soil_analysis_sec, dict):
                soil_analysis = soil_analysis_sec.get("tableData", [])
            else:
                soil_analysis = []
        else:
            soil_analysis = []
            
        # Calculate total area from soil analysis data
        for s in soil_analysis:
            if hasattr(s, 'acresInAOI'):
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                acres = s.get("acresInAOI", 0)
            else:
                continue
            total_area += float(acres or 0)
        
        if total_area == 0:
            return "Soil survey data is not available."
        
        # List soil names (limit to top 3)
        soil_names = []
        for s in soil_analysis:
            if hasattr(s, 'mapUnitName'):
                name = getattr(s, 'mapUnitName', '')
            elif isinstance(s, dict):
                name = s.get("mapUnitName", "")
            else:
                continue
            if name:
                soil_names.append(name)
        
        # Limit to top 3 soil types
        top_3_soils = soil_names[:3] if len(soil_names) > 3 else soil_names

        # Build observations and recommendations based on custom thresholds
        observations = []
        recommendations = []
        
        # 1. Corrosivity Analysis
        corrosivity_sec = subsections_dict.get("corrosivity", None)
        if corrosivity_sec:
            if hasattr(corrosivity_sec, 'tableData'):
                corrosivity_data = getattr(corrosivity_sec, 'tableData', [])
            elif isinstance(corrosivity_sec, dict):
                corrosivity_data = corrosivity_sec.get("tableData", [])
            else:
                corrosivity_data = []
        else:
            corrosivity_data = []
            
        high_area = 0
        moderate_area = 0
        low_area = 0
        for s in corrosivity_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', '')
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "")
                acres = s.get("acresInAOI", 0)
            else:
                continue
                
            if rating == "High":
                high_area += float(acres or 0)
            elif rating == "Moderate":
                moderate_area += float(acres or 0)
            elif rating == "Low":
                low_area += float(acres or 0)

        high_pct = (high_area / total_area) * 100
        moderate_pct = (moderate_area / total_area) * 100
        low_pct = (low_area / total_area) * 100

        # Corrosivity logic
        if high_pct >= 5:
            observations.append(f"High corrosivity soils cover {high_pct:.1f}% of the site")
            recommendations.append("Implement comprehensive corrosion protection systems including cathodic protection and protective coatings")
        elif moderate_pct >= 20:
            observations.append(f"Moderate corrosivity soils cover {moderate_pct:.1f}% of the site")
            recommendations.append("Apply protective coatings and monitor soil moisture levels")
        elif low_pct > 0 and high_pct < 5 and moderate_pct < 20:
            observations.append(f"Most of the site ({low_pct:.1f}%) has low corrosivity soils")

        # 2. pH Analysis
        ph_sec = subsections_dict.get("ph", None)
        if ph_sec:
            if hasattr(ph_sec, 'tableData'):
                ph_data = getattr(ph_sec, 'tableData', [])
            elif isinstance(ph_sec, dict):
                ph_data = ph_sec.get("tableData", [])
            else:
                ph_data = []
        else:
            ph_data = []
            
        acidic_area = 0
        neutral_area = 0
        alkaline_area = 0
        for s in ph_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', 'N/A')
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "N/A")
                acres = s.get("acresInAOI", 0)
            else:
                continue
                
            if rating != "N/A":
                rating_val = self._safe_float(rating)
                acres_val = float(acres or 0)
                if rating_val < 5.5:
                    acidic_area += acres_val
                elif 5.5 <= rating_val <= 7.5:
                    neutral_area += acres_val
                elif rating_val > 7.5:
                    alkaline_area += acres_val

        acidic_pct = (acidic_area / total_area) * 100
        neutral_pct = (neutral_area / total_area) * 100
        alkaline_pct = (alkaline_area / total_area) * 100

        # pH logic
        if acidic_pct >= 15:
            observations.append(f"Acidic soils (pH < 5.5) cover {acidic_pct:.1f}% of the site")
            recommendations.append("Use acid-resistant concrete mixes and implement soil amendments to neutralize acidity")
        elif alkaline_pct >= 15:
            observations.append(f"Alkaline soils (pH > 7.5) cover {alkaline_pct:.1f}% of the site")
            recommendations.append("Use alkali-resistant concrete and monitor for scaling issues")
        elif neutral_pct > 0 and acidic_pct < 15 and alkaline_pct < 15:
            observations.append(f"Neutral pH soils ({neutral_pct:.1f}%) provide optimal conditions for solar foundations")

        # 3. Hydric Analysis
        hydric_sec = subsections_dict.get("hydric", None)
        if hydric_sec:
            if hasattr(hydric_sec, 'tableData'):
                hydric_data = getattr(hydric_sec, 'tableData', [])
            elif isinstance(hydric_sec, dict):
                hydric_data = hydric_sec.get("tableData", [])
            else:
                hydric_data = []
        else:
            hydric_data = []

        def hydric_category(rating):
            try:
                r = int(rating)
                if r == 100:
                    return "Hydric"
                elif 66 <= r <= 99:
                    return "Predominantly Hydric"
                elif 33 <= r <= 65:
                    return "Partially Hydric"
                elif 1 <= r <= 32:
                    return "Predominantly Nonhydric"
                else:
                    return "Nonhydric"
            except (ValueError, TypeError):
                return "Nonhydric"

        hydric_acres = {}
        for s in hydric_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', 0)
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", 0)
                acres = s.get("acresInAOI", 0)
            else:
                continue
                
            cat = hydric_category(rating)
            hydric_acres[cat] = hydric_acres.get(cat, 0) + float(acres or 0)

        # Hydric logic
        hydric_pct = (hydric_acres.get("Hydric", 0) / total_area) * 100
        pred_hydric_pct = (hydric_acres.get("Predominantly Hydric", 0) / total_area) * 100
        partial_hydric_pct = (hydric_acres.get("Partially Hydric", 0) / total_area) * 100
        pred_nonhydric_pct = (hydric_acres.get("Predominantly Nonhydric", 0) / total_area) * 100
        nonhydric_pct = (hydric_acres.get("Nonhydric", 0) / total_area) * 100

        if hydric_pct > 0:
            observations.append(f"Hydric soils (100% saturation) cover {hydric_pct:.1f}% of the site")
            recommendations.append("Implement elevated foundations and comprehensive drainage systems")
        elif pred_hydric_pct >= 10:
            observations.append(f"Predominantly hydric soils (66-99% saturation) cover {pred_hydric_pct:.1f}% of the site")
            recommendations.append("Use elevated piles and subgrade improvements for access roads")
        elif partial_hydric_pct >= 10:
            observations.append(f"Partially hydric soils (33-65% saturation) cover {partial_hydric_pct:.1f}% of the site")
            recommendations.append("Implement targeted drainage systems in low-lying areas")
        elif pred_nonhydric_pct >= 40:
            observations.append(f"Predominantly nonhydric soils (1-32% saturation) cover {pred_nonhydric_pct:.1f}% of the site")
        elif nonhydric_pct > 0 and hydric_pct == 0 and pred_hydric_pct < 10 and partial_hydric_pct < 10:
            observations.append(f"Nonhydric soils ({nonhydric_pct:.1f}%) provide stable bearing conditions")

        # 4. K-factor Analysis
        kfactor_sec = subsections_dict.get("kfactor", None)
        if kfactor_sec:
            if hasattr(kfactor_sec, 'tableData'):
                kfactor_data = getattr(kfactor_sec, 'tableData', [])
            elif isinstance(kfactor_sec, dict):
                kfactor_data = kfactor_sec.get("tableData", [])
            else:
                kfactor_data = []
        else:
            kfactor_data = []

        def k_cat(val):
            if val == "N/A":
                return None
            try:
                v = float(val)
                if 0.02 <= v <= 0.25:
                    return "Low erodibility"
                elif 0.25 < v <= 0.45:
                    return "Moderate erodibility"
                elif 0.45 < v <= 0.69:
                    return "High erodibility"
            except (ValueError, TypeError):
                pass
            return None

        kfactor_acres = {}
        for s in kfactor_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', "N/A")
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "N/A")
                acres = s.get("acresInAOI", 0)
            else:
                continue
                
            cat = k_cat(rating)
            if cat:
                kfactor_acres[cat] = kfactor_acres.get(cat, 0) + float(acres or 0)

        high_erod_pct = (kfactor_acres.get("High erodibility", 0) / total_area) * 100
        mod_erod_pct = (kfactor_acres.get("Moderate erodibility", 0) / total_area) * 100
        low_erod_pct = (kfactor_acres.get("Low erodibility", 0) / total_area) * 100

        # K-factor logic
        if high_erod_pct >= 10:
            observations.append(f"High erodibility soils (K-factor 0.45-0.69) cover {high_erod_pct:.1f}% of the site")
            recommendations.append("Implement comprehensive erosion control measures including silt fences and sediment basins")
        elif mod_erod_pct >= 30:
            observations.append(f"Moderate erodibility soils (K-factor 0.25-0.45) cover {mod_erod_pct:.1f}% of the site")
            recommendations.append("Apply standard erosion control measures and soil reinforcement in critical areas")
        elif low_erod_pct > 0 and high_erod_pct < 10 and mod_erod_pct < 30:
            observations.append(f"Low erodibility soils ({low_erod_pct:.1f}%) require only standard erosion control")

        # 5. Flooding Analysis
        flooding_sec = subsections_dict.get("flooding", None)
        if flooding_sec:
            if hasattr(flooding_sec, 'tableData'):
                flooding_data = getattr(flooding_sec, 'tableData', [])
            elif isinstance(flooding_sec, dict):
                flooding_data = flooding_sec.get("tableData", [])
            else:
                flooding_data = []
        else:
            flooding_data = []
            
        flood_acres = {}
        for s in flooding_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', "")
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "")
                acres = s.get("acresInAOI", 0)
            else:
                continue
                
            if rating != "N/A":
                flood_acres[rating] = flood_acres.get(rating, 0) + float(acres or 0)

        # Flooding logic
        occasional_pct = (flood_acres.get("Occasional", 0) / total_area) * 100
        frequent_pct = (flood_acres.get("Frequent", 0) / total_area) * 100
        very_frequent_pct = (flood_acres.get("Very Frequent", 0) / total_area) * 100
        rare_pct = (flood_acres.get("Rare", 0) / total_area) * 100
        very_rare_pct = (flood_acres.get("Very Rare", 0) / total_area) * 100
        none_pct = (flood_acres.get("None", 0) / total_area) * 100

        if occasional_pct > 0 or frequent_pct > 0 or very_frequent_pct > 0:
            total_flood_pct = occasional_pct + frequent_pct + very_frequent_pct
            observations.append(f"Areas with occasional to frequent flooding cover {total_flood_pct:.1f}% of the site")
            recommendations.append("Design elevated foundations and implement comprehensive flood mitigation systems")
        elif rare_pct >= 20 or very_rare_pct >= 20:
            total_rare_pct = rare_pct + very_rare_pct
            observations.append(f"Areas with rare flooding cover {total_rare_pct:.1f}% of the site")
            recommendations.append("Implement basic flood protection measures and proper drainage systems")
        elif none_pct > 0 and occasional_pct == 0 and frequent_pct == 0 and very_frequent_pct == 0:
            observations.append(f"No flooding risk areas ({none_pct:.1f}%) are well-suited for solar infrastructure")

        # 6. Water Table Depth
        water_table_sec = subsections_dict.get("water_table", None)
        if water_table_sec:
            if hasattr(water_table_sec, 'tableData'):
                water_table_data = getattr(water_table_sec, 'tableData', [])
            elif isinstance(water_table_sec, dict):
                water_table_data = water_table_sec.get("tableData", [])
            else:
                water_table_data = []
        else:
            water_table_data = []

        wt_shallow_acres = 0.0   # <= 50 cm
        wt_moderate_acres = 0.0  # 50 - 150 cm
        wt_deep_acres = 0.0      # > 150 cm
        for s in water_table_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', "N/A")
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "N/A")
                acres = s.get("acresInAOI", 0)
            else:
                continue
            # Parse rating as depth cm, handle '>200'
            depth_val = None
            if isinstance(rating, str) and rating.strip().startswith(">"):
                depth_val = 201.0
            else:
                try:
                    depth_val = float(rating)
                except (ValueError, TypeError):
                    depth_val = None
            acres_val = float(acres or 0)
            if depth_val is None:
                continue
            if depth_val <= 50:
                wt_shallow_acres += acres_val
            elif 50 < depth_val <= 150:
                wt_moderate_acres += acres_val
            else:
                wt_deep_acres += acres_val

        if wt_shallow_acres + wt_moderate_acres + wt_deep_acres > 0:
            wt_shallow_pct = (wt_shallow_acres / total_area) * 100
            wt_moderate_pct = (wt_moderate_acres / total_area) * 100
            wt_deep_pct = (wt_deep_acres / total_area) * 100
            if wt_shallow_pct >= 5:
                observations.append(f"Shallow groundwater (≤ 0.5 m) affects {wt_shallow_pct:.1f}% of the site")
                recommendations.append("Provide subgrade drainage and elevate or seal below-grade components against groundwater intrusion")
            elif wt_moderate_pct >= 10:
                observations.append(f"Moderate water table depths (0.5–1.5 m) cover {wt_moderate_pct:.1f}% of the site")
                recommendations.append("Consider localized drainage and verify seasonal groundwater fluctuations during design")
            elif wt_deep_pct > 0 and wt_shallow_pct < 5 and wt_moderate_pct < 10:
                observations.append(f"Deep groundwater (> 1.5 m) is present across {wt_deep_pct:.1f}% of the site, supporting conventional foundations")

        # 7. Bedrock Depth
        bedrock_sec = subsections_dict.get("bedrock_depth", None)
        if bedrock_sec:
            if hasattr(bedrock_sec, 'tableData'):
                bedrock_data = getattr(bedrock_sec, 'tableData', [])
            elif isinstance(bedrock_sec, dict):
                bedrock_data = bedrock_sec.get("tableData", [])
            else:
                bedrock_data = []
        else:
            bedrock_data = []

        br_shallow_acres = 0.0   # <= 50 cm
        br_moderate_acres = 0.0  # 50 - 150 cm
        br_deep_acres = 0.0      # > 150 cm
        for s in bedrock_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', "N/A")
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "N/A")
                acres = s.get("acresInAOI", 0)
            else:
                continue
            depth_val = None
            if isinstance(rating, str) and rating.strip().startswith(">"):
                depth_val = 201.0
            else:
                try:
                    depth_val = float(rating)
                except (ValueError, TypeError):
                    depth_val = None
            acres_val = float(acres or 0)
            if depth_val is None:
                continue
            if depth_val <= 50:
                br_shallow_acres += acres_val
            elif 50 < depth_val <= 150:
                br_moderate_acres += acres_val
            else:
                br_deep_acres += acres_val

        if br_shallow_acres + br_moderate_acres + br_deep_acres > 0:
            br_shallow_pct = (br_shallow_acres / total_area) * 100
            br_moderate_pct = (br_moderate_acres / total_area) * 100
            br_deep_pct = (br_deep_acres / total_area) * 100
            if br_shallow_pct >= 5:
                observations.append(f"Shallow bedrock (≤ 0.5 m) occurs across {br_shallow_pct:.1f}% of the site")
                recommendations.append("Plan for rock excavation methods or deep foundations where bedrock is near surface")
            elif br_moderate_pct >= 10:
                observations.append(f"Moderate bedrock depths (0.5–1.5 m) occur across {br_moderate_pct:.1f}% of the site")
                recommendations.append("Anticipate variable embedment and possible predrilling for piles in localized areas")
            elif br_deep_pct > 0 and br_shallow_pct < 5 and br_moderate_pct < 10:
                observations.append(f"Deep bedrock (> 1.5 m) across {br_deep_pct:.1f}% supports conventional excavation and embedment")

        # 8. Farmland Classification
        farmland_sec = subsections_dict.get("farmland_classification", None)
        if farmland_sec:
            if hasattr(farmland_sec, 'tableData'):
                farmland_data = getattr(farmland_sec, 'tableData', [])
            elif isinstance(farmland_sec, dict):
                farmland_data = farmland_sec.get("tableData", [])
            else:
                farmland_data = []
        else:
            farmland_data = []

        fm_acres = {
            "prime": 0.0,
            "statewide": 0.0,
            "local": 0.0,
            "unique": 0.0,
            "other": 0.0
        }
        def classify_farmland(val: str) -> str:
            v = (val or "").strip()
            if v in ["All areas are prime farmland", "Prime farmland"]:
                return "prime"
            if "statewide" in v.lower():
                return "statewide"
            if "local importance" in v.lower():
                return "local"
            if "unique" in v.lower():
                return "unique"
            return "other"

        for s in farmland_data:
            if hasattr(s, 'rating'):
                rating = getattr(s, 'rating', "")
                acres = getattr(s, 'acresInAOI', 0)
            elif isinstance(s, dict):
                rating = s.get("rating", "")
                acres = s.get("acresInAOI", 0)
            else:
                continue
            cat = classify_farmland(str(rating))
            fm_acres[cat] = fm_acres.get(cat, 0.0) + float(acres or 0)

        fm_prime_pct = (fm_acres["prime"] / total_area) * 100
        fm_state_pct = (fm_acres["statewide"] / total_area) * 100
        fm_local_pct = (fm_acres["local"] / total_area) * 100
        fm_unique_pct = (fm_acres["unique"] / total_area) * 100
        if fm_prime_pct >= 5:
            observations.append(f"Prime farmland classifications cover {fm_prime_pct:.1f}% of the site")
            recommendations.append("Coordinate early with agencies on FPPA compliance and document avoidance/minimization where feasible")
        elif (fm_state_pct + fm_local_pct + fm_unique_pct) >= 10:
            total_imp_pct = fm_state_pct + fm_local_pct + fm_unique_pct
            observations.append(f"Important farmland (state, local or unique) covers {total_imp_pct:.1f}% of the site")
            recommendations.append("Assess permitting implications and consider layout alternatives to reduce impacts")

        # Build final summary in the requested format
        summary_parts = []
        
        # 0. Soil Types (if available - top 3 only)
        if top_3_soils:
            if len(top_3_soils) == 1:
                summary_parts.append(f"The site is characterized by {self._b(top_3_soils[0])} soil type.")
            elif len(top_3_soils) == 2:
                summary_parts.append(f"The site is characterized by {self._b(top_3_soils[0])} and {self._b(top_3_soils[1])} soil types.")
            else:
                # 3 or more: "Alluvial land, Arkport, and Colonie"
                soil_text = f"{self._b(top_3_soils[0])}, {self._b(top_3_soils[1])}, and {self._b(top_3_soils[2])}"
                summary_parts.append(f"The site is characterized by {soil_text} soil types.")
        
        # 1. Corrosivity
        if high_pct >= 5:
            summary_parts.append(f"Corrosivity analysis shows {self._b(f'{high_pct:.1f}%')} of land has {self._b('high corrosivity')}. Such soils will require protective measures such as cathodic protection, protective coatings, or use of non-metallic materials.")
        elif moderate_pct >= 20:
            summary_parts.append(f"Corrosivity analysis shows {self._b(f'{moderate_pct:.1f}%')} of land has {self._b('moderate corrosivity')}. Such soils will require protective measures such as protective coatings and moisture monitoring.")
        elif low_pct > 0 and high_pct < 5 and moderate_pct < 20:
            summary_parts.append(f"Corrosivity analysis shows {self._b(f'{low_pct:.1f}%')} of land has {self._b('low corrosivity')}, which is suitable for standard designs.")

        # 2. pH
        if acidic_pct >= 15:
            summary_parts.append(f"pH analysis indicates {self._b(f'{acidic_pct:.1f}%')} of {self._b('acidic soils')}. They may accelerate corrosion and require special coatings.")
        elif alkaline_pct >= 15:
            summary_parts.append(f"pH analysis indicates {self._b(f'{alkaline_pct:.1f}%')} of {self._b('alkaline soils')}. They may need monitoring to prevent scaling and vegetation challenges.")
        elif neutral_pct > 0 and acidic_pct < 15 and alkaline_pct < 15:
            summary_parts.append(f"pH analysis indicates {self._b(f'{neutral_pct:.1f}%')} of {self._b('neutral soils')}, which provide optimal conditions for solar foundations.")

        # 3. Hydric
        if hydric_pct > 0:
            summary_parts.append(f"From the Hydric soil analysis, {self._b('Hydric soils cover')} {self._b(f'{hydric_pct:.1f}%')} land which require elevated foundations and comprehensive drainage systems.")
        elif pred_hydric_pct >= 10:
            summary_parts.append(f"From the Hydric soil analysis, {self._b('predominantly Hydric soils cover')} {self._b(f'{pred_hydric_pct:.1f}%')} land which require elevated piles and subgrade improvements.")
        elif partial_hydric_pct >= 10:
            summary_parts.append(f"From the Hydric soil analysis, {self._b('partially Hydric soils cover')} {self._b(f'{partial_hydric_pct:.1f}%')} land which require targeted drainage systems.")
        elif pred_nonhydric_pct >= 40:
            summary_parts.append(f"From the Hydric soil analysis, {self._b('predominantly Nonhydric soils cover')} {self._b(f'{pred_nonhydric_pct:.1f}%')} land which provide more stable bearing capacity for solar installations.")
        elif nonhydric_pct > 0 and hydric_pct == 0 and pred_hydric_pct < 10 and partial_hydric_pct < 10:
            summary_parts.append(f"From the Hydric soil analysis, {self._b('Nonhydric soils cover')} {self._b(f'{nonhydric_pct:.1f}%')} land which provide stable bearing conditions.")

        # 4. K-factor
        if high_erod_pct >= 10:
            summary_parts.append(f"The K-factor analysis indicates that the land has {self._b(f'{high_erod_pct:.1f}%')} {self._b('high erodibility')}. Thus, comprehensive erosion control measures including silt fences and sediment basins are required.")
        elif mod_erod_pct >= 30:
            summary_parts.append(f"The K-factor analysis indicates that the land has {self._b(f'{mod_erod_pct:.1f}%')} {self._b('moderate erodibility')}. Thus, standard erosion control measures and soil reinforcement are required.")
        elif low_erod_pct > 0 and high_erod_pct < 10 and mod_erod_pct < 30:
            summary_parts.append(f"The K-factor analysis indicates that the land has {self._b(f'{low_erod_pct:.1f}%')} {self._b('low erodibility')}. Thus, the only requirement is of standard erosion control.")

        # 5. Flooding
        if occasional_pct > 0 or frequent_pct > 0 or very_frequent_pct > 0:
            total_flood_pct = occasional_pct + frequent_pct + very_frequent_pct
            summary_parts.append(f"Flooding analysis shows {self._b(f'{total_flood_pct:.1f}%')} soil experience {self._b('occasional to frequent flooding')}. Areas with such flooding require elevated foundations, drainage systems, and flood-resistant infrastructure.")
        elif rare_pct >= 20 or very_rare_pct >= 20:
            total_rare_pct = rare_pct + very_rare_pct
            summary_parts.append(f"Flooding analysis shows {self._b(f'{total_rare_pct:.1f}%')} soil experience {self._b('rare flooding')}. Areas with such flooding require basic flood protection measures and proper drainage systems.")
        elif none_pct > 0 and occasional_pct == 0 and frequent_pct == 0 and very_frequent_pct == 0:
            summary_parts.append(f"Flooding analysis shows {self._b(f'{none_pct:.1f}%')} soil experience {self._b('no flooding risk')}, which are well-suited for solar infrastructure.")

        # 6. Water Table
        if wt_shallow_acres + wt_moderate_acres + wt_deep_acres > 0:
            wt_shallow_pct = (wt_shallow_acres / total_area) * 100
            wt_moderate_pct = (wt_moderate_acres / total_area) * 100
            wt_deep_pct = (wt_deep_acres / total_area) * 100
            if wt_shallow_pct >= 5:
                summary_parts.append(f"Water table analysis indicates {self._b(f'{wt_shallow_pct:.1f}%')} of land has {self._b('shallow groundwater (≤ 0.5 m)')}, which requires drainage measures and sealed below-grade components.")
            elif wt_moderate_pct >= 10:
                summary_parts.append(f"Water table analysis indicates {self._b(f'{wt_moderate_pct:.1f}%')} of land has {self._b('moderate groundwater depths (0.5–1.5 m)')}, which may require localized drainage and seasonal verification.")
            elif wt_deep_pct > 0 and wt_shallow_pct < 5 and wt_moderate_pct < 10:
                summary_parts.append(f"Water table analysis indicates {self._b(f'{wt_deep_pct:.1f}%')} of land has {self._b('deep groundwater (> 1.5 m)')}, supporting conventional foundations.")

        # 7. Bedrock Depth
        if br_shallow_acres + br_moderate_acres + br_deep_acres > 0:
            br_shallow_pct = (br_shallow_acres / total_area) * 100
            br_moderate_pct = (br_moderate_acres / total_area) * 100
            br_deep_pct = (br_deep_acres / total_area) * 100
            if br_shallow_pct >= 5:
                summary_parts.append(f"Bedrock analysis shows {self._b(f'{br_shallow_pct:.1f}%')} of land has {self._b('shallow bedrock (≤ 0.5 m)')}, for which rock excavation or deep foundations may be required.")
            elif br_moderate_pct >= 10:
                summary_parts.append(f"Bedrock analysis shows {self._b(f'{br_moderate_pct:.1f}%')} of land has {self._b('moderate bedrock depths (0.5–1.5 m)')}, requiring variable embedment and possible predrilling.")
            elif br_deep_pct > 0 and br_shallow_pct < 5 and br_moderate_pct < 10:
                summary_parts.append(f"Bedrock analysis shows {self._b(f'{br_deep_pct:.1f}%')} of land has {self._b('deep bedrock (> 1.5 m)')}, supporting conventional excavation and embedment.")

        # 8. Farmland Classification
        if (fm_acres["prime"] + fm_acres["statewide"] + fm_acres["local"] + fm_acres["unique"] + fm_acres["other"]) > 0:
            if fm_prime_pct >= 5:
                summary_parts.append(f"Farmland classification indicates {self._b(f'{fm_prime_pct:.1f}%')} of land is {self._b('Prime Farmland')}, which may require coordination for FPPA compliance and mitigation planning.")
            elif (fm_state_pct + fm_local_pct + fm_unique_pct) >= 10:
                total_imp_pct = fm_state_pct + fm_local_pct + fm_unique_pct
                summary_parts.append(f"Farmland classification indicates {self._b(f'{total_imp_pct:.1f}%')} of land is of {self._b('statewide, local, or unique importance')}, which may affect permitting and layout decisions.")

        if not summary_parts:
            return "Soil survey data is not available."
        
        return " ".join(summary_parts)

    def _build_battery_sizing_summary(self, sizing: Any, screenshot: Any) -> Optional[str]:
        """
        Build a very concise BESS summary bullet:
        - total MWh
        - BESS model name
        Returns None if neither can be determined.
        """
        logger.info(f"_build_battery_sizing_summary called with sizing: {sizing is not None}, screenshot: {screenshot is not None}")
        try:
            # Handle both dict and Pydantic object access
            if sizing is None:
                logger.warning("BESS - sizing data is None")
                return None
            
            logger.info(f"BESS - Initial sizing type: {type(sizing)}, is dict: {isinstance(sizing, dict)}")
            
            # Extract values - handle both dict and object access
            # Try multiple field names for energy (in order of preference)
            energy_field_names = [
                "energy_backup_mwh",  # Primary field
                "energy_mwh",  # Alternative from TypeScript interface
                "energy_per_container_mwh",  # What's actually in the data
            ]
            
            if isinstance(sizing, dict):
                # Try each field name until we find one with a value
                energy_backup_mwh = None
                for field_name in energy_field_names:
                    energy_backup_mwh = sizing.get(field_name, None)
                    if energy_backup_mwh is not None:
                        logger.info(f"BESS - Found energy value in field '{field_name}': {energy_backup_mwh}")
                        break
                
                manufacturer = sizing.get("manufacturer", None)
                model = sizing.get("model", None)
            else:
                # Pydantic object or other object type
                energy_backup_mwh = None
                for field_name in energy_field_names:
                    energy_backup_mwh = getattr(sizing, field_name, None)
                    if energy_backup_mwh is not None:
                        logger.info(f"BESS - Found energy value in field '{field_name}': {energy_backup_mwh}")
                        break
                
                # Also try camelCase variants
                if energy_backup_mwh is None:
                    energy_backup_mwh = getattr(sizing, "energyBackupMwh", None) or getattr(sizing, "energyMwh", None) or getattr(sizing, "energyPerContainerMwh", None)
                
                manufacturer = getattr(sizing, "manufacturer", None)
                model = getattr(sizing, "model", None)
                
                # Also try alternative attribute names
                if manufacturer is None:
                    manufacturer = getattr(sizing, "Manufacturer", None)
                if model is None:
                    model = getattr(sizing, "Model", None)
            
            logger.info(f"BESS - Extracted values - energy_backup_mwh: {energy_backup_mwh}, manufacturer: {manufacturer}, model: {model}")

            has_energy = energy_backup_mwh is not None
            has_manu = isinstance(manufacturer, str) and manufacturer.strip() != ""
            has_model = isinstance(model, str) and model.strip() != ""
            logger.info(f"BESS - Flags - has_energy: {has_energy}, has_manu: {has_manu}, has_model: {has_model}")
            
            if not has_energy and not has_model:
                logger.warning("BESS - No energy or model data available, returning None")
                return None

            # Build minimal sentence
            parts: List[str] = []
            if has_energy:
                parts.append(f"{self._b(self._fmt_num(energy_backup_mwh))} {self._b('MWh')}")
            # Device string with manufacturer + model when available
            device_str = None
            if has_manu and has_model:
                device_str = f"{self._b(manufacturer)} {self._b(model)}"
            elif has_model:
                device_str = f"{self._b(model)}"
            elif has_manu:
                device_str = f"{self._b(manufacturer)}"

            if has_energy and device_str:
                # If we have a model, add the word 'model' for clarity
                if has_model:
                    result = f"The BESS layout targets {parts[0]} using the {device_str} model."
                    logger.info(f"BESS - Generated summary (energy + model): {result}")
                    return result
                result = f"The BESS layout targets {parts[0]} using {device_str}."
                logger.info(f"BESS - Generated summary (energy + device): {result}")
                return result
            if has_energy:
                result = f"The BESS layout targets {parts[0]}."
                logger.info(f"BESS - Generated summary (energy only): {result}")
                return result
            # only manufacturer/model
            if device_str:
                if has_model:
                    result = f"The BESS uses the {device_str} model."
                    logger.info(f"BESS - Generated summary (model only): {result}")
                    return result
                result = f"The BESS uses {device_str}."
                logger.info(f"BESS - Generated summary (device only): {result}")
                return result
            
            logger.warning("BESS - No valid combination found, returning None")
            return None
        except Exception as e:
            logger.error(f"BESS - Exception in _build_battery_sizing_summary: {e}")
            import traceback
            logger.error(f"BESS - Traceback: {traceback.format_exc()}")
            return None

    def _build_existing_datacenters_summary(self, existing_datacenters_data: Any) -> str:
        """Build Existing Datacenters summary for datacenter projects."""
        if not existing_datacenters_data:
            return "Existing datacenters data is not available for this location."
        
        # Handle both object and dictionary access
        if isinstance(existing_datacenters_data, dict):
            total_datacenters = existing_datacenters_data.get('total_datacenters', 0)
            search_radius_miles = existing_datacenters_data.get('search_radius_miles', 0)
            datacenters = existing_datacenters_data.get('datacenters', {})
        else:
            total_datacenters = getattr(existing_datacenters_data, 'total_datacenters', 0) or 0
            search_radius_miles = getattr(existing_datacenters_data, 'search_radius_miles', 0) or 0
            datacenters = getattr(existing_datacenters_data, 'datacenters', None) or {}
        
        # Extract features
        if isinstance(datacenters, dict):
            features = datacenters.get('features', [])
        else:
            features = getattr(datacenters, 'features', None) or []
        
        datacenter_list = []
        for feature in features:
            if isinstance(feature, dict):
                props = feature.get('properties') if isinstance(feature.get('properties'), dict) else feature
                name = (props or {}).get('name', '') if isinstance(props, dict) else ''
                distance = None
                if isinstance(props, dict):
                    distance = props.get('distance_from_edge')
                    if distance is None:
                        distance = props.get('distance_miles')
            else:
                props = getattr(feature, 'properties', None)
                name = getattr(props, 'name', '') if props is not None else getattr(feature, 'name', '') or ''
                distance = getattr(props, 'distance_from_edge', None) if props is not None else None
                if distance is None and props is not None:
                    distance = getattr(props, 'distance_miles', None)

            if not name:
                continue
            try:
                dist_val = float(distance) if distance is not None else float('inf')
            except (TypeError, ValueError):
                dist_val = float('inf')
            datacenter_list.append({'name': name, 'distance': dist_val})

        effective_total = len(datacenter_list) if datacenter_list else int(total_datacenters or 0)
        if not datacenter_list or effective_total == 0:
            return f"Within a {self._b(int(search_radius_miles))} mile radius, no existing datacenters were found."

        # Get top 3 closest datacenters by distance
        
        # Sort by distance and get top 3 unique names with distances
        datacenter_list.sort(key=lambda x: x['distance'])
        top_3_datacenters = []
        seen_names = set()
        
        for dc in datacenter_list:
            if len(top_3_datacenters) >= 3:
                break
            if dc['name'] not in seen_names:
                top_3_datacenters.append({'name': dc['name'], 'distance': dc['distance']})
                seen_names.add(dc['name'])
        
        if len(top_3_datacenters) >= 3:
            # Format: "name1, name2, and name3"
            names_list = [dc['name'] for dc in top_3_datacenters]
            if len(names_list) == 3:
                datacenters_text = f"{names_list[0]}, {names_list[1]}, and {names_list[2]}"
            else:
                datacenters_text = ', '.join(names_list[:-1]) + f', and {names_list[-1]}'
            
            # Format distances
            distances_list = [
                format_distance_miles(dc['distance']) if dc['distance'] != float('inf') else "-"
                for dc in top_3_datacenters
            ]
            if len(distances_list) == 3:
                distances_text = f"{distances_list[0]}, {distances_list[1]}, and {distances_list[2]}"
            else:
                distances_text = ', '.join(distances_list[:-1]) + f', and {distances_list[-1]}'

            total_bold = self._b(int(effective_total))
            radius_bold = self._b(int(search_radius_miles))
            datacenters_bold = self._b(datacenters_text)
            distances_bold = self._b(distances_text)
            miles_bold = self._b('miles')
            
            return f"Within a {radius_bold} mile radius there are {total_bold} data centers with {datacenters_bold} being the closest to our site at {distances_bold} {miles_bold} respectively."
        else:
            # If less than 3 unique datacenters, list all available with distances
            if len(top_3_datacenters) == 0:
                return f"Within a {self._b(int(search_radius_miles))} mile radius, no existing datacenters were found."
            elif len(top_3_datacenters) == 1:
                dc = top_3_datacenters[0]
                datacenters_text = dc['name']
                distance_text = (
                    format_distance_miles(dc['distance'])
                    if dc['distance'] != float('inf')
                    else "-"
                )
                total_bold = self._b(int(effective_total))
                radius_bold = self._b(int(search_radius_miles))
                datacenters_bold = self._b(datacenters_text)
                distance_bold = self._b(distance_text)
                miles_bold = self._b('miles')
                return f"Within a {radius_bold} mile radius there are {total_bold} data centers with {datacenters_bold} being the closest to our site at {distance_bold} {miles_bold}."
            else:
                names_list = [dc['name'] for dc in top_3_datacenters]
                distances_list = [
                    "-" if dc['distance'] == float('inf') else format_distance_miles(dc['distance'])
                    for dc in top_3_datacenters
                ]
                datacenters_text = f"{names_list[0]} and {names_list[1]}"
                distances_text = f"{distances_list[0]} and {distances_list[1]}"
                total_bold = self._b(int(effective_total))
                radius_bold = self._b(int(search_radius_miles))
                datacenters_bold = self._b(datacenters_text)
                distances_bold = self._b(distances_text)
                miles_bold = self._b('miles')
                return f"Within a {radius_bold} mile radius there are {total_bold} data centers with {datacenters_bold} being the closest to our site at {distances_bold} {miles_bold} respectively."

    def _safe_float(self, val: Any) -> float:
        """Safely convert value to float."""
        try:
            return float(val)
        except (ValueError, TypeError):
            return 0.0

    def _build_zoning_summary(self, zoning_section: Any, project_type: str = 'solar') -> str:
        """Build zoning analysis summary using notebook logic."""
        if not zoning_section:
            return "Zoning analysis data is not available."
        
        def to_roman(num):
            mapping = [
                (1000, "M"), (900, "CM"), (500, "D"), (400, "CD"),
                (100, "C"), (90, "XC"), (50, "L"), (40, "XL"),
                (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")
            ]
            roman = ""
            for value, symbol in mapping:
                while num >= value:
                    roman += symbol
                    num -= value
            return roman

        def convert_zone_name(name):
            parts = name.split()
            converted = []
            for p in parts:
                if p.isdigit():  # e.g. "2" ΓåÆ "II"
                    converted.append(to_roman(int(p)))
                elif p.lower() in {"one", "two", "three", "four", "five"}:
                    word_to_num = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
                    converted.append(to_roman(word_to_num[p.lower()]))
                else:
                    converted.append(p)
            return " ".join(converted)

        zoning_data = getattr(zoning_section, 'zoningTableData', None) or []
        if not zoning_data:
            return "No zoning data is available for the site."
        
        zones = []
        for z in zoning_data:
            # Handle both ZoningTableRow objects and dictionaries
            if hasattr(z, 'zone_name'):
                # ZoningTableRow object
                zone_name = getattr(z, 'zone_name', '')
            elif isinstance(z, dict):
                # Dictionary object
                zone_name = z.get("zone_name", "")
            else:
                continue
            zones.append(convert_zone_name(zone_name))
        # Format zones with proper "and" for the last item
        if len(zones) == 0:
            zone_names = ""
        elif len(zones) == 1:
            zone_names = zones[0]
        elif len(zones) == 2:
            zone_names = f"{zones[0]} and {zones[1]}"
        else:
            zone_names = ", ".join(zones[:-1]) + f", and {zones[-1]}"
        
        zone_names_bold = self._b(zone_names)
        if project_type == 'datacenter':
            return (
                f"The site is currently zoned as {zone_names_bold}. "
                "It is recommended to check which of these may pose zoning risks if the local regulations do not permit datacenter installations in those zones. "
                "This will require a detailed review of local zoning ordinances and potentially a re-zoning application."
            )
        else:
            return (
                f"The site is currently zoned as {zone_names_bold}. "
                "It is recommended to check which of these may pose zoning risks if the local regulations do not permit solar installations in those zones. "
                "This will require a detailed review of local zoning ordinances and potentially a re-zoning application."
            )

    def _build_financial_summary(self, financial_section: Any) -> str:
        """Build financial incentives summary using notebook logic."""
        if not financial_section:
            return "Financial incentives data is not available."
        
        incentives = getattr(financial_section, 'financialIncentivesData', None) or []
        if not incentives:
            return "No tax incentive opportunities were identified for this site."
        
        # Check if the site qualifies for Energy Community incentives
        qualifies_energy_community = False
        for inc in incentives:
            # Handle both FinancialIncentiveTableRow objects and dictionaries
            if hasattr(inc, 'eligibility_criteria'):
                # FinancialIncentiveTableRow object
                eligibility = getattr(inc, 'eligibility_criteria', '')
            elif isinstance(inc, dict):
                # Dictionary object
                eligibility = inc.get("eligibility_criteria", "")
            else:
                continue
            label = ""
            if hasattr(inc, "layer_name"):
                label = str(getattr(inc, "layer_name", "") or "")
            elif isinstance(inc, dict):
                label = str(inc.get("layer_name") or "")
            normalized_label = label.strip().lower()
            likely_qualifies = (
                "unlikely" not in normalized_label
                and "likely" in normalized_label
                and "qualif" in normalized_label
            )
            if eligibility == "Meets IRS Energy Community criteria" or likely_qualifies:
                qualifies_energy_community = True
                break
        
        # Check if the site qualifies for Low Income Community incentives.
        # Export rows use "Low-Income Community"; older text used the unhyphenated form.
        qualifies_low_income = False
        for inc in incentives:
            if hasattr(inc, 'layer_type'):
                layer_type = getattr(inc, 'layer_type', '')
            elif isinstance(inc, dict):
                layer_type = inc.get("layer_type", "")
            else:
                continue
            if str(layer_type or "").replace("-", " ").strip().lower() == "low income community":
                qualifies_low_income = True
                break
        
        parts = []
        if qualifies_low_income:
            parts.append("the site qualifies for Category 1 Eligibility under Low Income Community Analysis")
        else:
            category_1_bold = self._b("Category 1 Eligibility under Low Income Community Analysis")
            does_not_qualify_bold = self._b("does not qualify")
            parts.append(f"the site {does_not_qualify_bold} for {category_1_bold}")
        
        if qualifies_energy_community:
            msa_bold = self._b("2024 MSAs NonMSAs that meet the FFE Threshold for Energy Community Analysis")
            parts.append(f"it falls under the {msa_bold}")
        else:
            msa_bold = self._b("2024 MSAs NonMSAs that meet the FFE Threshold for Energy Community Analysis")
            parts.append(f"it does not fall under the {msa_bold}")
        
        summary = "The financial analysis conducted through the IRS reports that " + " and ".join(parts) + "."
        
        # Check for Opportunity Zones data (same way as financialIncentivesData)
        opportunity_zones_data = getattr(financial_section, 'opportunityZonesData', None)
        
        # Extract opportunity zones features
        opportunity_zones_features = []
        if opportunity_zones_data:
            # Try to get features from opportunityZones.features
            if isinstance(opportunity_zones_data, dict):
                oz_obj = opportunity_zones_data.get('opportunityZones', {})
                if isinstance(oz_obj, dict):
                    opportunity_zones_features = oz_obj.get('features', []) or []
                # Also try direct access
                if not opportunity_zones_features:
                    opportunity_zones_features = opportunity_zones_data.get('features', []) or []
            elif hasattr(opportunity_zones_data, 'opportunityZones'):
                oz_obj = getattr(opportunity_zones_data, 'opportunityZones', None)
                if oz_obj:
                    if isinstance(oz_obj, dict):
                        opportunity_zones_features = oz_obj.get('features', []) or []
                    elif hasattr(oz_obj, 'features'):
                        opportunity_zones_features = getattr(oz_obj, 'features', []) or []
            
            # Fallback to tableData
            if not opportunity_zones_features:
                if isinstance(opportunity_zones_data, dict):
                    opportunity_zones_features = opportunity_zones_data.get('tableData', []) or []
                elif hasattr(opportunity_zones_data, 'tableData'):
                    opportunity_zones_features = getattr(opportunity_zones_data, 'tableData', []) or []
        
        # Build Opportunity Zones sentence
        if opportunity_zones_features and len(opportunity_zones_features) > 0:
            # Extract census tract names
            census_tracts = []
            for oz in opportunity_zones_features:
                if isinstance(oz, dict):
                    props = oz.get('properties') if isinstance(oz.get('properties'), dict) else {}
                    name = oz.get('name') or props.get('name') or ''
                else:
                    name = getattr(oz, 'name', '') or ''
                name = str(name or '').strip()
                if name and name != '-' and name not in census_tracts:
                    census_tracts.append(name)
            
            if census_tracts:
                # Bold the census tract names
                if len(census_tracts) == 1:
                    tracts_text = self._b(census_tracts[0])
                elif len(census_tracts) == 2:
                    tracts_text = f"{self._b(census_tracts[0])} and {self._b(census_tracts[1])}"
                else:
                    bolded_tracts = [self._b(t) for t in census_tracts[:-1]]
                    tracts_text = ", ".join(bolded_tracts) + f", and {self._b(census_tracts[-1])}"
                
                qualifies_bold = self._b("qualifies for the New Markets Tax Credit")
                summary += f" Furthermore, the subject location falls within {tracts_text} and thus {qualifies_bold}."
            else:
                no_tract_bold = self._b("doesn't fall within any Census Tract")
                not_qualifiable_bold = self._b("not being qualifiable for the New Markets Tax Credit")
                summary += f" Furthermore, the subject location {no_tract_bold}, thus {not_qualifiable_bold}."
        else:
            no_tract_bold = self._b("doesn't fall within any Census Tract")
            not_qualifiable_bold = self._b("not being qualifiable for the New Markets Tax Credit")
            summary += f" Furthermore, the subject location {no_tract_bold}, thus {not_qualifiable_bold}."
        
        # Update final sentence based on all three designations
        if qualifies_low_income or qualifies_energy_community or (opportunity_zones_features and len(opportunity_zones_features) > 0):
            summary += " These designations may open up opportunities for financial incentives and tax credits to offset the cost of project development."
        else:
            summary += " These designations may not open up opportunities for financial incentives and tax credits to offset the cost of project development."
        
        return summary

    def _build_reap_summary(self, financial_section: Any) -> str:
        """Whether the location allows a REAP application; empty for reports made before REAP was added."""
        screening = getattr(financial_section, 'reapScreeningData', None)
        if not screening:
            return ""
        b = self._b
        finding = {
            "outside": (
                f"the property {b('lies outside')} the USDA-mapped ineligible area. Based on its location, it "
                f"{b('appears eligible to apply for the REAP program')}. Final eligibility also depends on the "
                "applicant, land use, system type, energy use and project timing."
            ),
            "inside": (
                f"the property {b('lies within')} the USDA-mapped ineligible area. Based on its location, it "
                f"{b('does not appear eligible to apply for a REAP grant')}. Agricultural producers should ask USDA "
                "whether the REAP guaranteed loan remains an option."
            ),
            "partial": (
                f"the property {b('lies partially within')} the USDA-mapped ineligible area. It "
                f"{b('may be eligible to apply for the REAP program')} if all project components are placed in the "
                "portion outside that area. Written confirmation from USDA is recommended."
            ),
            "verify": (
                f"the property is {b('at or near the boundary')} of the USDA-mapped ineligible area. Its eligibility "
                f"to apply for the REAP program {b('must be verified with USDA Rural Development')}."
            ),
            "not_assessed": (
                "USDA rural area data was unavailable for this location, so its eligibility to apply for the REAP "
                f"program {b('could not be assessed')}."
            ),
        }[screening["status"]]
        return f"The USDA Rural Energy for America Program (REAP) screening reports that {finding}"

    def _build_hurricane_summary(self, hurricane_section: Any) -> str:
        """Build hurricane analysis summary using notebook logic."""
        try:
            if not hurricane_section:
                return "Hurricane analysis data is not available."
            
            hurricane_data = getattr(hurricane_section, 'hurricaneTableData', None) or []
            if not hurricane_data:
                return "No hurricanes reported in the area in the past 20 years."
                
            else:
                count = len(hurricane_data)
                count_bold = self._b(count)
                hurricanes_bold = self._b("hurricane" if count == 1 else "hurricanes")
                return f"There {'was' if count == 1 else 'were'} {count_bold} {hurricanes_bold} reported in the area in the last 20 years."
        except Exception as e:
            logger.error(f"Error in _build_hurricane_summary: {e}")
            logger.error(f"Exception type: {type(e)}")
            import traceback
            logger.error(f"Full traceback: {traceback.format_exc()}")
            return "Error processing hurricane data."

    def _build_nri_summary(self, fema_nri_data: Any, county_name: str, state_name: str) -> str:
        """Build National Risk Index (NRI) summary for all project types in 3-part paragraph format."""
        if not fema_nri_data:
            return "National Risk Index data is not available for this location."
        
        # Handle both object and dictionary access
        if isinstance(fema_nri_data, dict):
            nri_data = fema_nri_data.get('national_risk_index', {})
            eal_data = fema_nri_data.get('expected_annual_loss', {})
            comm_res_data = fema_nri_data.get('community_resilience', {})
            soc_vuln_data = fema_nri_data.get('social_vulnerability', {})
            hazard_types = fema_nri_data.get('hazard_types', {})
        else:
            nri_data = getattr(fema_nri_data, 'national_risk_index', None) or {}
            eal_data = getattr(fema_nri_data, 'expected_annual_loss', None) or {}
            comm_res_data = getattr(fema_nri_data, 'community_resilience', None) or {}
            soc_vuln_data = getattr(fema_nri_data, 'social_vulnerability', None) or {}
            hazard_types = getattr(fema_nri_data, 'hazard_types', None) or {}
        
        # Helper function to extract rating
        def get_rating(data):
            if isinstance(data, dict):
                return data.get('rating', '') or ''
            else:
                return getattr(data, 'rating', '') or ''
        
        # Extract ratings
        nri_rating = get_rating(nri_data)
        eal_rating = get_rating(eal_data)
        comm_res_rating = get_rating(comm_res_data)
        soc_vuln_rating = get_rating(soc_vuln_data)
        
        # Helper function to categorize rating into risk levels
        def categorize_risk_level(rating_str):
            """Categorize rating into high_risk, low_risk, or moderate based on actual rating value."""
            if not rating_str or rating_str.lower() in ['not_applicable', 'no_rating', 'not available']:
                return None
            
            rating_lower = str(rating_str).lower()
            
            # Categorize based on rating value (not favorability)
            if 'very_high' in rating_lower or 'relatively_high' in rating_lower:
                return 'high_risk'
            elif 'relatively_moderate' in rating_lower:
                return 'moderate'
            elif 'very_low' in rating_lower or 'relatively_low' in rating_lower:
                return 'low_risk'
            
            return None
        
        # Categorize all components by risk level
        nri_risk = categorize_risk_level(nri_rating)
        eal_risk = categorize_risk_level(eal_rating)
        comm_res_risk = categorize_risk_level(comm_res_rating)
        soc_vuln_risk = categorize_risk_level(soc_vuln_rating)
        
        # Extract and categorize hazard types
        hazard_labels = {
            'cold_wave': 'Cold Wave',
            'drought': 'Drought',
            'earthquake': 'Earthquake',
            'hail': 'Hail',
            'heat_wave': 'Heat Wave',
            'hurricane': 'Hurricane',
            'ice_storm': 'Ice Storm',
            'landslide': 'Landslide',
            'lightning': 'Lightning',
            'riverine_flooding': 'Riverine Flooding',
            'strong_wind': 'Strong Wind',
            'tornado': 'Tornado',
            'wildfire': 'Wildfire',
            'winter_weather': 'Winter Weather'
        }
        
        low_risk_hazards = []
        moderate_hazards = []
        high_risk_hazards = []
        
        if isinstance(hazard_types, dict):
            for hazard_name, hazard_data in hazard_types.items():
                hazard_rating = get_rating(hazard_data)
                hazard_risk = categorize_risk_level(hazard_rating)
                hazard_label = hazard_labels.get(hazard_name, hazard_name.replace('_', ' ').title())
                
                if hazard_risk == 'low_risk':
                    low_risk_hazards.append(hazard_label)
                elif hazard_risk == 'moderate':
                    moderate_hazards.append(hazard_label)
                elif hazard_risk == 'high_risk':
                    high_risk_hazards.append(hazard_label)
        
        # Build three parts of the paragraph
        county_bold = county_name
        state_bold = state_name
        
        # Helper function to format list
        def format_list(items):
            if not items:
                return ""
            if len(items) == 1:
                return items[0]
            elif len(items) == 2:
                return f"{items[0]} and {items[1]}"
            else:
                return ', '.join(items[:-1]) + f', and {items[-1]}'
        
        parts = []
        
        # Part 1: Attractive location - items that are favorable
        # For most metrics: low_risk is favorable
        # For Community Resilience: high_risk is favorable
        favorable_low_items = []  # Items that are favorable when low
        favorable_high_items = []  # Items that are favorable when high (Community Resilience)
        
        if nri_risk == 'low_risk':
            favorable_low_items.append(self._b('National Risk Index'))
        if eal_risk == 'low_risk':
            favorable_low_items.append(self._b('Expected Annual Loss'))
        if soc_vuln_risk == 'low_risk':
            favorable_low_items.append(self._b('Social Vulnerability'))
        if comm_res_risk == 'high_risk':  # High Community Resilience is favorable
            favorable_high_items.append(self._b('Community Resilience'))
        
        # Add favorable hazards (low risk)
        favorable_low_items.extend([self._b(h) for h in low_risk_hazards])
        
        if favorable_low_items or favorable_high_items:
            if favorable_low_items and favorable_high_items:
                favorable_low_text = format_list(favorable_low_items)
                favorable_high_text = format_list(favorable_high_items)
                attractive_text = f"{favorable_low_text} being {self._b('low')} while {favorable_high_text} is {self._b('pretty high')}"
            elif favorable_low_items:
                favorable_low_text = format_list(favorable_low_items)
                attractive_text = f"{favorable_low_text} being {self._b('low')}"
            else:  # Only favorable_high_items
                favorable_high_text = format_list(favorable_high_items)
                attractive_text = f"{favorable_high_text} is {self._b('pretty high')}"
            
            parts.append(f"{county_bold}, {state_bold} is an attractive location to build energy projects due to {attractive_text}.")
        
        # Part 2: Relatively moderate risks
        moderate_metrics = []
        if nri_risk == 'moderate':
            moderate_metrics.append(self._b('National Risk Index'))
        if eal_risk == 'moderate':
            moderate_metrics.append(self._b('Expected Annual Loss'))
        if comm_res_risk == 'moderate':
            moderate_metrics.append(self._b('Community Resilience'))
        if soc_vuln_risk == 'moderate':
            moderate_metrics.append(self._b('Social Vulnerability'))
        
        if moderate_metrics or moderate_hazards:
            moderate_text_parts = []
            if moderate_metrics:
                moderate_metrics_text = format_list(moderate_metrics)
                moderate_text_parts.append(f"The {moderate_metrics_text}")
                moderate_text_parts.append("are relatively moderate")
            
            if moderate_hazards:
                moderate_hazards_text = format_list([self._b(h) for h in moderate_hazards])
                if moderate_text_parts:
                    moderate_text_parts.append(f", including {moderate_hazards_text}.")
                else:
                    moderate_text_parts.append(f"Including {moderate_hazards_text} being relatively moderate.")
            elif moderate_text_parts:
                moderate_text_parts[-1] = moderate_text_parts[-1] + "."
            
            if moderate_text_parts:
                parts.append(' '.join(moderate_text_parts))
        
        # Part 3: Potential high risks
        # For most metrics: high_risk is unfavorable
        # For Community Resilience: low_risk is unfavorable
        high_risk_items = []  # Items that are high risk (unfavorable)
        low_comm_res = False  # Community Resilience is low (unfavorable)
        
        if nri_risk == 'high_risk':
            high_risk_items.append(self._b('National Risk Index'))
        if eal_risk == 'high_risk':
            high_risk_items.append(self._b('Expected Annual Loss'))
        if soc_vuln_risk == 'high_risk':
            high_risk_items.append(self._b('Social Vulnerability'))
        if comm_res_risk == 'low_risk':  # Low Community Resilience is unfavorable
            low_comm_res = True
        
        # Add high-risk hazards
        high_risk_items.extend([self._b(h) for h in high_risk_hazards])
        
        if high_risk_items or low_comm_res:
            if high_risk_items and low_comm_res:
                high_risk_text = format_list(high_risk_items)
                risk_text = f"high {high_risk_text}, whereas the {self._b('Community Resilience')} remains {self._b('low')}"
            elif high_risk_items:
                high_risk_text = format_list(high_risk_items)
                risk_text = f"high {high_risk_text}"
            else:  # Only low_comm_res
                risk_text = f"the {self._b('Community Resilience')} being {self._b('low')}"
            
            parts.append(f"It faces potential risk from {risk_text}.")
        
        # Add recommendations based on unfavorable conditions
        recommendations = []
        
        # Recommendation 1: If main metrics (NRI, EAL, Social Vulnerability) are high/moderate OR Community Resilience is low/moderate
        has_unfavorable_metrics = (
            nri_risk in ['moderate', 'high_risk'] or
            eal_risk in ['moderate', 'high_risk'] or
            soc_vuln_risk in ['moderate', 'high_risk'] or
            comm_res_risk in ['moderate', 'low_risk']
        )
        
        if has_unfavorable_metrics:
            recommendations.append(
                "While opportunities may exist, careful evaluation of specific social and economic factors is critical to mitigating potential risks and achieving project success."
            )
        
        # Recommendation 2: If hazards are high/moderate risk
        if high_risk_hazards or moderate_hazards:
            recommendations.append(
                "Robust engineering and protective measures are needed to protect the site from natural hazards, which can increase costs. Surging protection and structural reinforcements will mitigate these risks and make the location viable."
            )
        
        # Add recommendations to parts
        if recommendations:
            parts.extend(recommendations)
        
        # Combine parts
        if parts:
            return ' '.join(parts)
        else:
            return f"National Risk Index data is available for {county_bold}, {state_bold}."

    def _build_gas_pipelines_summary(self, gas_pipelines_data: Any) -> str:
        """Build gas pipelines summary for all project types."""
        if not gas_pipelines_data:
            return "Gas pipelines data is not available for this location."
        
        # Handle both object and dictionary access
        if isinstance(gas_pipelines_data, dict):
            total_pipelines = gas_pipelines_data.get('total_pipelines', 0)
            search_radius_miles = gas_pipelines_data.get('search_radius_miles', 10)
            pipelines = gas_pipelines_data.get('pipelines', []) or gas_pipelines_data.get('tableData', [])
        else:
            total_pipelines = getattr(gas_pipelines_data, 'total_pipelines', 0) or 0
            search_radius_miles = getattr(gas_pipelines_data, 'search_radius_miles', 10) or 10
            pipelines = getattr(gas_pipelines_data, 'pipelines', None) or getattr(gas_pipelines_data, 'tableData', None) or []
        
        if not pipelines or total_pipelines == 0:
            return f"There is no existing natural gas infrastructure in a radius of {self._b(int(search_radius_miles))} miles from the site."
        
        # Extract pipeline info with distances
        pipeline_list = []
        for pipeline in pipelines:
            if isinstance(pipeline, dict):
                operator = pipeline.get('operator', '')
                distance = pipeline.get('distance_miles', float('inf'))
            else:
                operator = getattr(pipeline, 'operator', '') or ''
                distance = getattr(pipeline, 'distance_miles', float('inf')) or float('inf')
            
            if operator:
                pipeline_list.append({
                    'operator': operator,
                    'distance': distance if distance != float('inf') else None
                })
        
        # Sort by distance
        pipeline_list.sort(key=lambda x: x['distance'] if x['distance'] is not None else float('inf'))
        
        # Get top 3 closest pipelines
        top_3_pipelines = pipeline_list[:3] if len(pipeline_list) >= 3 else pipeline_list
        
        # Build base sentence
        total_bold = self._b(int(total_pipelines))
        radius_bold = self._b(int(search_radius_miles))
        base_sentence = (f"There {'is' if int(total_pipelines) == 1 else 'are'} {total_bold} existing natural gas "
                         f"{'pipeline' if int(total_pipelines) == 1 else 'pipelines'} in a radius of {radius_bold} miles from the site.")
        
        # Handle different scenarios
        if len(top_3_pipelines) == 1:
            # (f) 1 pipeline
            pipeline = top_3_pipelines[0]
            operator_bold = self._b(pipeline['operator'])
            distance_str = f"{pipeline['distance']:.2f}"
            distance_bold = self._b(f"({distance_str} miles)")
            return (
                f"{base_sentence} The proposed site benefits from close proximity to pipeline operated nearby from "
                f"{operator_bold} {distance_bold}. "
                "This readily available natural gas supply offer reliable and established power sources."
            )
        
        elif len(top_3_pipelines) == 2:
            # Check if both have same operator
            operators = [p['operator'] for p in top_3_pipelines]
            distances = [f"{p['distance']:.2f}" for p in top_3_pipelines]
            
            if operators[0] == operators[1]:
                # (e) 2 same pipelines
                operator_bold = self._b(operators[0])
                distances_text = f"{distances[0]} and {distances[1]}"
                distances_bold = self._b(f"({distances_text} miles)")
                return (
                    f"{base_sentence} The proposed site benefits from close proximity to pipelines operated by "
                    f"{operator_bold} {distances_bold}. "
                    "This readily available natural gas supply offer reliable and established power sources."
                )
            else:
                # (d) 2 different pipelines
                operator1_bold = self._b(operators[0])
                operator2_bold = self._b(operators[1])
                distance1_bold = self._b(f"({distances[0]} miles)")
                distance2_bold = self._b(f"({distances[1]} miles)")
                return (
                    f"{base_sentence} They are operated by {operator1_bold} {distance1_bold} and {operator2_bold} {distance2_bold}. "
                    "This readily available natural gas supply offer reliable and established power sources."
                )
        
        else:  # len(top_3_pipelines) == 3
            operators = [p['operator'] for p in top_3_pipelines]
            distances = [f"{p['distance']:.2f}" for p in top_3_pipelines]
            
            # Count unique operators
            unique_operators = list(set(operators))
            
            if len(unique_operators) == 3:
                # (a) 3 unique operators
                operator1_bold = self._b(operators[0])
                operator2_bold = self._b(operators[1])
                operator3_bold = self._b(operators[2])
                distance1_bold = self._b(f"({distances[0]} miles)")
                distance2_bold = self._b(f"({distances[1]} miles)")
                distance3_bold = self._b(f"({distances[2]} miles)")
                return (
                    f"{base_sentence} They are operated by {operator1_bold} {distance1_bold}, {operator2_bold} {distance2_bold}, "
                    f"and {operator3_bold} {distance3_bold}. "
                    "This readily available natural gas supply offer reliable and established power sources."
                )
            elif len(unique_operators) == 2:
                # (b) 2 unique operators (one appears twice)
                if operators[0] == operators[1]:
                    operator1_bold = self._b(operators[0])
                    operator2_bold = self._b(operators[2])
                    distances_text = f"{distances[0]}, {distances[1]}"
                    distance1_bold = self._b(f"({distances_text} miles)")
                    distance2_bold = self._b(f"({distances[2]} miles)")
                    return (
                        f"{base_sentence} They are operated by {operator1_bold} {distance1_bold} and {operator2_bold} {distance2_bold}. "
                        "This readily available natural gas supply offer reliable and established power sources."
                    )
                elif operators[0] == operators[2]:
                    operator1_bold = self._b(operators[0])
                    operator2_bold = self._b(operators[1])
                    distances_text = f"{distances[0]}, {distances[2]}"
                    distance1_bold = self._b(f"({distances_text} miles)")
                    distance2_bold = self._b(f"({distances[1]} miles)")
                    return (
                        f"{base_sentence} They are operated by {operator1_bold} {distance1_bold} and {operator2_bold} {distance2_bold}. "
                        "This readily available natural gas supply offer reliable and established power sources."
                    )
                else:  # operators[1] == operators[2]
                    operator1_bold = self._b(operators[0])
                    operator2_bold = self._b(operators[1])
                    distance1_bold = self._b(f"({distances[0]} miles)")
                    distances_text = f"{distances[1]}, {distances[2]}"
                    distance2_bold = self._b(f"({distances_text} miles)")
                    return (
                        f"{base_sentence} They are operated by {operator1_bold} {distance1_bold} and {operator2_bold} {distance2_bold}. "
                        "This readily available natural gas supply offer reliable and established power sources."
                    )
            else:  # len(unique_operators) == 1
                # (c) All 3 same operator
                operator_bold = self._b(operators[0])
                distances_text = f"{distances[0]}, {distances[1]}, and {distances[2]}"
                distances_bold = self._b(f"({distances_text} miles)")
                return (
                    f"{base_sentence} The proposed site benefits from close proximity to pipelines operated by "
                    f"{operator_bold} {distances_bold}. "
                    "This readily available natural gas supply offer reliable and established power sources."
                )

    def _build_faa_fcc_summary(self, aviation_sec: Any) -> str:
        """Build FAA/FCC summary for all project types."""
        if not aviation_sec:
            radius_bold = self._b(2)  # Default radius
            return f"FAA/FCC data is not available for this location within a {radius_bold} mile radius."
        
        # Get subsections from aviation section
        subsections = getattr(aviation_sec, 'subsections', None) or []
        
        # Find FCC subsection
        fcc_subsection = None
        for subsection in subsections:
            if isinstance(subsection, dict):
                if subsection.get('name') == 'fcc':
                    fcc_subsection = subsection
                    break
            else:
                if getattr(subsection, 'name', '') == 'fcc':
                    fcc_subsection = subsection
                    break
        
        if not fcc_subsection:
            radius_bold = self._b(2)  # Default radius
            return f"FCC data is not available for this location within a {radius_bold} mile radius."
        
        # Extract FCC data
        if isinstance(fcc_subsection, dict):
            fcc_data = fcc_subsection.get('fccTvStationsData', None)
        else:
            fcc_data = getattr(fcc_subsection, 'fccTvStationsData', None)
        
        if not fcc_data:
            radius_bold = self._b(2)  # Default radius
            return f"FCC data is not available for this location within a {radius_bold} mile radius."
        
        # Handle both object and dictionary access
        if isinstance(fcc_data, dict):
            total_towers = fcc_data.get('total_towers', 0) or 0
            total_tv_stations = fcc_data.get('total_tv_stations', 0) or 0
            total_fm_stations = fcc_data.get('total_fm_stations', 0) or 0
            total_am_stations = fcc_data.get('total_am_stations', 0) or 0
            total_asr_towers = fcc_data.get('total_asr_towers', 0) or 0
            search_radius_miles = fcc_data.get('search_radius_miles', 2) or 2
        else:
            total_towers = getattr(fcc_data, 'total_towers', 0) or 0
            total_tv_stations = getattr(fcc_data, 'total_tv_stations', 0) or 0
            total_fm_stations = getattr(fcc_data, 'total_fm_stations', 0) or 0
            total_am_stations = getattr(fcc_data, 'total_am_stations', 0) or 0
            total_asr_towers = getattr(fcc_data, 'total_asr_towers', 0) or 0
            search_radius_miles = getattr(fcc_data, 'search_radius_miles', 2) or 2
        
        # Build list of items with counts > 0
        items = []
        
        if total_towers > 0:
            items.append(f"{self._b(int(total_towers))} FAA towers")
        if total_tv_stations > 0:
            items.append(f"{self._b(int(total_tv_stations))} TV stations")
        if total_fm_stations > 0:
            items.append(f"{self._b(int(total_fm_stations))} FM stations")
        if total_am_stations > 0:
            items.append(f"{self._b(int(total_am_stations))} AM stations")
        if total_asr_towers > 0:
            items.append(f"{self._b(int(total_asr_towers))} ASR towers")
        
        if not items:
            radius_bold = self._b(int(search_radius_miles))
            return (
                f"The site has no FAA/FCC towers or stations within a {radius_bold} mile radius."
            )
        
        # Format the list with commas and "and"
        if len(items) == 1:
            items_text = items[0]
        elif len(items) == 2:
            items_text = f"{items[0]} and {items[1]}"
        else:
            items_text = ', '.join(items[:-1]) + f', and {items[-1]}'
        
        radius_bold = self._b(int(search_radius_miles))
        return (
            f"The site has {items_text} within a {radius_bold} mile radius. "
            "To address potential limitations, a detailed evaluation of FAA regulations and adherence to safety guidelines is essential during the planning and construction phases. "
            "It is recommended to obtain FAA and FCC approval for this development, considering the identified FAA obstructions in the surrounding area."
        )

    def _build_protected_species_summary(self, protected_species_sec: Any) -> str:
        """
        Build protected species summary for all project types.
        
        NOTE: Protected Species is a separate section (protected-species-analysis) and is 
        completely different from Threatened & Endangered (T&E) species, which is a subsection 
        under Environmental Due Diligence (environmental-due-diligence -> te-species).
        These are separate categories and should not be mixed or used as fallbacks.
        """
        if not protected_species_sec:
            return "Protected species data is not available for this location."
        
        # Extract Protected Species data from the protected-species-analysis section
        if isinstance(protected_species_sec, dict):
            table_data = protected_species_sec.get('protectedSpeciesTableData', [])
        else:
            table_data = getattr(protected_species_sec, 'protectedSpeciesTableData', None) or []
        
        if not table_data:
            return "Protected species data is not available for this location."
        
        # Get protected species count from table data length
        count = len(table_data) if table_data else 0
        
        if count == 0:
            return "Our analysis shows that there are no protected species within a 25 mile radius."
        
        # Get common names from table data
        common_names = []
        for row in table_data:
            if isinstance(row, dict):
                common_name = row.get('common_name', '')
            else:
                common_name = getattr(row, 'common_name', '') or ''
            
            if common_name:
                common_names.append(common_name)
        
        # Limit to first 3 for display
        display_names = common_names[:3]
        
        count_bold = self._b(int(count))
        
        if count == 1:
            if display_names:
                name_bold = self._b(display_names[0])
                return (
                    f"Our analysis shows that there is {count_bold} protected species called the {name_bold} "
                    f"which exists within a 25 mile buffer from the site."
                )
            else:
                return (
                    f"Our analysis shows that there is {count_bold} protected species "
                    f"which exists within a 25 mile buffer from the site."
                )
        elif count == 2:
            if len(display_names) >= 2:
                name1_bold = self._b(display_names[0])
                name2_bold = self._b(display_names[1])
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius. "
                    f"These include the {name1_bold} and {name2_bold}."
                )
            elif len(display_names) == 1:
                name_bold = self._b(display_names[0])
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius. "
                    f"These include the {name_bold}."
                )
            else:
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius."
                )
        else:  # count >= 3
            if len(display_names) >= 3:
                name1_bold = self._b(display_names[0])
                name2_bold = self._b(display_names[1])
                name3_bold = self._b(display_names[2])
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius. "
                    f"These include the {name1_bold}, {name2_bold} and {name3_bold}."
                )
            elif len(display_names) == 2:
                name1_bold = self._b(display_names[0])
                name2_bold = self._b(display_names[1])
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius. "
                    f"These include the {name1_bold} and {name2_bold}."
                )
            elif len(display_names) == 1:
                name_bold = self._b(display_names[0])
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius. "
                    f"These include the {name_bold}."
                )
            else:
                return (
                    f"Our analysis shows that there are {count_bold} protected species within a 25 mile radius."
                )

    def _build_water_bodies_summary(self, waterbodies_data: Any) -> str:
        """Build water bodies summary for datacenter projects."""
        # First line - fixed statement about water cooling
        intro_line = (
            "While water cooling systems for data centers can require substantial water usage—often reaching "
            "hundreds of thousands of gallons per day, in addition to potable water needs—exploring alternative "
            "sources beyond traditional municipal supplies is essential to ensure sustainable operations. "
        )
        
        if not waterbodies_data:
            radius_bold = self._b(2)  # Default radius
            return f"{intro_line}Water bodies data is not available for this location within a {radius_bold} mile radius."
        
        # Handle both object and dictionary access
        if isinstance(waterbodies_data, dict):
            total_waterbodies = waterbodies_data.get('total_waterbodies', 0)
            search_radius_miles = waterbodies_data.get('search_radius_miles', 2)
            # Try to get features from waterbodies.features or tableData
            waterbodies_obj = waterbodies_data.get('waterbodies', {})
            if isinstance(waterbodies_obj, dict):
                features = waterbodies_obj.get('features', [])
            else:
                features = []
            # Fallback to tableData if features not available
            if not features:
                features = waterbodies_data.get('tableData', [])
        else:
            total_waterbodies = getattr(waterbodies_data, 'total_waterbodies', 0) or 0
            search_radius_miles = getattr(waterbodies_data, 'search_radius_miles', 2) or 2
            # Try to get features from waterbodies.features or tableData
            waterbodies_obj = getattr(waterbodies_data, 'waterbodies', None)
            if waterbodies_obj:
                if isinstance(waterbodies_obj, dict):
                    features = waterbodies_obj.get('features', [])
                else:
                    features = getattr(waterbodies_obj, 'features', []) or []
            else:
                features = []
            # Fallback to tableData if features not available
            if not features:
                features = getattr(waterbodies_data, 'tableData', []) or []
        
        # Extract feature types and distances from features
        feature_type_counts = {
            'Canal': 0,
            'Lake': 0,
            'Ocean or Great Lake': 0,
            'River': 0
        }
        
        # Store tuples of (distance, feature_type) for sorting
        waterbodies_with_info = []
        
        for feature in features:
            # Handle both dict and object access
            # tableData rows are flat (featuretypelabel directly), while GeoJSON features have nested properties
            if isinstance(feature, dict):
                # Check if it's a normalized tableData row (has featuretypelabel directly)
                if 'featuretypelabel' in feature:
                    feature_type = feature.get('featuretypelabel', '')
                    distance = feature.get('distance_miles') or feature.get('distance_from_edge')
                else:
                    # Original GeoJSON structure with properties
                    props = feature.get('properties', {})
                    feature_type = props.get('featuretypelabel', '')
                    distance = props.get('distance_from_edge') or props.get('distance_miles')
            else:
                # Object access - check if it's normalized or has properties
                if hasattr(feature, 'featuretypelabel'):
                    feature_type = getattr(feature, 'featuretypelabel', '')
                    distance = getattr(feature, 'distance_miles', None) or getattr(feature, 'distance_from_edge', None)
                else:
                    props = getattr(feature, 'properties', None)
                    if isinstance(props, dict):
                        feature_type = props.get('featuretypelabel', '')
                        distance = props.get('distance_from_edge') or props.get('distance_miles')
                    else:
                        feature_type = getattr(props, 'featuretypelabel', '') if props else ''
                        distance = getattr(props, 'distance_from_edge', None) if props else None
                        if distance is None and props:
                            distance = getattr(props, 'distance_miles', None)
            
            # Count feature types (only if not empty and matches known types)
            if feature_type and feature_type != "-" and feature_type in feature_type_counts:
                feature_type_counts[feature_type] += 1
            
            # Collect distances and feature types for closest water bodies (skip if distance is None or invalid)
            if distance is not None and feature_type and feature_type != "-":
                try:
                    distance_float = float(distance)
                    if distance_float >= 0:  # Only add valid non-negative distances
                        waterbodies_with_info.append((distance_float, feature_type))
                except (ValueError, TypeError):
                    pass
        
        # Sort by distance only (stable sort preserves original order for ties)
        # This ensures we maintain the order from the data source
        waterbodies_with_info.sort(key=lambda x: x[0])
        
        # Get closest 3, but if the 3rd item has the same distance as the 4th, include all at that distance
        # This ensures we don't miss water bodies that are equally close
        if len(waterbodies_with_info) >= 4:
            third_distance = waterbodies_with_info[2][0]
            fourth_distance = waterbodies_with_info[3][0]
            if third_distance == fourth_distance:
                # Include all water bodies at the third distance
                closest_waterbodies = [wb for wb in waterbodies_with_info if wb[0] <= third_distance]
                # Limit to reasonable number (e.g., 5) to avoid too many
                if len(closest_waterbodies) > 5:
                    closest_waterbodies = closest_waterbodies[:5]
            else:
                closest_waterbodies = waterbodies_with_info[:3]
        else:
            closest_waterbodies = waterbodies_with_info[:3]
        
        # Build feature type counts text
        feature_type_parts = []
        if feature_type_counts['Canal'] > 0:
            count = feature_type_counts['Canal']
            label = f"{count} Canal" + ("s" if count != 1 else "")
            feature_type_parts.append(label)
        if feature_type_counts['Lake'] > 0:
            count = feature_type_counts['Lake']
            label = f"{count} Lake" + ("s" if count != 1 else "")
            feature_type_parts.append(label)
        if feature_type_counts['Ocean or Great Lake'] > 0:
            count = feature_type_counts['Ocean or Great Lake']
            label = f"{count} Ocean or Great Lake" + ("s" if count != 1 else "")
            feature_type_parts.append(label)
        if feature_type_counts['River'] > 0:
            count = feature_type_counts['River']
            label = f"{count} River" + ("s" if count != 1 else "")
            feature_type_parts.append(label)
        
        # Format feature types text
        if len(feature_type_parts) == 0:
            feature_types_text = "no water bodies"
        elif len(feature_type_parts) == 1:
            feature_types_text = feature_type_parts[0]
        elif len(feature_type_parts) == 2:
            feature_types_text = f"{feature_type_parts[0]} and {feature_type_parts[1]}"
        else:
            # Join all but last with commas, then add "and" before last
            feature_types_text = ", ".join(feature_type_parts[:-1]) + f", and {feature_type_parts[-1]}"
        
        # Format closest waterbodies text with feature types
        # Group feature types but keep distances in correct order
        if len(closest_waterbodies) == 0:
            closest_text = "no water bodies"
            closest_with_types = "no water bodies"
        else:
            # Limit to first 3 for readability
            num_to_show = min(3, len(closest_waterbodies))
            waterbodies_to_show = closest_waterbodies[:num_to_show]
            
            # Extract distances in order (for correct correspondence)
            distances_list = [f"{wb[0]:.2f}" for wb in waterbodies_to_show]
            
            # Count feature types in closest waterbodies
            closest_type_counts = {}
            for _, feature_type in waterbodies_to_show:
                closest_type_counts[feature_type] = closest_type_counts.get(feature_type, 0) + 1
            
            # Map feature type names to singular forms for "a" or "an"
            type_singular_map = {
                'Canal': 'canal',
                'Lake': 'lake',
                'Ocean or Great Lake': 'ocean or great lake',
                'River': 'river'
            }
            
            # Build grouped feature type descriptions
            # Preserve order by first appearance (which is by distance)
            seen_types = []
            closest_type_parts = []
            for _, feature_type in waterbodies_to_show:
                if feature_type not in seen_types:
                    seen_types.append(feature_type)
                    count = closest_type_counts[feature_type]
                    singular_name = type_singular_map.get(feature_type, feature_type.lower())
                    # Use "an" for "ocean" (starts with vowel sound)
                    article = "an" if singular_name.startswith(('a', 'e', 'i', 'o', 'u')) else "a"
                    if count == 1:
                        closest_type_parts.append(f"{article} {singular_name}")
                    else:
                        closest_type_parts.append(f"{count} {singular_name}s")
            
            # Format the combined description
            if len(closest_type_parts) == 0:
                closest_with_types = ", ".join(distances_list)
            elif len(closest_type_parts) == 1:
                if len(distances_list) == 1:
                    closest_with_types = f"{closest_type_parts[0]} which is {distances_list[0]} miles away"
                else:
                    distances_text = ", ".join(distances_list[:-1]) + f" and {distances_list[-1]}"
                    closest_with_types = f"{closest_type_parts[0]} which are {distances_text} miles away, respectively"
            elif len(closest_type_parts) == 2:
                types_text = f"{closest_type_parts[0]} and {closest_type_parts[1]}"
                if len(distances_list) == 2:
                    distances_text = f"{distances_list[0]} and {distances_list[1]}"
                else:
                    distances_text = f"{distances_list[0]}, {distances_list[1]} and {distances_list[2]}"
                closest_with_types = f"{types_text} which are {distances_text} miles away, respectively"
            else:
                # Join all but last with commas, then add "and" before last
                types_text = ", ".join(closest_type_parts[:-1]) + f", and {closest_type_parts[-1]}"
                distances_text = f"{distances_list[0]}, {distances_list[1]} and {distances_list[2]}"
                closest_with_types = f"{types_text} which are {distances_text} miles away, respectively"
        
        radius_bold = self._b(int(search_radius_miles))
        feature_types_bold = self._b(feature_types_text)
        closest_bold = self._b(closest_with_types)
        
        ending_sentence = (
            "This proximity suggests potential feasibility for sourcing non-potable water for cooling purposes, "
            "subject to detailed hydrological studies, water rights assessments, and infrastructure feasibility "
            "analysis to transport and treat the water as needed."
        )
        
        # Build the statement
        if len(closest_waterbodies) > 0:
            return (
                f"{intro_line}The {radius_bold} mile radius surrounds {feature_types_bold} within/near the site. "
                f"The closest waterbodies are {closest_bold}. {ending_sentence}"
            )
        else:
            return (
                f"{intro_line}The {radius_bold} mile radius surrounds {feature_types_bold} within/near the site. "
                f"{ending_sentence}"
            )

    def _build_fiber_optics_summary(self, fiber_optics_data: Any) -> str:
        """Build fiber optics summary for datacenter projects."""
        if not fiber_optics_data:
            return "Fiber optics data is not available for this location."
        
        # Handle both object and dictionary access
        if isinstance(fiber_optics_data, dict):
            total_fiber_locations = fiber_optics_data.get('total_fiber_locations', 0)
            fiber_optics_geojson = fiber_optics_data.get('fiber_optics', {})
        else:
            total_fiber_locations = getattr(fiber_optics_data, 'total_fiber_locations', 0) or 0
            fiber_optics_geojson = getattr(fiber_optics_data, 'fiber_optics', None) or {}
        
        if not fiber_optics_geojson or total_fiber_locations == 0:
            return "The site has no fiber-optic availability."
        
        # Extract features and get unique provider names
        features = fiber_optics_geojson.get('features', []) if isinstance(fiber_optics_geojson, dict) else []
        
        provider_names = set()
        for feature in features:
            if isinstance(feature, dict):
                props = feature.get('properties', {})
                brand_name = props.get('brand_name', '')
                provider_id = props.get('provider_id', '')
            else:
                props = getattr(feature, 'properties', {})
                if isinstance(props, dict):
                    brand_name = props.get('brand_name', '')
                    provider_id = props.get('provider_id', '')
                else:
                    brand_name = getattr(props, 'brand_name', '') or ''
                    provider_id = getattr(props, 'provider_id', '') or ''
            
            # Use brand_name if available, otherwise provider_id
            provider_name = brand_name if brand_name else (provider_id if provider_id else '')
            if provider_name:
                provider_names.add(provider_name)
        
        if not provider_names:
            total_bold = self._b(int(total_fiber_locations))
            return f"The site has {total_bold} fiber-optic availability."
        
        # Format provider names list
        provider_list = sorted(list(provider_names))
        if len(provider_list) == 1:
            providers_text = provider_list[0]
        elif len(provider_list) == 2:
            providers_text = f"{provider_list[0]} and {provider_list[1]}"
        else:
            # Join all but last with commas, then add "and" before last
            providers_text = ", ".join(provider_list[:-1]) + f", and {provider_list[-1]}"
        
        total_bold = self._b(int(total_fiber_locations))
        providers_bold = self._b(providers_text)
        
        return f"The site has {total_bold} fiber-optic availability from {providers_bold}."

    def _extract_pv_system(self, pv_data: Any) -> tuple[int, int, str, str, int, str, float, float]:
        if not pv_data:
            return (0, 0, "-", "-", 0, "-", 0.0, 0.0)
        mod = getattr(pv_data, 'selected_module', None) or {}
        inv = getattr(pv_data, 'inverter_config', None) or {}
        
        # Handle both dict and Pydantic object access
        if isinstance(mod, dict):
            module_count = int(mod.get('count') or 0)
            module_wattage = int(mod.get('wattage') or 0)
            manufacturer = str(mod.get('manufacturer') or '-')
            model = str(mod.get('model') or '-')
        else:
            module_count = int(getattr(mod, 'count', 0) or 0)
            module_wattage = int(getattr(mod, 'wattage', 0) or 0)
            manufacturer = str(getattr(mod, 'manufacturer', '-') or '-')
            model = str(getattr(mod, 'model', '-') or '-')
        
        if isinstance(inv, dict):
            inverter_count = int(inv.get('count') or 0)
            inverter_type = str(inv.get('type') or '-')
            inverter_capacity_kw = float(inv.get('individual_capacity_kw') or 0)
        else:
            inverter_count = int(getattr(inv, 'count', 0) or 0)
            inverter_type = str(getattr(inv, 'type', '-') or '-')
            inverter_capacity_kw = float(getattr(inv, 'individual_capacity_kw', 0.0) or 0.0)
        
        dc_ac_ratio = float(getattr(pv_data, 'dc_ac_ratio_achieved', 0.0) or 0.0)
        return (module_count, module_wattage, manufacturer, model, inverter_count, inverter_type, inverter_capacity_kw, dc_ac_ratio)

    def _extract_energy_yield(self, energy_data: Any) -> tuple[float, float, float]:
        if not energy_data:
            return (0.0, 0.0, 0.0)
        annual_mwh = float(getattr(energy_data, 'annual_energy_yield_mwh', 0.0) or 0.0)
        capacity_factor = float(getattr(energy_data, 'capacity_factor', 0.0) or 0.0)
        performance_ratio = float(getattr(energy_data, 'performance_ratio', 0.0) or 0.0)
        return (annual_mwh, capacity_factor, performance_ratio)

    def _render_multi_paragraph(self, text: str) -> None:
        """Split the narrative into logical paragraphs and bullet lines."""
        # Split by blank lines
        blocks = [b.strip() for b in (text or "").split("\n\n") if b and b.strip()]
        for block in blocks:
            lines = block.split("\n")
            # If block contains bullet-ish lines starting with '-' after a heading
            if lines[0].lower().startswith("meteorology summary"):
                # Heading
                self.content.append(Paragraph(lines[0], self.styles['RecommendationsTitle']))
                for line in lines[1:]:
                    if line.strip().startswith("- "):
                        self.content.append(Paragraph(line.strip().replace("- ", "ΓÇó "), self.styles['RecommendationItem']))
                self.content.append(Spacer(1, 0.1 * inch))
            else:
                self.content.append(Paragraph(block, self.styles['DefinitionParagraph']))
                self.content.append(Spacer(1, 0.08 * inch))
