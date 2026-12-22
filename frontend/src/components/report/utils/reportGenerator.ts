import { api } from "@/lib/api";
import { toast } from "sonner";
import { ExecutiveSummaryData } from "./report";
import { extractSentiment } from "../sections/CountySentimentAnalysis";
import { hasProjectType, type ProjectType } from "@/constants/projectTypes";
import {
  ElectricalInfrastructureApiData,
  PowerPlantInfraApiData,
  GasPipelineInfraApiData,
  FaaObstaclesInfraApiData,
  FccTvStationsInfraApiData,
  EnvironmentalAnalysisData,
  SlopeReportApiData,
  SoilSurveyApiData,
  ZoningApiData,
  ZoningFeature,
} from "../types/reportSectionTypes";

export interface ReportGenerationRequest {
  projectNo: string;
  projectName: string;
  projectType: "solar" | "bess" | "datacenter";
  /** Hybrid projects: the other technologies (see constants/projectTypes). */
  projectComponents?: ProjectType[];
  locationName: string;
  selectedSections: string[];
  format?: 'pdf' | 'docx';
  projectCapacity?: {
    mwp?: number;
    mwac: number;
  };
  // Optional: Add any additional data that might be needed
  aoiFeatures?: any[];
  // Add store data parameters
  sections?: any;
  screenshots?: any;
  // Email sharing fields (optional)
  shareEmails?: string[];
  shareMessage?: string;
  // Company logo fields (optional)
  companyLogo?: string;
  companyLogoName?: string;
}

export async function generateReport(
  request: ReportGenerationRequest
): Promise<{ blob: Blob; filename: string; emails_sent?: boolean }> {
  // Show loading toast
  const loadingToast = toast.loading(
    "Generating report... This may take a few minutes",
    {
      duration: 0, // Keep toast until manually dismissed
    }
  );

  try {
    // Format the capacity string based on project type and available capacity data
    const formatCapacityString = () => {
      if (!request.projectCapacity) {
        if (request.projectType === "bess") {
          return "BESS Project";
        } else if (request.projectType === "datacenter") {
          return "Datacenter Project";
        } else {
          return "Solar Project";
        }
      }

      if (request.projectType === "bess") {
        return `${request.projectCapacity.mwac} MW BESS`;
      }

      if (request.projectType === "datacenter") {
        // For datacenter, use IT load capacity if available, otherwise default
        if (request.projectCapacity.mwac) {
          return `${request.projectCapacity.mwac} MW IT Load Datacenter`;
        } else if (request.projectCapacity.mwp) {
          return `${request.projectCapacity.mwp} MW IT Load Datacenter`;
        } else {
          return "Datacenter Project";
        }
      }

      // For solar projects
      if (request.projectCapacity.mwp && request.projectCapacity.mwac) {
        return `${request.projectCapacity.mwp} MWp / ${request.projectCapacity.mwac} MWac Solar`;
      } else if (request.projectCapacity.mwac) {
        return `${request.projectCapacity.mwac} MWac Solar`;
      } else {
        return "Solar Project";
      }
    };

    // Prepare the report data

    // Prepare sections data with table data and AI summaries
    const sectionsData: any[] = [];
    const sections = request.sections || {};
    const screenshots = request.screenshots || {};

    if (request.selectedSections.includes("executive-summary")) {
      // Get executive summary data from store
      const sectionData = sections["executive_summary"];
      const executiveSummaryData = sectionData?.data as ExecutiveSummaryData;
      const screenshot = screenshots["executive_summary"];
      
      sectionsData.push({
        sectionName: "executive-summary",
        title: "Executive Summary",
        executiveSummaryData: {
          state_code: executiveSummaryData.state_code,
          overview: executiveSummaryData.overview,
          quick_facts: executiveSummaryData.quick_facts,
          energy_indicators: executiveSummaryData.energy_indicators,
          power_mix: executiveSummaryData.power_mix,
          operational_capacity: executiveSummaryData.operational_capacity,
        },
        screenshot: screenshot,
      });
    }

    // Add county sentiment analysis section if selected
    if (request.selectedSections.includes("county-sentiment-analysis")) {
      const sectionData = sections["county_sentiment_analysis"];
      const data = sectionData?.data;
      
      // Handle both old format (single object) and new format (array or response with counties)
      let counties: any[] = [];
      let allModules: Record<string, any[]> | null = null;
      
      if (Array.isArray(data)) {
        // New format: array of counties
        counties = data;
      } else if (data && typeof data === 'object' && 'counties' in data) {
        // New format: response object with counties array
        counties = data.counties || [];
        allModules = (data as any).all_modules || null;
      } else if (data && typeof data === 'object' && 'county' in data) {
        // Old format: single county object (backward compatibility)
        counties = [data];
      }

      // If backend provides all_modules, build a county-first ordered list for the PDF:
      // For each county: Solar -> BESS -> Data Center.
      const moduleOrder = ["solar", "bess", "datacenter"];
      if (allModules) {
        const orderedCounties: any[] = [];

        // Build a stable county order using the first module that has data.
        const baseModuleWithData =
          moduleOrder.find((m) => (allModules?.[m] || []).length > 0) || "solar";
        const baseCounties = (allModules[baseModuleWithData] || []).map((c: any) => ({
          county: c.county,
          state_code: c.state_code || c.state,
        }));

        for (const countyRef of baseCounties) {
          for (const moduleName of moduleOrder) {
            const moduleCounties = allModules[moduleName] || [];
            const match = moduleCounties.find(
              (c: any) =>
                String(c.county || "").toLowerCase() === String(countyRef.county || "").toLowerCase() &&
                String(c.state_code || c.state || "").toUpperCase() === String(countyRef.state_code || "").toUpperCase()
            );

            if (match) {
              orderedCounties.push({
                county: match.county,
                state_code: match.state_code || match.state,
                explanation: match.explanation,
                sentiment_analysis: match.sentiment_analysis,
                module_used: match.module_used || moduleName,
              });
            }
          }
        }

        if (orderedCounties.length > 0) {
          counties = orderedCounties;
        }
      }
      
      // If multiple counties, use multiCountySentimentData, otherwise use countySentimentData (legacy)
      if (counties.length > 1) {
        sectionsData.push({
          sectionName: "county-sentiment-analysis",
          title: "County Sentiment Analysis",
          multiCountySentimentData: {
            counties: counties.map((countySentiment: any) => ({
              county: countySentiment.county,
              state: countySentiment.state_code,
              explanation: countySentiment.explanation,
              sentiment_analysis: countySentiment.sentiment_analysis,
              module_used: countySentiment.module_used,
              overall_sentiment: extractSentiment(
                countySentiment.sentiment_analysis
              ),
            }))
          },
          countySentimentData: null, // Clear legacy field
        });
      } else if (counties.length === 1) {
        // Single county - use legacy format for backward compatibility
        sectionsData.push({
          sectionName: "county-sentiment-analysis",
          title: "County Sentiment Analysis",
          countySentimentData: {
            county: counties[0].county,
            state: counties[0].state_code,
            explanation: counties[0].explanation,
            sentiment_analysis: counties[0].sentiment_analysis,
            module_used: counties[0].module_used,
            overall_sentiment: extractSentiment(
              counties[0].sentiment_analysis
            ),
          },
        });
      } else {
        // No data
        sectionsData.push({
          sectionName: "county-sentiment-analysis",
          title: "County Sentiment Analysis",
          countySentimentData: null,
        });
      }
    }

    if (
      hasProjectType(request, "bess") &&
      request.selectedSections.includes("technology-overview")
    ) {
      const sectionData = sections["bess_technology_overview"];
      const overview = sectionData?.data as
        | { title?: string; content?: string }
        | undefined;
      sectionsData.push({
        sectionName: "technology-overview",
        title: overview?.title || "Technology Overview",
        technologyOverviewData: {
          title: overview?.title || "Technology Overview",
          content: overview?.content || "",
        },
        screenshot:
          screenshots["technology-overview"] ??
          screenshots["bess_technology_overview"],
      });
    }

    // Add site access section if selected
    if (request.selectedSections.includes("site-access")) {
      const sectionData = sections["site_access"];
      const siteAccessData = sectionData?.data;
      sectionsData.push({
        sectionName: "site-access",
        title: "Site Access",
        siteAccessData: {
          nearestRoad: siteAccessData.nearestRoad,
          nearestAirport: siteAccessData.nearestAirport,
          nearestPort: siteAccessData.nearestPort,
        },
      });
    }
    // Add land ownership section if selected
    if (request.selectedSections.includes("land-ownership-details")) {
      const sectionData = sections["land_ownership_details"];
      const screenshot = screenshots["land_ownership_details"];
      const parcelData = sectionData?.data;
      sectionsData.push({
        sectionName: "ownership-title",
        title: "Land & Ownership Details",
        parcelData: {
          total_parcels: parcelData.total_parcels,
          analysis_summary: parcelData.analysis_summary,
          parcels: parcelData.parcels.map((parcel: any) => ({
            apn_pin: String(parcel.apn_pin),
            acres: String(parcel.acres),
            adjacent_acres_same_owner: String(parcel.adjacent_acres_same_owner),
            elevation: String(parcel.elevation),
            flood_zones: String(parcel.flood_zones),
            flood_zone_subtypes: String(parcel.flood_zone_subtypes),
            owner: String(parcel.owner),
            owner_address: String(parcel.owner_address),
            location: String(parcel.location),
            county: String(parcel.county),
            municipality: String(parcel.municipality),
            county_link: String(parcel.county_link),
            total_market_value: String(parcel.total_market_value),
            land_market_value: String(parcel.land_market_value),
            improvements_market_value: String(parcel.improvements_market_value),
            sale_price: String(parcel.sale_price),
            last_updated: String(parcel.last_updated),
            land_cover: String(parcel.land_cover),
            crop_cover: String(parcel.crop_cover),
          })),
        },
        screenshot: screenshot,
      });
    }

    // Add ISO Procedure and Timeline section if selected
    if (request.selectedSections.includes("iso-procedure-timeline")) {
      const sectionData = sections["iso_procedure_timeline"];
      const isoData = sectionData?.data as { summary?: string; items?: Array<{ iso_name: string; image_url?: string | null }> };

      sectionsData.push({
        sectionName: "iso-procedure-timeline",
        title: "ISO Procedure and Timeline",
        isoProcedureTimelineData: {
          summary: isoData?.summary || "",
          items: (isoData?.items || []).map((it) => ({
            iso_name: it.iso_name,
            image_url: it.image_url || null,
          })),
        },
      });
    }

    // Add solar resource section if selected
    if (request.selectedSections.includes("solar-resource")) {
      const sectionData = sections["solar_resource"];
      const solarResourceData = sectionData?.data;
      sectionsData.push({
        sectionName: "solar-resource",
        title: "Solar Resource Assessment",
        solarResourceData: {
          location_info: solarResourceData.location_info,
          solar_data: solarResourceData.solar_data,
          data_source: solarResourceData.data_source,
          annual_ghi: solarResourceData.annual_ghi,
          monthly_ghi: solarResourceData.monthly_ghi,
        },
      });
    }

    // Add meteorology assessment section if selected
    if (request.selectedSections.includes("meteorology-assessment")) {
      const sectionData = sections["meteorology_assessment"];
      const meteorologyData = sectionData?.data.meteorologyData;
      const seismicHazard = meteorologyData?.seismicHazard;
      
      // Get FEMA NRI data (for all project types)
      const femaNriSectionData = sections["fema_nri_analysis"];
      const femaNriData = femaNriSectionData?.data;

      sectionsData.push({
        sectionName: "meteorology-assessment",
        title: "Meteorology Assessment",
        meteorologyData: {
          wind: {
            monthly_avg_speed: meteorologyData.wind.monthly_avg_speed,
            monthly_max_speed: meteorologyData.wind.monthly_max_speed,
            predominant_direction: meteorologyData.wind.predominant_direction,
            analysis_summary: meteorologyData.wind.analysis_summary,
          },
          temperature: {
            monthly_avg_temp: meteorologyData.temperature.monthly_avg_temp,
            monthly_max_temp: meteorologyData.temperature.monthly_max_temp,
            monthly_min_temp: meteorologyData.temperature.monthly_min_temp,
            analysis_summary: meteorologyData.temperature.analysis_summary,
          },
          precipitation: {
            monthly_rainfall: meteorologyData.precipitation.monthly_rainfall,
            monthly_rainy_days:
              meteorologyData.precipitation.monthly_rainy_days,
            analysis_summary: meteorologyData.precipitation.analysis_summary,
          },
          clearDays: {
            monthly_clear_days: meteorologyData.clearDays.monthly_clear_days,
            annual_sunshine_hours:
              meteorologyData.clearDays.annual_sunshine_hours,
            analysis_summary: meteorologyData.clearDays.analysis_summary,
          },
          ...(seismicHazard && {
            seismicHazard: {
              low_cont: seismicHazard.low_cont,
              high_cont: seismicHazard.high_cont,
              range_cont: seismicHazard.range_cont,
              risk_level: seismicHazard.risk_level,
              analysis_summary: seismicHazard.analysis_summary,
              table_data: seismicHazard.table_data?.map((row: { metric: string; value: string }) => ({
                metric: row.metric,
                value: row.value,
              })) ?? [],
            },
          }),
          // Calculated metrics for the report
          avg_wind_speed: (
            meteorologyData.wind.monthly_avg_speed.reduce(
              (a: number, b: number) => a + b,
              0
            ) / 12
          ).toFixed(1),
          avg_temperature: (
            meteorologyData.temperature.monthly_avg_temp.reduce(
              (a: number, b: number) => a + b,
              0
            ) / 12
          ).toFixed(1),
          annual_precipitation: meteorologyData.precipitation.monthly_rainfall
            .reduce((a: number, b: number) => a + b, 0)
            .toFixed(1),
        },
        femaNriData: femaNriData || undefined,
        location: request.locationName,
      });
    }

    // Add constraint map analysis section if selected
    if (request.selectedSections.includes("constraint-map-analysis")) {
      const sectionData = sections["constraint_map_analysis"];
      const constraintMapData = sectionData?.data;
      const screenshot = screenshots["constraint_map_analysis"];

      // Calculate areas and percentages
      const totalArea = constraintMapData.areasAcres?.boundary || 0;
      const buildableArea = constraintMapData.areasAcres?.buildable || 0;
      const totalConstraints =
        constraintMapData.areasAcres?.totalExclusions || 0;

      const buildablePercentage =
        totalArea > 0 ? (buildableArea / totalArea) * 100 : 0;
      const constraintsPercentage =
        totalArea > 0 ? (totalConstraints / totalArea) * 100 : 0;

      // Create constraint breakdown from available data
      const constraintBreakdown = [];

      if (
        constraintMapData.areasAcres?.federalWetlands &&
        constraintMapData.areasAcres.federalWetlands > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Federal Wetlands",
          area_acres: constraintMapData.areasAcres.federalWetlands,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.federalWetlands / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.federalWetland || 0,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.localWetlands &&
        constraintMapData.areasAcres.localWetlands > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Local Wetlands",
          area_acres: constraintMapData.areasAcres.localWetlands,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.localWetlands / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.localWetland || 0,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.floodlands &&
        constraintMapData.areasAcres.floodlands > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Floodlands",
          area_acres: constraintMapData.areasAcres.floodlands,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.floodlands / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.floodland || 0,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.waterBodies &&
        constraintMapData.areasAcres.waterBodies > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Water Bodies",
          area_acres: constraintMapData.areasAcres.waterBodies,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.waterBodies / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.waterBody || 0,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.buildings &&
        constraintMapData.areasAcres.buildings > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Buildings",
          area_acres: constraintMapData.areasAcres.buildings,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.buildings / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.building || 10,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.treeCanopy &&
        constraintMapData.areasAcres.treeCanopy > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Tree Canopy",
          area_acres: constraintMapData.areasAcres.treeCanopy,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.treeCanopy / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.treeCanopy || 0,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.roads &&
        constraintMapData.areasAcres.roads > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Roads",
          area_acres: constraintMapData.areasAcres.roads,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.roads / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.road || 10,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.transmission &&
        constraintMapData.areasAcres.transmission > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Transmission Lines",
          area_acres: constraintMapData.areasAcres.transmission,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.transmission / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.transmission || 50,
          status: "Included",
        });
      }

      if (
        constraintMapData.areasAcres?.boundarySetback &&
        constraintMapData.areasAcres.boundarySetback > 0
      ) {
        constraintBreakdown.push({
          constraint_type: "Boundary Setback",
          area_acres: constraintMapData.areasAcres.boundarySetback,
          percentage_of_total:
            totalArea > 0
              ? (constraintMapData.areasAcres.boundarySetback / totalArea) * 100
              : 0,
          setback_distance: constraintMapData.setbacks?.boundary || 0,
          status: "Included",
        });
      }
      sectionsData.push({
        sectionName: "constraint-map-analysis",
        title: "Constraint Map Analysis",
        constraintMapData: {
          total_area_acres: totalArea,
          buildable_area_acres: buildableArea,
          buildable_percentage: buildablePercentage,
          total_constraints_acres: totalConstraints,
          constraints_percentage: constraintsPercentage,
          analysis_summary: constraintMapData.analysis_summary || "",
          constraint_breakdown: constraintBreakdown,
          generated_at: constraintMapData.generatedAt || "",
          constraint_selections: constraintMapData.constraintTypes || {},
          setback_distances: {
            federalWetlands: constraintMapData.setbacks?.federalWetland || 0,
            localWetlands: constraintMapData.setbacks?.localWetland || 0,
            floodlands: constraintMapData.setbacks?.floodland || 0,
            waterBodies: constraintMapData.setbacks?.waterBody || 0,
            buildings: constraintMapData.setbacks?.building || 10,
            roads: constraintMapData.setbacks?.road || 10,
            transmission: constraintMapData.setbacks?.transmission || 50,
            boundary: constraintMapData.setbacks?.boundary || 0,
            treeCanopy: constraintMapData.setbacks?.treeCanopy || 0,
          },
        },
        screenshot: screenshot,
      });
    }

    // Add battery sizing section if selected
    if (request.selectedSections.includes("battery-sizing")) {
      const screenshot = screenshots["battery_sizing"];
      let batterySizingData: any = null;
      // Prefer backend-sourced BESS (cached by /bess/layout with project_id)
      try {
        const resp = await api.get(`/bess/layout/${encodeURIComponent(request.projectNo)}`);
        if (resp?.data) {
          batterySizingData = resp.data;
        }
      } catch (e) {
        // Fallback to any data present in store (legacy)
        const sectionData = sections["battery_sizing"];
        batterySizingData = sectionData?.data || null;
      }
      sectionsData.push({
        sectionName: "battery-sizing",
        title: "Battery Sizing",
        ...(batterySizingData ? { batterySizingData } : {}),
        screenshot: screenshot,
      });
    }

    // Add system design section if selected
    if (request.selectedSections.includes("system-design-equipment")) {
      const sectionData = sections["system_design_equipment"];
      const pvSystemData = sectionData?.data;
      sectionsData.push({
        sectionName: "system-design-equipment",
        title: "PV System Design and Equipment",
        pvSystemData: {
          dc_capacity_mw: pvSystemData.dc_capacity_mw,
          selected_module: {
            wattage: pvSystemData.selected_module.wattage,
            count: pvSystemData.selected_module.count,
            manufacturer: pvSystemData.selected_module.manufacturer,
            model: pvSystemData.selected_module.model,
          },
          ac_capacity_mw: pvSystemData.ac_capacity_mw,
          inverter_config: {
            type: pvSystemData.inverter_config.type,
            count: pvSystemData.inverter_config.count,
            individual_capacity_kw:
              pvSystemData.inverter_config.individual_capacity_kw,
            total_capacity_mw: pvSystemData.inverter_config.total_capacity_mw,
          },
          dc_ac_ratio_achieved: pvSystemData.dc_ac_ratio_achieved,
          system_summary: {
            land_area_acres: pvSystemData.system_summary.land_area_acres,
            land_utilization_ratio:
              pvSystemData.system_summary.land_utilization_ratio,
            dc_capacity_per_acre:
              pvSystemData.system_summary.dc_capacity_per_acre,
            system_efficiency: pvSystemData.system_summary.system_efficiency,
          },
        },
      });
    }

    // Add energy yield analysis section if selected
    if (request.selectedSections.includes("energy-yield-analysis")) {
      const sectionData = sections["energy_yield_analysis"];
      const energyYieldData = sectionData?.data;
      sectionsData.push({
        sectionName: "energy-yield-analysis",
        title: "Energy Yield Analysis",
        energyYieldData: {
          annual_energy_yield_kwh: energyYieldData.annual_energy_yield_kwh,
          annual_energy_yield_mwh: energyYieldData.annual_energy_yield_mwh,
          capacity_factor: energyYieldData.capacity_factor,
          specific_yield_kwh_kwp: energyYieldData.specific_yield_kwh_kwp,
          monthly_production: energyYieldData.monthly_production,
          performance_ratio: energyYieldData.performance_ratio,
          pvwatts_parameters: energyYieldData.pvwatts_parameters,
          energy_summary: energyYieldData.energy_summary,
        },
      });
    }

    // Add electrical infrastructure section if selected
    if (request.selectedSections.includes("electrical")) {
      const sectionData = sections["electrical"];
      const electricalInfraData =
        sectionData?.data as ElectricalInfrastructureApiData;

      sectionsData.push({
        sectionName: "electrical-infrastructure",
        title: "Electrical Infrastructure",
        electricalInfrastructureData: {
          service_territories: (
            electricalInfraData.service_territories?.features || []
          )
            .slice(0, 3)
            .map((feature, index) => ({
              service_territory_name:
                feature.properties?.service_territory_name || "-",
              utility_name: feature.properties?.utility_name || feature.properties?.service_territory_name || "-",
              holding_company: feature.properties?.holding_company || "-",
              service_area_sqmi: 0.0, // Not available in database
              color: ["#FF0000", "#00FF00", "#0000FF"][index] || "#FF0000",
              type: feature.properties?.type || "-",
              regulated: feature.properties?.regulated || "-",
              coverage_percent: feature.properties?.coverage_percent || 0.0,
              customers: feature.properties?.customers || 0,
              summer_peak: feature.properties?.summer_peak || 0.0,
              winter_peak: feature.properties?.winter_peak || 0.0,
              address:
                [
                  feature.properties?.address,
                  feature.properties?.city,
                  feature.properties?.state,
                  feature.properties?.zip,
                ]
                  .filter(Boolean)
                  .join(", ") || "-",
              website: feature.properties?.website || "-",
            })),
          distribution_lines: (() => {
            const features = (electricalInfraData.distribution_1mi?.features || [])
              .filter((f: any) => f && f.properties);
            // Deduplicate by feeder_id (when present) keeping the closest segment; include items without feeder_id
            const deduped: any[] = features.reduce((unique: any[], current: any) => {
              const feederId = current.properties?.feeder_id;
              const distance = current.properties?.distance_from_edge;
              // If no feeder_id, include as-is (cannot dedupe reliably)
              if (!feederId) {
                unique.push(current);
                return unique;
              }
              const existingIndex = unique.findIndex(
                (f: any) => f.properties?.feeder_id === feederId
              );
              if (existingIndex === -1) {
                unique.push(current);
              } else {
                // Prefer the one with smaller distance if available
                const existingDist = unique[existingIndex].properties?.distance_from_edge ?? Number.POSITIVE_INFINITY;
                const currentDist = distance ?? Number.POSITIVE_INFINITY;
                if (currentDist < existingDist) {
                  unique[existingIndex] = current;
                }
              }
              return unique;
            }, []);
            return deduped.map((feature: any) => ({
              // accepting all properties
              ...feature.properties,
            }));
          })(),

          transmission_lines: (
            electricalInfraData.transmission_5mi?.features || []
          ).map((feature) => ({
            owner: feature.properties?.owner || "-",
            voltage_kv: feature.properties?.voltage || 0.0,
            line_type: feature.properties?.type || "-",
            structure_type: feature.properties?.structure_type || "-",
            id: String(feature.properties?.id || "-"),
            voltage_class: feature.properties?.volt_class || "-",
            status: feature.properties?.status || "-",
            sub_1: feature.properties?.sub_1 || "-",
            sub_2: feature.properties?.sub_2 || "-",
          })),
          substations: (
            electricalInfraData.substations_5mi?.features || []
          ).map((feature) => ({
            // Actual DB columns only
            name: feature.properties?.name || "-",
            substation: feature.properties?.substation || "-",  // Substation type
            operator: feature.properties?.operator || "-",
            frequency: feature.properties?.frequency || "-",
            max_volt: feature.properties?.max_volt || 0.0,
            min_volt: feature.properties?.min_volt || 0.0,
          })),
          interconnection_queue:
            electricalInfraData.interconnection_queue?.map((iq) => ({
              application_id: iq.application_id,
              poi_name: iq.poi_name,
              status: iq.status || "-",
              transmission_owner: iq.transmission_owner,
              fuel: iq.fuel,
              capacity_mw: Number(iq.mw_capacity),
              actual_in_service_date: iq.actual_in_service_date,
              iso_type: iq.iso_type,
              service_type: iq.service_type,
            })) || [],
          analysis_summary:
            "Electrical infrastructure analysis includes service territories, distribution lines, transmission lines, and substations within the project vicinity.",
          total_service_territories:
            electricalInfraData.service_territories?.features?.length || 0,
          total_distribution_lines:
            electricalInfraData.distribution_1mi?.features?.length || 0,
          total_transmission_lines:
            electricalInfraData.transmission_5mi?.features?.length || 0,
          total_substations:
            electricalInfraData.substations_5mi?.features?.length || 0,
        },
        // Send individual screenshots for each electrical infrastructure subsection
        serviceTerritoriesScreenshot: screenshots["service-territory"],
        distributionLinesScreenshot: screenshots["distribution"],
        transmissionLinesScreenshot: screenshots["transmission"],
        substationsScreenshot: screenshots["substations"],
        // Keep the main screenshot for backwards compatibility
        screenshot:
          screenshots["service-territory"] ||
          screenshots["distribution"] ||
          screenshots["transmission"] ||
          screenshots["substations"],
      });
    }

        // Add power plants section if selected
        if (request.selectedSections.includes("power-plants")) {
          const sectionData = sections["power_plants"];
          const powerPlantsData = sectionData?.data as PowerPlantInfraApiData;
          const screenshot = screenshots["power-plants"];

          // Normalize table rows for PDF
          const tableRows = (powerPlantsData?.powerplants?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                name: p.name || "-",
                fuel: p.fuel || "-",
                owner: p.owner || "-",
                capacity_mw: p.capacity_mw ? Number(p.capacity_mw) : null,
                started_year: p.started_year || "-",
                retired_year: p.retired_year || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          sectionsData.push({
            sectionName: "power-plants",
            title: "Nearby Power Plants",
            powerPlantsData: {
              message: powerPlantsData?.message || "",
              total_powerplants: powerPlantsData?.total_powerplants || tableRows.length,
              search_radius_miles: powerPlantsData?.search_radius_miles || 0,
              powerplants: tableRows, // also keep as flat rows for flexibility
              tableData: tableRows,   // explicit table data used by PDF processor
            },
            powerPlantsScreenshot: screenshot,
          });
        }

        // Add gas pipelines section if selected
        if (request.selectedSections.includes("gas-pipelines")) {
          const sectionData = sections["gas_pipelines"];
          const gasPipelinesData = sectionData?.data as GasPipelineInfraApiData;
          const screenshot = screenshots["gas-pipelines"];

          // Normalize table rows for PDF
          const tableRows = (gasPipelinesData?.pipelines?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                operator: p.operator || "-",
                status: p.status || "-",
                typepipe: p.typepipe || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          sectionsData.push({
            sectionName: "gas-pipelines",
            title: "Nearby Gas Pipelines",
            gasPipelinesData: {
              message: gasPipelinesData?.message || "",
              total_pipelines: gasPipelinesData?.total_pipelines || tableRows.length,
              search_radius_miles: gasPipelinesData?.search_radius_miles || 0,
              pipelines: tableRows, // also keep as flat rows for flexibility
              tableData: tableRows,   // explicit table data used by PDF processor
            },
            gasPipelinesScreenshot: screenshot,
          });
        }

        // Add water bodies section if selected (datacenter projects only)
        if (request.selectedSections.includes("nearby-water-body")) {
          const sectionData = sections["waterbodies"];
          const waterbodiesData = sectionData?.data as any;
          const screenshot = screenshots["nearby-water-body"];

          // Normalize table rows for PDF
          const tableRows = (waterbodiesData?.waterbodies?.features || [])
            .filter((f: { properties?: any }) => f.properties)
            .map((f: { properties?: any }) => {
              const p: any = f.properties as any;
              return {
                id3dhp: p.id3dhp || "-",
                featuretypelabel: p.featuretypelabel || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          sectionsData.push({
            sectionName: "nearby-water-body",
            title: "Nearby Water Body",
            waterbodiesData: {
              message: waterbodiesData?.message || "",
              total_waterbodies: waterbodiesData?.total_waterbodies || tableRows.length,
              search_radius_miles: waterbodiesData?.search_radius_miles || 2.0,
              waterbodies: {
                features: tableRows,
              },
              tableData: tableRows,   // explicit table data used by PDF processor
            },
            waterbodiesScreenshot: screenshot,
          });
        }

        // Add fiber optics section if selected (datacenter projects only)
        if (request.selectedSections.includes("fiber-optics")) {
          const sectionData = sections["fiber_optics"];
          const fiberOpticsData = sectionData?.data as any;
          const screenshot = screenshots["fiber-optics"];

          sectionsData.push({
            sectionName: "fiber-optics",
            title: "Fiber Optics",
            fiberOpticsData: {
              message: fiberOpticsData?.message || "",
              total_fiber_locations: fiberOpticsData?.total_fiber_locations || 0,
              search_radius_miles: fiberOpticsData?.search_radius_miles || 0,
              fiber_optics: fiberOpticsData?.fiber_optics || { features: [] },
            },
            fiberOpticsScreenshot: screenshot,
          });
        }

        // Add existing datacenters section if selected
        if (request.selectedSections.includes("existing-datacenters")) {
          const sectionData = sections["existing_datacenters"];
          const existingDatacentersData = sectionData?.data as any;
          const screenshot = screenshots["existing-datacenters"];

          // Normalize table rows for PDF
          const tableRows = (existingDatacentersData?.datacenters?.features || [])
            .filter((f: { properties?: any }) => f.properties)
            .map((f: { properties?: any }) => {
              const p: any = f.properties as any;
              return {
                name: p.name || "-",
                companyname: p.companyname || p.owner || "-",
                type: p.type || "-",
                address: p.address || "-",
                map_image_firebase_url: p.map_image_firebase_url || null,
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          sectionsData.push({
            sectionName: "existing-datacenters",
            title: "Existing Datacenters",
            existingDatacentersData: {
              total_datacenters: existingDatacentersData?.total_datacenters || tableRows.length,
              search_radius_miles: existingDatacentersData?.search_radius_miles || 0,
              datacenters: {
                features: tableRows,
              },
              tableData: tableRows,
            },
            existingDatacentersScreenshot: screenshot,
          });
        }
        // Add aviation and communication compliance section if selected
        // This section combines both FCC and FAA into subsections (n.1 FCC, n.2 FAA)
        if (request.selectedSections.includes("aviation-communication-compliance")) {
          const faaSectionData = sections["aviation_communication_compliance"];
          const fccSectionData = sections["fcc"];
          const faaObstaclesData = faaSectionData?.data as FaaObstaclesInfraApiData;
          const fccStationsData = fccSectionData?.data as FccTvStationsInfraApiData;

          // Normalize FAA obstacles table rows for PDF
          const faaTableRows = (faaObstaclesData?.obstacles?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                name: p.name || p.study_number || "-",
                obstacle_type: p.obstacle_type || "-",
                location: p.location || "-",
                agl_height_ft: p.agl_height_ft ? Number(p.agl_height_ft) : null,
                amsl_height_ft: p.amsl_height_ft ? Number(p.amsl_height_ft) : null,
                lighting: p.lighting || "-",
                marking: p.marking || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          // Normalize TV station table rows for PDF
          const tvTableRows = (fccStationsData?.tv_stations?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                name: p.name || "-",
                call_sign: p.call_sign || "-",
                channel_number: p.channel_number ? Number(p.channel_number) : null,
                power_kw: p.power_kw ? Number(p.power_kw) : null,
                city: p.city || "-",
                state: p.state || "-",
                status: p.status || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          // Normalize FM station table rows for PDF
          const fmTableRows = (fccStationsData?.fm_stations?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                name: p.name || "-",
                call_sign: p.call_sign || "-",
                frequency_mhz: p.frequency_mhz ? Number(p.frequency_mhz) : null,
                power_v_kw: p.power_v_kw ? Number(p.power_v_kw) : null,
                power_h_kw: p.power_h_kw ? Number(p.power_h_kw) : null,
                channel_number: p.channel_number ? Number(p.channel_number) : null,
                city: p.city || "-",
                state: p.state || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          // Normalize AM station table rows for PDF
          const amTableRows = (fccStationsData?.am_stations?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                name: p.name || "-",
                call_sign: p.call_sign || "-",
                frequency_khz: p.frequency_khz ? Number(p.frequency_khz) : null,
                power_kw_day: p.power_kw_day ? Number(p.power_kw_day) : null,
                power_kw_night: p.power_kw_night ? Number(p.power_kw_night) : null,
                city: p.city || "-",
                state: p.state || "-",
                status: p.status || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          // Normalize ASR tower table rows for PDF
          const asrTableRows = (fccStationsData?.asr_towers?.features || [])
            .filter((f) => f.properties)
            .map((f) => {
              const p: any = f.properties as any;
              return {
                asr_id: p.asr_id || "-",
                registration_number: p.registration_number || "-",
                file_number: p.file_number || "-",
                faa_study: p.faa_study || "-",
                status: p.status || "-",
                structure_type: p.structure_type || "-",
                overall_height_agl_m: p.overall_height_agl_m ? Number(p.overall_height_agl_m) : null,
                structure_city: p.structure_city || "-",
                structure_county: p.structure_county || "-",
                distance_miles:
                  typeof p.distance_from_edge === "number"
                    ? Number(p.distance_from_edge)
                    : null,
              };
            });

          sectionsData.push({
            sectionName: "aviation-communication-compliance",
            title: "Aviation and Communication Compliance",
            subsections: [
              {
                name: "fcc",
                title: "FCC (Federal Communication Commission) Compliance",
                fccTvStationsData: {
                  message: fccStationsData?.message || "",
                  total_towers: fccStationsData?.total_towers || (tvTableRows.length + fmTableRows.length + amTableRows.length + asrTableRows.length),
                  total_tv_stations: fccStationsData?.total_tv_stations || tvTableRows.length,
                  total_fm_stations: fccStationsData?.total_fm_stations || fmTableRows.length,
                  total_am_stations: fccStationsData?.total_am_stations || amTableRows.length,
                  total_asr_towers: fccStationsData?.total_asr_towers || asrTableRows.length,
                  search_radius_miles: fccStationsData?.search_radius_miles || 0,
                  tv_stations: tvTableRows,
                  fm_stations: fmTableRows,
                  am_stations: amTableRows,
                  asr_towers: asrTableRows,
                  tvTableData: tvTableRows,
                  fmTableData: fmTableRows,
                  amTableData: amTableRows,
                  asrTableData: asrTableRows,
                },
                screenshot: screenshots["fcc"],
              },
              {
                name: "faa",
                title: "FAA (Federal Aviation Administration) Compliance",
                faaObstaclesData: {
                  message: faaObstaclesData?.message || "",
                  total_obstacles: faaObstaclesData?.total_obstacles || faaTableRows.length,
                  search_radius_miles: faaObstaclesData?.search_radius_miles || 0,
                  obstacles: faaTableRows,
                  tableData: faaTableRows,
                },
                screenshot: screenshots["aviation-communication-compliance"],
              },
            ],
          });
        }

    // Add environmental due diligence section if selected
    if (request.selectedSections.includes("environmental-due-diligence")) {
      const sectionData = sections["environmental_due_diligence"];
      const environmentalData = sectionData?.data as EnvironmentalAnalysisData;
      const federalWetlandsData = environmentalData?.federal_wetlands_analysis;
      const stateWetlandsData = environmentalData?.state_wetlands_analysis;
      const teSpeciesData = environmentalData?.te_species_analysis;
      const archaeologicalData = environmentalData?.archaeological_analysis;
      const femaData = environmentalData?.fema_analysis;
      const conservationData = environmentalData?.conservation_analysis;
      
      // Access constraint map data for percentage calculations
      const constraintSectionData = sections["constraint_map_analysis"];
      const constraintMapData = constraintSectionData?.data;

      sectionsData.push({
        sectionName: "environmental-due-diligence",
        title: "Environmental Due Diligence",
        subsections: [
          {
            name: "federal-wetlands",
            title: "Federal Wetlands",
            environmentalData: {
              total_acres: federalWetlandsData?.total_acres || 0,
              analysis_summary: federalWetlandsData?.analysis_summary || "",
              features_count: federalWetlandsData?.features?.length || 0,
            },
            federalWetlandsTableData:
              federalWetlandsData?.features?.map((wetland) => ({
                wetland_code: wetland.properties?.attribute || "-",  // 'attribute' field from DB
                wetland_type: wetland.properties?.wetland_type || "-",
                state: wetland.properties?.state || "-",
              })) || [],
            screenshot: screenshots["federal-wetlands"],
          },
          {
            name: "state-wetlands",
            title: "State Wetlands",
            environmentalData: {
              total_acres: stateWetlandsData?.total_acres || 0,
              analysis_summary: stateWetlandsData?.analysis_summary || "",
              features_count: stateWetlandsData?.features?.length || 0,
            },
            stateWetlandsTableData:
              stateWetlandsData?.features?.map((wetland) => ({
                wetland_code: wetland.properties?.wetland_code || "-",  // Correct field name
                wetland_type: wetland.properties?.wetland_type || "-",
                state: wetland.properties?.state || "-",
              })) || [],
            screenshot: screenshots["state-wetlands"],
          },
          {
            name: "te-species",
            title: "Threatened & Endangered Species",
            environmentalData: {
              critical_habitats_count:
                teSpeciesData?.critical_habitats?.length || 0,
              analysis_summary: teSpeciesData?.analysis_summary || "",
            },
            teSpeciesTableData:
              teSpeciesData?.critical_habitats?.map((habitat) => ({
                common_name: habitat.properties?.species || "Unknown Species",
                scientific_name: habitat.properties?.scientific_name || "-",
                species_code: habitat.properties?.spcode || "-",
                vip_code: habitat.properties?.vipcode || "-",
                distance_miles: habitat.properties?.distance_miles || 0.0,
              })) || [],
            screenshot: screenshots["te-species"],
          },
          {
            name: "archaeological",
            title: "Archaeological Sites",
            environmentalData: {
              sites_count: archaeologicalData?.site_features?.length || 0,
              analysis_summary: archaeologicalData?.analysis_summary || "",
            },
            archaeologicalTableData:
              archaeologicalData?.site_features?.map((site) => ({
                property_name:
                  site.properties.resource_name || "Unnamed Property",
                address: site.properties.address || "-",
                resource_type: site.properties.resource_type || "-",
                inventory_class: site.properties.site_number || site.properties.class || "-",
                site_number: site.properties.site_number || site.properties.class || "-",
                distance_miles: site.properties.distance_miles || 0.0,
                status: site.properties.status || "Unknown",
                // Additional comprehensive fields for PDF
                certification_date: site.properties.certification_date || "-",
                city: site.properties.city || "-",
                county: site.properties.county || "-",
                state: site.properties.state || "-",
                property_id: site.properties.property_id || "-",
                source: site.properties.source || "-",
                vicinity: site.properties.vicinity ? "True" : "False",
                is_nhl:
                  site.properties.is_nhl !== null
                    ? String(site.properties.is_nhl)
                    : "-",
                num_of_contri_bldg: site.properties.num_of_contri_bldg || 0,
                num_of_contri_obj: site.properties.num_of_contri_obj || 0,
                num_of_contri_sites: site.properties.num_of_contri_sites || 0,
                num_of_contri_struct: site.properties.num_of_contri_struct || 0,
                nara_url: site.properties.nara_url || "-",
              })) || [],
            screenshot: screenshots["archaeological"],
          },
          {
            name: "fema-flood",
            title: "FEMA Flood Hazards",
            environmentalData: {
              total_acres: femaData?.total_acres || 0,
              analysis_summary: femaData?.analysis_summary || "",
              features_count: femaData?.features?.length || 0,
            },
            femaFloodTableData:
              femaData?.features?.map((flood) => {
                const acres = flood.properties?.areaAcres || 0;
                const totalAcres = constraintMapData?.areasAcres?.boundary || 1;
                const percentage = totalAcres > 0 ? (acres / totalAcres * 100) : 0;
                
                return {
                  fld_zone: flood.properties?.fld_zone || "-",
                  zone_subty: flood.properties?.zone_subty || "-",
                  acres: acres.toFixed(2),
                  percentage: percentage.toFixed(1) + "%",
                };
              }) || [],
            screenshot: screenshots["fema"],
          },
          {
            name: "conservation",
            title: "Conservation Easements",
            environmentalData: {
              conservation_easements_count:
                conservationData?.conservation_features?.length || 0,
              analysis_summary: conservationData?.analysis_summary || "",
            },
            conservationTableData:
              conservationData?.conservation_features?.map((easement) => ({
                site_name: easement.properties.site_name || "Unknown Site",
                esmt_holder_name: easement.properties.esmt_holder_name || "-",
                esmt_purpose: easement.properties.esmt_purpose || "UNK",
                distance_miles: easement.properties.distance_miles || 0.0,
                // Additional comprehensive fields for PDF
                co_esmt_holder1: easement.properties.co_esmt_holder1 || "-",
                co_esmt_holder2: easement.properties.co_esmt_holder2 || "-",
                constraintType: easement.properties.constraintType || "-",
                county: easement.properties.county || "-",
                state: easement.properties.state || "-",
                data_agg: easement.properties.data_agg || "-",
                data_provider: easement.properties.data_provider || "-",
                data_source: easement.properties.data_source || "-",
                esmt_acres: easement.properties.esmt_acres || 0.0,
                esmt_duration: easement.properties.esmt_duration || "-",
                esmt_holder_type: easement.properties.esmt_holder_type || "-",
                esmt_term: easement.properties.esmt_term || "-",
                gap_code: easement.properties.gap_code || "-",
                iucn_code: easement.properties.iucn_code || "-",
                own_type: easement.properties.own_type || "-",
                public_access: easement.properties.public_access || "-",
                year_est: easement.properties.year_est || "-",
              })) || [],
            screenshot: screenshots["conservation"],
          },
        ],
      });
    }

    // Add protected species analysis section if selected
    if (request.selectedSections.includes("protected-species-analysis")) {
      const sectionData = sections["protected_species_analysis"];
      const protectedSpecies = sectionData?.data;

      // Calculate colors for species (matching useSectionLayers.ts logic)
      const speciesFeatures = protectedSpecies?.species || [];
      
      // Extract unique species names (prefer common_name, fallback to scientific_name)
      const uniqueSpecies: any[] = [...new Set(
        speciesFeatures.map((speciesFeature: any) => 
          speciesFeature.properties?.common_name || 
          speciesFeature.properties?.scientific_name || 
          'Unknown Species'
        )
      )].sort();
      
      // Define color palette (same as useSectionLayers.ts)
      const speciesColors = [
        '#FF0000', // Red
        '#00FF00', // Green
        '#0000FF', // Blue
        '#FF00FF', // Magenta
        '#00FFFF', // Cyan
        '#FFFF00', // Yellow
        '#FF8800', // Orange
        '#8800FF', // Purple
        '#00FF88', // Teal
        '#FF0088', // Pink
        '#88FF00', // Lime
        '#0088FF', // Sky Blue
        '#FF4444', // Light Red
        '#44FF44', // Light Green
        '#4444FF'  // Light Blue
      ];
      
      // Map each species to a color
      const speciesColorMap: { [key: string]: string } = {};
      uniqueSpecies.forEach((speciesName: string, index: number) => {
        speciesColorMap[speciesName] = speciesColors[index % speciesColors.length];
      });

      sectionsData.push({
        sectionName: "protected-species-analysis",
        title: "Protected Species Assessment",
        threatenedEndangeredSpeciesData: {
          protected_species_count: protectedSpecies?.species?.length || 0,
          analysis_summary: protectedSpecies?.analysis_summary || "",
        },
        protectedSpeciesTableData:
          protectedSpecies?.species?.map((species: any) => {
            // Get species identifier for color lookup
            const speciesIdentifier = species.properties?.common_name || 
                                     species.properties?.scientific_name || 
                                     'Unknown Species';
            const speciesColor = speciesColorMap[speciesIdentifier] || '#CCCCCC';
            
            return {
              common_name: species.properties?.common_name || "Unknown Species",
              scientific_name: species.properties?.scientific_name || "-",
              color: speciesColor,  // Send color to backend
              species_code: species.properties?.species_code || "-",
              vip_code: species.properties?.vip_code || "-",
              distance_miles: species.properties?.distance_miles || 0.0,
              survey_phase: species.properties?.survey_phase || "-",
              preferred_habitat: species.properties?.preferred_habitat || "-",
              geographic_range: species.properties?.geographic_range || "-",
              federal_status: species.properties?.federal_status || species.properties?.esa_listing_status || "-",
              state_status: species.properties?.state_status || "-",
              listing_category: species.properties?.listing_category || species.properties?.status_category || "-",
              location: species.properties?.location || species.properties?.address_city || "-",
              image_url: species.properties?.image_url || null,
            };
          }) || [],
        screenshot: screenshots["protected-species-analysis"],
      });
    }

    // Add topography analysis section if selected
    if (request.selectedSections.includes("topography")) {
      const sectionData = sections["topography"];
      const slopeReport = sectionData?.data as SlopeReportApiData;

      // Build slope summary table data
      const areaLt10 =
        slopeReport.lt10.features[0]?.properties?.areaAcreage ?? 0;
      const area10to15 =
        slopeReport.gt10to15.features[0]?.properties?.areaAcreage ?? 0;
      const areaGt15 =
        slopeReport.gt15.features[0]?.properties?.areaAcreage ?? 0;
      const total = areaLt10 + area10to15 + areaGt15;
      const slopeTableData = [
        {
          range: "< 10%",
          area: areaLt10.toFixed(2),
          percentage: total > 0 ? ((areaLt10 / total) * 100).toFixed(1) : "0.0",
        },
        {
          range: "10-15%",
          area: area10to15.toFixed(2),
          percentage:
            total > 0 ? ((area10to15 / total) * 100).toFixed(1) : "0.0",
        },
        {
          range: "> 15%",
          area: areaGt15.toFixed(2),
          percentage: total > 0 ? ((areaGt15 / total) * 100).toFixed(1) : "0.0",
        },
      ];
      sectionsData.push({
        sectionName: "topography-analysis", // must match reports.py
        title: "Topography Analysis",
        topographyData: {
          description: `The topography analysis provides an overview of the site's slope characteristics to guide preliminary assessment of land suitability for solar PV installation. The site is categorized into three slope ranges: areas with slope less than 10% are generally favorable for direct installation with minimal land intervention; slopes between 10–15% may involve moderate grading to accommodate construction needs; and slopes exceeding 15% are likely to require more substantial earthworks and may present constraints for development. This classification offers an initial understanding to support planning decisions related to site preparation, layout optimization, and project feasibility.`,
          tableData: slopeTableData,
        },
        screenshot: screenshots["topography"],
      });
    }

    // Add soil survey section if selected
    if (request.selectedSections.includes("soil-survey")) {
      const sectionData = sections["soil_survey"];
      const soilSurveyData = sectionData?.data as SoilSurveyApiData;
      const features = soilSurveyData.geojson.features;
      const aiSummaries = soilSurveyData.summary;
      // Add this function to generate table data for each section
      const generateTableData = (tabId: string, features: any[]) => {
        return features.map((feature) => {
          const baseData = {
            mapUnitSymbol: String(
              feature.properties.musym ||
                feature.properties.map_unit_symbol ||
                ""
            ),
            mapUnitName: String(
              feature.properties.muname ||
                feature.properties.map_unit_name ||
                ""
            ),
            acresInAOI: Number(
              feature.properties.Acres_in_AOI ||
                feature.properties.acres_in_aoi ||
                0
            ),
            percentOfAOI: Number(
              feature.properties.Percent_of_AOI ||
                feature.properties.percent_of_aoi ||
                0
            ),
          };

          switch (tabId) {
            case "corrosivity":
              return {
                ...baseData,
                rating: String(
                  feature.properties.corsteel_rating ||
                    feature.properties.corrosivity ||
                    "N/A"
                ),
              };
            case "ph":
              return {
                ...baseData,
                rating:
                  feature.properties.ph1to1h2o_r || feature.properties.ph
                    ? String(
                        (
                          feature.properties.ph1to1h2o_r ||
                          feature.properties.ph
                        ).toFixed(1)
                      )
                    : "N/A",
              };
            case "hydric":
              return {
                ...baseData,
                rating: String(feature.properties.hydric_value ?? "N/A"),
              };
            case "hydrologic_group":
              return {
                ...baseData,
                rating: String(
                  feature.properties.hydgrpdcd ??
                  feature.properties.HYDGRPDCD ??
                  feature.properties.hydgrp ??
                  "N/A"
                ),
              };
            case "kfactor":
              return {
                ...baseData,
                rating: String(
                  feature.properties.kwfact ||
                    feature.properties.k_factor ||
                    "N/A"
                ),
              };
            case "flooding":
              return {
                ...baseData,
                rating:
                  feature.properties.flood_class || feature.properties.flooding
                    ? String(
                        (
                          feature.properties.flood_class ||
                          feature.properties.flooding
                        )
                          .charAt(0)
                          .toUpperCase() +
                          (
                            feature.properties.flood_class ||
                            feature.properties.flooding
                          )
                            .slice(1)
                            .toLowerCase()
                      )
                    : "N/A",
              };
            case "water_table":
              return {
                ...baseData,
                rating: String(feature.properties.wtdepannmin ?? "N/A"),
              };
            case "bedrock_depth":
              return {
                ...baseData,
                rating: String(feature.properties.brockdepmin ?? "N/A"),
              };
            case "farmland_classification":
              return {
                ...baseData,
                rating: String(feature.properties.farmlndcl ?? "N/A"),
              };
            default:
              return {
                ...baseData,
                rating: "N/A",
              };
          }
        });
      };

      sectionsData.push({
        sectionName: "soil-survey",
        subsections: [
          {
            name: "soil-analysis",
            title: "Soil Analysis",
            tableData: generateTableData("soil-analysis", features),
            aiSummary: {
              data_analysis: aiSummaries["soil-analysis"]?.data_analysis || "",
              intro_summary: aiSummaries["soil-analysis"]?.intro_summary || "",
              recommendations:
                aiSummaries["soil-analysis"]?.recommendations || [],
            },
            screenshot: screenshots["soil-analysis"],
          },
          {
            name: "corrosivity",
            title: "Corrosivity",
            tableData: generateTableData("corrosivity", features),
            aiSummary: {
              data_analysis: aiSummaries["corrosivity"]?.data_analysis || "",
              intro_summary: aiSummaries["corrosivity"]?.intro_summary || "",
              recommendations:
                aiSummaries["corrosivity"]?.recommendations || [],
            },
            screenshot: screenshots["corrosivity"],
          },
          {
            name: "ph",
            title: "pH Analysis",
            tableData: generateTableData("ph", features),
            aiSummary: {
              data_analysis: aiSummaries["ph"]?.data_analysis || "",
              intro_summary: aiSummaries["ph"]?.intro_summary || "",
              recommendations: aiSummaries["ph"]?.recommendations || [],
            },
            screenshot: screenshots["ph"],
          },
          {
            name: "hydric",
            title: "Hydric Analysis",
            tableData: generateTableData("hydric", features),
            aiSummary: {
              data_analysis: aiSummaries["hydric"]?.data_analysis || "",
              intro_summary: aiSummaries["hydric"]?.intro_summary || "",
              recommendations: aiSummaries["hydric"]?.recommendations || [],
            },
            screenshot: screenshots["hydric"],
          },
          {
            name: "hydrologic_group",
            title: "Hydrologic Soil Group",
            tableData: generateTableData("hydrologic_group", features),
            aiSummary: {
              data_analysis: aiSummaries["hydrologic_group"]?.data_analysis || "",
              intro_summary: aiSummaries["hydrologic_group"]?.intro_summary || "",
              recommendations: aiSummaries["hydrologic_group"]?.recommendations || [],
            },
            screenshot: screenshots["hydrologic_group"],
          },
          {
            name: "kfactor",
            title: "K-Factor Analysis",
            tableData: generateTableData("kfactor", features),
            aiSummary: {
              data_analysis: aiSummaries["kfactor"]?.data_analysis || "",
              intro_summary: aiSummaries["kfactor"]?.intro_summary || "",
              recommendations: aiSummaries["kfactor"]?.recommendations || [],
            },
            screenshot: screenshots["kfactor"],
          },
          {
            name: "flooding",
            title: "Flooding Frequency",
            tableData: generateTableData("flooding", features),
            aiSummary: {
              data_analysis: aiSummaries["flooding"]?.data_analysis || "",
              intro_summary: aiSummaries["flooding"]?.intro_summary || "",
              recommendations: aiSummaries["flooding"]?.recommendations || [],
            },
            screenshot: screenshots["flooding"],
          },
          {
            name: "water_table",
            title: "Depth to Water Table",
            tableData: generateTableData("water_table", features),
            aiSummary: {
              data_analysis: aiSummaries["water_table"]?.data_analysis || "",
              intro_summary: aiSummaries["water_table"]?.intro_summary || "",
              recommendations: aiSummaries["water_table"]?.recommendations || [],
            },
            screenshot: screenshots["water_table"],
          },
          {
            name: "bedrock_depth",
            title: "Depth to Bedrock",
            tableData: generateTableData("bedrock_depth", features),
            aiSummary: {
              data_analysis: aiSummaries["bedrock_depth"]?.data_analysis || "",
              intro_summary: aiSummaries["bedrock_depth"]?.intro_summary || "",
              recommendations: aiSummaries["bedrock_depth"]?.recommendations || [],
            },
            screenshot: screenshots["bedrock_depth"],
          },
          {
            name: "farmland_classification",
            title: "Farmland Classification",
            tableData: generateTableData("farmland_classification", features),
            aiSummary: {
              data_analysis: aiSummaries["farmland_classification"]?.data_analysis || "",
              intro_summary: aiSummaries["farmland_classification"]?.intro_summary || "",
              recommendations: aiSummaries["farmland_classification"]?.recommendations || [],
            },
            screenshot: screenshots["farmland_classification"],
          },
        ],
      });
    }

    // Add permitting section if selected
    if (request.selectedSections.includes("permitting")) {
      const sectionData = sections["permitting"];
      const permittingData = sectionData?.data as any;

      sectionsData.push({
        sectionName: "permitting",
        title: "Permitting",
        permittingData: permittingData || null,
      });
    }

    // Add zoning section if selected
    if (request.selectedSections.includes("zoning")) {
      const sectionData = sections["zoning"];
      const zoningData = sectionData?.data as ZoningApiData;
      const screenshot = screenshots["zoning"];
      
      // Handle new data structure from backend
      const zoningDetails = zoningData.zoning_details || {};
      const analysisSummary = zoningData.analysis_summary || "";
      const ahjInfo = zoningData.ahj_info || {};
      
      // For backward compatibility, check if we have the old geojson structure
      const zoningGeojson = zoningData.geojson || { features: [] };
      
      // Create main zoning table data (from GIS layer - multiple zones)
      let mainZoningTableData: Array<{
        zone_code: string;
        zone_name: string;
        zone_type: string;
        zone_sub_type: string;
      }> = [];
      
      if (zoningGeojson.features && zoningGeojson.features.length > 0) {
        const isZoningPlaceholder = (value: unknown) => {
          if (!value) return true;
          const normalized = String(value).trim().toLowerCase();
          return ['n/a', 'na', '-'].includes(normalized) || normalized.startsWith('unknown');
        };
        // Keep NA / Unknown labels on real rows; drop rows with no zone identity.
        mainZoningTableData = zoningGeojson.features
          .map((feature: ZoningFeature) => ({
            zone_code: feature.properties.zone_code || "-",
            zone_name: feature.properties.zone_name || "-",
            zone_type: feature.properties.zone_type || "-",
            zone_sub_type: feature.properties.zone_sub_type || "-",
          }))
          .filter((row) => !isZoningPlaceholder(row.zone_code) || !isZoningPlaceholder(row.zone_name));
      }
      
      // Create Zone Resources table data (from Zoneomics API - multiple zones from multiple AOIs)
      let zoneResourcesData: Array<{
        zone_code: string;
        zone_name: string;
        zone_type: string;
        zone_sub_type: string;
        zone_guide: string;
        zone_link: string;
      }> = [];
      
      // Check for new zone_resources array (multiple AOIs)
      if ((zoningData as any).zone_resources && Array.isArray((zoningData as any).zone_resources)) {
        // Use zone_resources array from backend (multiple AOIs)
        zoneResourcesData = (zoningData as any).zone_resources.map((zone: any) => ({
          zone_code: zone.zone_code || "-",
          zone_name: zone.zone_name || "-",
          zone_type: zone.zone_type || "-",
          zone_sub_type: zone.zone_sub_type || "-",
          zone_guide: zone.zone_guide || "-",
          zone_link: zone.zone_link || "-",
        }));
      } else if (zoningDetails.zoning) {
        // Fallback to single zone for backward compatibility
        const zoning = zoningDetails.zoning;
        zoneResourcesData = [{
          zone_code: zoning.zone_code || "-",
          zone_name: zoning.zone_name || "-",
          zone_type: zoning.zone_type || "-",
          zone_sub_type: zoning.zone_sub_type || "-",
          zone_guide: zoning.zone_guide || "-",
          zone_link: zoning.zone_link || "-",
        }];
      }
      
      // Create energy project uses data
      const energyProjectUses = zoningDetails.energy_project_uses ? {
        as_of_right: zoningDetails.energy_project_uses.as_of_right || [],
        conditional_uses: zoningDetails.energy_project_uses.conditional_uses || [],
        prohibited: zoningDetails.energy_project_uses.prohibited || [],
        has_energy_uses: zoningDetails.energy_project_uses.has_energy_uses || false,
        fallback_message: zoningDetails.energy_project_uses.fallback_message || null,
      } : null;

      sectionsData.push({
        sectionName: "zoning",
        title: "Zoning Analysis",
        zoningTableData: mainZoningTableData, // Main table from GIS
        zoneResourcesData: zoneResourcesData, // Zone Resources table from API
        energyProjectUses: energyProjectUses,
        ahjInfo: (ahjInfo as any).name ? {
          name: (ahjInfo as any).name,
          type: (ahjInfo as any).type,
          source: (ahjInfo as any).source,
          coordinates: (ahjInfo as any).coordinates || { latitude: 0, longitude: 0 },
        } : null,
        environmentalData: {
          analysis_summary: analysisSummary,
        },
        screenshot: screenshot,
      });
    }

    // Add financial incentives section if selected (split datasets)
    if (request.selectedSections.includes("financial-incentives")) {
      const sectionData = sections["financial_incentives"];
      const lowIncomeFC = sectionData?.data?.lowIncome || { type: 'FeatureCollection', features: [] };
      const energyCommunityFC = sectionData?.data?.energyCommunity || { type: 'FeatureCollection', features: [] };
      const opportunityZonesFC = sectionData?.data?.opportunityZones || { type: 'FeatureCollection', features: [] };
      const stateOpportunityZonesLookup = sectionData?.data?.stateOpportunityZones;
      const stateOpportunityZonesError = sectionData?.data?.stateOpportunityZonesError;
      const stateOpportunityZonesEvaluated =
        stateOpportunityZonesLookup != null &&
        !(typeof stateOpportunityZonesError === "string" && stateOpportunityZonesError.trim());
      const stateOpportunityZonesFC = stateOpportunityZonesEvaluated
        ? stateOpportunityZonesLookup
        : { type: 'FeatureCollection', features: [] };
      const financialIncentivesFeatures = [
        ...lowIncomeFC.features,
        ...energyCommunityFC.features,
      ];

      // Create a summary based on the features
      const lowIncomeLayers = [
        "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County",
        "Additional Selection Criteria  Geographic Option 1  CEJST Energy",
        "Category_1_Eligibility_from_20240901_through",
      ];

      const foundLowIncomeFeatures = lowIncomeFC.features;
      const foundEnergyCommunityFeatures = energyCommunityFC.features;

      // Helper functions for financial incentives processing
      const getDisplayName = (layer?: string) => {
        const displayNameMap: Record<string, string> = {
          Category_1_Eligibility_from_20240901_through:
            "Category 1 Eligibility",
          // Add more mappings if needed
        };
        if (!layer || typeof layer !== "string") return "Energy Community";
        return displayNameMap[layer] || layer.replace(/_/g, " ");
      };

      const formatLayerNames = (layers: string[]) => {
        const formatted = layers.map((l) => getDisplayName(l));
        if (formatted.length === 0) return "no qualifying layers";
        if (formatted.length === 1) return formatted[0];
        if (formatted.length === 2)
          return `${formatted[0]} and ${formatted[1]}`;
        return `${formatted.slice(0, -1).join(", ")}, and ${
          formatted[formatted.length - 1]
        }`;
      };

      const generateFinancialIncentivesSummary = () => {
        const lowIncomeCount = foundLowIncomeFeatures.length;
        const energyCommunityCount = foundEnergyCommunityFeatures.length;

        if (lowIncomeCount === 0 && energyCommunityCount === 0) {
          return "Analysis shows this project area does not overlap with designated Energy Community or Low-Income Community areas. The project may not qualify for bonus tax incentives under the Inflation Reduction Act based on geographic criteria.";
        }

        let summary =
          "This analysis identifies financial incentive opportunities based on federal tax credit designations. ";

        if (lowIncomeCount > 0) {
          const lowIncomeTypes = (foundLowIncomeFeatures as Array<{ properties: { layer_name: string } }>).map((f) =>
            getDisplayName(f.properties.layer_name)
          );
          summary += `The project area overlaps with ${lowIncomeCount} Low-Income Community designation(s): ${formatLayerNames(
            lowIncomeTypes
          )}. `;
        }

        if (energyCommunityCount > 0) {
          const ecCats: string[] = (foundEnergyCommunityFeatures as Array<{ properties?: Record<string, unknown> }>).map((f: { properties?: Record<string, unknown> }) => String(((f.properties || {}) as any).symbology || 'Energy Community'));
          const uniqueCats: string[] = Array.from(new Set(ecCats));
          summary += `The project area overlaps with ${energyCommunityCount} Energy Community feature(s) across: ${formatLayerNames(uniqueCats)}. `;
        }

        summary +=
          "These designations may qualify the project for enhanced tax incentives under the Inflation Reduction Act.";
        return summary;
      };

      // Convert features to financial incentive table data
      const financialIncentiveTableData = financialIncentivesFeatures.map(
        (feature) => {
          const layerName: string = String(feature.properties.layer_name || "");
          const isLowIncome = lowIncomeLayers.includes(layerName);
          const layerType = isLowIncome
            ? "Low-Income Community"
            : "Energy Community";

          let description = "-";
          let eligibilityCriteria = "-";
          let incentiveType = "-";
          const symbology = String((feature as any).properties?.symbology || "Energy Community");

          if (isLowIncome) {
            incentiveType = "Low-Income Communities Bonus Credit";
            if (layerName.includes("CEJST")) {
              description =
                "Climate and Economic Justice Screening Tool designated area";
              eligibilityCriteria = "Disadvantaged community status";
            } else if (layerName.includes("Persistent Poverty")) {
              description = "Persistent poverty county designation";
              eligibilityCriteria = "County poverty rate ≥20% over 30 years";
            } else if (layerName.includes("Category_1")) {
              description = "Category 1 eligibility area";
              eligibilityCriteria = "Income-based qualification criteria";
            }
          } else {
            incentiveType = "Energy Community Bonus Credit";
            description = symbology;
            eligibilityCriteria = "Meets IRS Energy Community criteria";
          }

          return {
            layer_name: isLowIncome ? getDisplayName(layerName) : symbology,
            layer_type: layerType,
            description: description,
            eligibility_criteria: eligibilityCriteria,
            incentive_type: incentiveType,
          };
        }
      );

      // Normalize opportunity zones table data for PDF
      const opportunityZonesTableData = (opportunityZonesFC?.features || [])
        .filter((f: { properties?: any }) => f.properties)
        .map((f: { properties?: any }) => {
          const p: any = f.properties as any;
          return {
            name: p.name || "-",
            census_tract_fips: p.census_tract_fips || "-",
            state: p.state || "-",
            county: p.county || "-",
            metro_designation: p.metro_designation || "-",
            total_population: p.total_population !== undefined && p.total_population !== null ? Number(p.total_population) : null,
            poverty_rate: p.poverty_rate !== undefined && p.poverty_rate !== null ? Number(p.poverty_rate) : null,
            median_family_income: p.median_family_income !== undefined && p.median_family_income !== null ? Number(p.median_family_income) : null,
            unemployment_rate: p.unemployment_rate !== undefined && p.unemployment_rate !== null ? Number(p.unemployment_rate) : null,
          };
        });

      const stateOpportunityZonesTableData = (stateOpportunityZonesFC?.features || [])
        .filter((feature: { properties?: any }) => feature.properties)
        .map((feature: { properties?: any; geometry?: { type?: string } }) => ({
          ...(feature.properties as Record<string, unknown>),
          geometry_type: feature.geometry?.type || "Unknown",
        }));

      sectionsData.push({
        sectionName: "financial-incentives",
        title: "Financial Incentives Analysis",
        financialIncentivesData: financialIncentiveTableData,
        environmentalData: {
          analysis_summary: generateFinancialIncentivesSummary(),
        },
        // Include opportunity zones data
        opportunityZonesData: {
          opportunityZones: {
            features: opportunityZonesTableData,
          },
          tableData: opportunityZonesTableData,   // explicit table data used by PDF processor
        },
        stateOpportunityZonesData: stateOpportunityZonesEvaluated
          ? {
              features: stateOpportunityZonesTableData,
              tableData: stateOpportunityZonesTableData,
              status: "evaluated",
            }
          : {
              features: [],
              tableData: [],
              status: "not_evaluated",
              ...(typeof stateOpportunityZonesError === "string" && stateOpportunityZonesError.trim()
                ? { error: stateOpportunityZonesError }
                : {}),
            },
        // Include screenshots for all financial incentive tabs
        lowIncomeScreenshot: screenshots["low-income"],
        energyCommunityScreenshot: screenshots["energy-community"],
        opportunityZonesScreenshot: screenshots["opportunity-zones"],
        stateOpportunityZonesScreenshot: screenshots["state-opportunity-zones"],
      });
    }

    // Add hurricane analysis section if selected
    if (request.selectedSections.includes("hurricanes")) {
      const sectionData = sections["hurricanes"];
      const hurricaneData = sectionData?.data;
      const screenshot = screenshots["hurricanes"];
      
      sectionsData.push({
        sectionName: "hurricanes",
        title: "Hurricanes",
        hurricaneTableData: hurricaneData.storms?.map((storm: any) => ({
          storm_id: storm.stormID,
          name: storm.name,
          category: storm.category,
          max_wind_speed: storm.maxWindSpeed,
          min_pressure: storm.minPressure,
          date_range: storm.dateRange,
          enso: storm.enso,
          years_in_aoi: storm.yearsInAOI || []
        })) || [],
        environmentalData: {
          analysis_summary: hurricaneData.analysis_summary || ''
        },
        screenshot: screenshot
      });
    }

    const selectedFormat = request.format || 'pdf';

    const reportData = {
      projectNo: request.projectNo,
      projectName: request.projectName,
      location: request.locationName,
      projectCapacity: formatCapacityString(),
      projectType: request.projectType,
      ...(request.projectComponents?.length && { projectComponents: request.projectComponents }),
      format: selectedFormat,
      sections: sectionsData,
      // Add email sharing data if provided
      ...(request.shareEmails && request.shareEmails.length > 0 && { shareEmails: request.shareEmails }),
      ...(request.shareMessage && { shareMessage: request.shareMessage }),
      // Add company logo data if provided
      ...(request.companyLogo && { companyLogo: request.companyLogo }),
      ...(request.companyLogoName && { companyLogoName: request.companyLogoName }),
    };

    // Update loading toast
    toast.loading(`Processing data and generating ${selectedFormat.toUpperCase()}...`, {
      id: loadingToast,
    });

    // Make API call to generate report
    const response = await api.post("/reports/generate-report", reportData);

    // Update loading toast for download
    toast.loading("Downloading report...", {
      id: loadingToast,
    });

    // Get the download URL, filename, and emails_sent flag from the response
    const { download_url, filename, emails_sent } = response.data;

    const downloadResponse = await fetch(download_url);
    if (!downloadResponse.ok) {
      throw new Error("Failed to download generated report");
    }
    const blob = await downloadResponse.blob();

    // Dismiss loading toast and show success message
    toast.dismiss(loadingToast);
    
    // Show appropriate success message based on whether emails were sent
    if (emails_sent) {
      toast.success("Report generated, downloaded, and emails sent successfully!");
    } else {
      toast.success("Report generated and downloaded successfully!");
    }

    return { blob, filename, emails_sent };
  } catch (error: any) {
    console.error("Error generating report:", error);

    // Dismiss loading toast before showing error
    toast.dismiss(loadingToast);

    // Check if it's a payment required error (402)
    const status = error?.response?.status || error?.status;
    if (status === 402) {
      // Extract error data - JSONResponse puts data directly in response.data
      // HTTPException puts it in response.data.detail
      let errorData = error?.response?.data;
      
      // If data has a detail field (HTTPException format), use that
      if (errorData?.detail) {
        errorData = errorData.detail;
      }
      
      // If errorData is a string, try to parse it as JSON
      if (typeof errorData === 'string') {
        try {
          errorData = JSON.parse(errorData);
        } catch {
          // Not JSON, keep as string
        }
      }
      
      // If error data is an object with payment info, throw it as a special error
      if (errorData && typeof errorData === 'object' && errorData.requires_payment) {
        const paymentError = new Error(errorData.message || 'Payment required');
        (paymentError as any).paymentRequired = true;
        (paymentError as any).paymentDetails = errorData;
        throw paymentError;
      }
      
      // Generic payment required
      const paymentError = new Error('Payment required to generate report');
      (paymentError as any).paymentRequired = true;
      (paymentError as any).paymentDetails = { requires_payment: true };
      throw paymentError;
    }

    // For other errors, show generic message
    const errorMessage = error?.response?.data?.detail || error?.message || "Failed to generate report. Please try again.";
    
    // If detail is an object, extract message
    const finalMessage = typeof errorMessage === 'object' ? errorMessage.message || 'Failed to generate report' : errorMessage;
    toast.error(finalMessage);

    throw error;
  }
}

export function downloadReport(blob: Blob, filename: string) {
  // Create a download link
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();

  // Cleanup
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}


