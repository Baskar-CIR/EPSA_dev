from typing import Dict

from app.models.country_config import SectionDataSourceConfig


def us_section_data_sources() -> Dict[str, SectionDataSourceConfig]:
    return {
        "executive_summary": SectionDataSourceConfig(
            tables={"states_summary": "public.executive_summary"}
        ),
        "county_sentiment_analysis": SectionDataSourceConfig(
            tables={
                "boundary": "public.county_boundary",
                "places": "public.us_places",
                "csa": "public.csa",
            }
        ),
        "land_ownership_details": SectionDataSourceConfig(tables={"parcels": "public.us_parcels"}),
        "constraint_map_analysis": SectionDataSourceConfig(
            tables={
                "parcels": "public.us_parcels",
                "wetland": "public.wetland",
                "state_wetlands": "public.state_wetlands",
                "floodland": "public.floodland",
                "buildings": "public.us_buildings",
                "roads": "public.us_roads",
                "tree_canopy": "public.tree_canopy",
                "usa_tree_canopy": "public.usa_tree_canopy_v2025",
                "transmission_lines": "public.transmission_lines",
            }
        ),
        "site_access": SectionDataSourceConfig(
            tables={"ports": "public.us_port", "runways": "public.us_f_runway", "airports": "public.us_f_airports"}
        ),
        "quality_of_life": SectionDataSourceConfig(
            tables={"places": "public.us_places", "livability": "public.us_f_livability"}
        ),
        "electrical": SectionDataSourceConfig(
            tables={
                "transmission_lines": "public.transmission_lines",
                "distribution_lines": "public.us_distribution_lines",
                "distribution_lines_leadgen": "public.us_distribution_lines_leadgen",
                "substations": "public.us_substations",
                "service_territory": "public.electric_retail_service_territory",
                "eia_prices": "public.eia_monthly_average_electricity_price",
                "interconnection_queue": "public.transmission_interconnection_queue",
                "interconnection_procedure": "public.distribution_interconnection_procedure",
                "utility_coverage": "public.utility_coverage",
            }
        ),
        "iso_procedure_timeline": SectionDataSourceConfig(
            tables={"independent_system_operators": "public.independent_system_operators"}
        ),
        "battery_sizing": SectionDataSourceConfig(
            tables={"electrical_database": "public.bess_electrical_database"}
        ),
        "environmental_due_diligence": SectionDataSourceConfig(
            tables={
                "critical_habitat": "public.critical_habitat",
                "endangered_species": "public.endangered_species_range",
                "nrhp": "public.nrhp",
                "state_archaeological": "public.us_s_archaeological",
                "nced": "public.nced",
                "wetland": "public.wetland",
                "state_wetlands": "public.state_wetlands",
                "land_cover": "public.land_cover",
                "state_species": "public.us_s_critical_hab_threatened_species",
                "mines": "public.us_s_mining",
                "mineral_resources": "public.us_f_mineral_resource",
                "oil_gas_wells": "public.us_s_oil_and_gas_wells",
                "water_wells": "public.us_f_waterwells",
            }
        ),
        "protected_species_analysis": SectionDataSourceConfig(
            tables={"critical_habitat": "public.critical_habitat"}
        ),
        "powerplants": SectionDataSourceConfig(
            tables={
                "powerplant": "public.us_powerplant",
                "wind_turbines": "public.us_wind_turbines",
            }
        ),
        "gas_pipelines": SectionDataSourceConfig(tables={"pipelines": "public.us_pipelines"}),
        "existing_datacenters": SectionDataSourceConfig(tables={"datacenters": "public.us_datacenters"}),
        "waterbodies": SectionDataSourceConfig(tables={"waterbodies": "public.waterbodies"}),
        "fiber_optics": SectionDataSourceConfig(tables={"fiber": "public.fiber_optics_data"}),
        "aviation_communication_compliance": SectionDataSourceConfig(
            tables={
                "faa_obstacles": "public.us_faa_obstacles",
                "tv_stations": "public.us_tv_stations",
                "fm_stations": "public.us_fm_stations",
                "am_stations": "public.us_am_stations",
                "asr_towers": "public.us_asr_towers",
                # FAA NASR runways (one row per runway, airport attributes repeated).
                "runways": "public.us_f_runway",
                "airports": "public.us_f_airports",
            }
        ),
        "fcc": SectionDataSourceConfig(
            tables={
                "tv_stations": "public.us_tv_stations",
                "fm_stations": "public.us_fm_stations",
                "am_stations": "public.us_am_stations",
                "asr_towers": "public.us_asr_towers",
            }
        ),
        "soil_survey": SectionDataSourceConfig(tables={"soil": "public.soil_database"}),
        "topography": SectionDataSourceConfig(
            tables={"slope_percentage": "public.slope_percentage"}
        ),
        "hurricanes": SectionDataSourceConfig(tables={}),
        "fema_nri_analysis": SectionDataSourceConfig(tables={"nri": "public.us_national_risk_index"}),
        "financial_incentives": SectionDataSourceConfig(
            tables={
                "energy_community": "public.energy_community",
                "opportunity_zones": "public.opportunity_zones",
                "ec_lic": "public.ec_lic",
            }
        ),
        "permitting": SectionDataSourceConfig(
            tables={
                "state_boundary": "public.state_boundary",
                "permitting": "public.permitting",
                "permit_test": "public.permit_test",
            }
        ),
        "zoning": SectionDataSourceConfig(tables={"parcels": "public.us_parcels"}),
        "meteorology_assessment": SectionDataSourceConfig(
            tables={
                "earthquake_hazard": "public.us_earthquake_hazard",
                "wind_special_regions": "public.us_f_wind_hurricane_special_region",
            }
        ),
    }
