import { FLOOD_ZONE_REPORT_LEGEND } from '@/constants/floodZoneStyles';

  // Function to draw legend on canvas
  export const drawLegend = (ctx: CanvasRenderingContext2D, legendData: any, canvasWidth: number, canvasHeight: number, tabId?: string) => {
    if (!legendData || !legendData.items) return;

    // Use larger dimensions for financial incentives sections, smaller for others
    const isFinancialIncentives = tabId?.includes('financial-incentives');
    // Grow past the default width only when a label would not fit.
    ctx.font = '12px Arial';
    const widestLabel = Math.max(0, ...legendData.items.map((item: any) => ctx.measureText(String(item.label ?? '')).width));
    const legendWidth = Math.max(isFinancialIncentives ? 450 : 250, Math.ceil(widestLabel) + 45);
    const itemHeight = isFinancialIncentives ? 25 : 20;
    const legendHeight = 40 + (legendData.items.length * itemHeight);
    const margin = 20;
    
    // Position legend in bottom-right corner
    const legendX = canvasWidth - legendWidth - margin;
    const legendY = canvasHeight - legendHeight - margin;

    // Draw legend background
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.fillRect(legendX, legendY, legendWidth, legendHeight);
    
    // Draw legend border
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.strokeRect(legendX, legendY, legendWidth, legendHeight);

    // Draw legend title
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 14px Arial';
    ctx.fillText(legendData.title, legendX + 10, legendY + 20);

          // Draw legend items
      legendData.items.forEach((item: any, index: number) => {
        const itemY = legendY + 35 + (index * itemHeight);
        
        if (item.isStroke) {
          // Draw line for stroke items
          ctx.strokeStyle = item.color;
          ctx.lineWidth = 2;
          
          if (item.isDashed) {
            // Draw dashed line
            ctx.setLineDash([5, 5]);
          } else {
            ctx.setLineDash([]);
          }
          
          ctx.beginPath();
          ctx.moveTo(legendX + 10, itemY);
          ctx.lineTo(legendX + 25, itemY);
          ctx.stroke();
          
          // Reset line dash
          ctx.setLineDash([]);
        } else if (item.isText) {
          // Draw text sample for text items (like parcel numbers)
          ctx.fillStyle = item.color;
          ctx.strokeStyle = '#FF8C00';
          ctx.lineWidth = 3;
          ctx.font = 'bold 14px Arial';
          ctx.strokeText('1', legendX + 15, itemY + 2);
          ctx.fillText('1', legendX + 15, itemY + 2);
        } else {
          // Draw color box for fill items
          ctx.fillStyle = item.color;
          ctx.fillRect(legendX + 10, itemY - 8, 15, 12);
          ctx.strokeStyle = '#000000';
          ctx.lineWidth = 1;
          ctx.strokeRect(legendX + 10, itemY - 8, 15, 12);
        }
        
        // Draw label
        ctx.fillStyle = '#000000';
        ctx.font = '12px Arial';
        ctx.fillText(item.label, legendX + 35, itemY + 2);
      });
  };
// Function to get legend data for each tab
 export const getLegendData = (tabId: string, speciesData?: any[]) => {
    switch (tabId) {
      case 'soil-survey-corrosivity':
        return {
          title: 'Corrosivity Rating',
          items: [
            { color: '#00FF00', label: 'Low' },
            { color: '#FFFF00', label: 'Moderate' },
            { color: '#FF0000', label: 'High' },
            { color: '#cccccc', label: 'N/A' }
          ]
        };
      case 'soil-survey-ph':
        return {
          title: 'pH Levels',
          items: [
            { color: '#FF0000', label: '< 3.5 (Ultra Acidic)' },
            { color: '#FF8000', label: '3.5-4.5 (Extremely Acidic)' },
            { color: '#FFA500', label: '4.5-5.1 (Very Strongly Acidic)' },
            { color: '#FFD700', label: '5.1-5.6 (Strongly Acidic)' },
            { color: '#FFFF00', label: '5.6-6.1 (Moderately Acidic)' },
            { color: '#ADFF2F', label: '6.1-6.6 (Slightly Acidic)' },
            { color: '#00FF00', label: '6.6-7.4 (Neutral)' },
            { color: '#00FFFF', label: '7.4-7.9 (Slightly Alkaline)' },
            { color: '#0080FF', label: '7.9-8.5 (Moderately Alkaline)' },
            { color: '#0000FF', label: '8.5-9.1 (Strongly Alkaline)' },
            { color: '#8000FF', label: '≥ 9.1 (Very Strongly Alkaline)' }
          ]
        };
      case 'soil-survey-hydric':
        return {
          title: 'Hydric Soil Percentage',
          items: [
            { color: '#FF0000', label: '100% (Fully Hydric)' },
            { color: '#FFA500', label: '66-99% (Predominantly Hydric)' },
            { color: '#FFFF00', label: '33-65% (Partially Hydric)' },
            { color: '#00FF00', label: '1-32% (Slightly Hydric)' },
            { color: '#00FFFF', label: '0% (Non-Hydric)' },
            { color: '#FFFFFF', label: 'N/A' }
          ]
        };
      case 'soil-survey-kfactor':
        return {
          title: 'K-Factor (Erodibility)',
          items: [
            { color: '#FF0000', label: '0.02 (Lowest)' },
            { color: '#FF8000', label: '0.10' },
            { color: '#FFA500', label: '0.17' },
            { color: '#FFFF00', label: '0.24' },
            { color: '#00FF00', label: '0.32' },
            { color: '#00FFFF', label: '0.43' },
            { color: '#0000FF', label: '0.55' },
            { color: '#8000FF', label: '0.64 (Highest)' },
            { color: '#FFFFFF', label: 'N/A' }
          ]
        };
      case 'soil-survey-flooding':
        return {
          title: 'Flooding Frequency',
          items: [
            { color: '#FF0000', label: 'None' },
            { color: '#FFA500', label: 'Very Rare' },
            { color: '#FFFF00', label: 'Rare' },
            { color: '#00FF00', label: 'Occasional' },
            { color: '#00FFFF', label: 'Common' },
            { color: '#0000FF', label: 'Frequent' },
            { color: '#8000FF', label: 'Very Frequent' },
            { color: '#FFFFFF', label: 'N/A' }
          ]
        };
      case 'soil-survey-water_table':
        return {
          title: 'Depth to Water Table (cm)',
          items: [
            { color: '#fc7e7f', label: '0 – 25' },
            { color: '#fcd77e', label: '25 – 50' },
            { color: '#f4fdae', label: '50 – 100' },
            { color: '#c3f9eb', label: '100 – 150' },
            { color: '#adcbff', label: '150 – 200' },
            { color: '#807ffe', label: '> 200' },
            { color: '#ededed', label: 'Not rated or not available' },
          ]
        };
      case 'soil-survey-bedrock_depth':
        return {
          title: 'Depth to Bedrock (cm)',
          items: [
            { color: '#fc7e7f', label: '0 – 25' },
            { color: '#fcd77e', label: '25 – 50' },
            { color: '#f4fdae', label: '50 – 100' },
            { color: '#c3f9eb', label: '100 – 150' },
            { color: '#adcbff', label: '150 – 200' },
            { color: '#807ffe', label: '> 200' },
            { color: '#ededed', label: 'Not rated or not available' },
          ]
        };
      case 'soil-survey-farmland_classification':
        return {
          title: 'Farmland Classification',
          items: [
            { color: '#98e598', label: 'All areas are prime farmland' },
            { color: '#a2c0d9', label: 'Farmland of local importance' },
            { color: '#ffb280', label: 'Farmland of local importance, if irrigated' },
            { color: '#80ffff', label: 'Farmland of statewide importance' },
            { color: '#99b2ff', label: 'Farmland of statewide importance, if drained' },
            { color: '#d5ff82', label: 'Farmland of statewide importance, if drained and protected/not frequently flooded' },
            { color: '#ffcc80', label: 'Farmland of statewide importance, if irrigated' },
            { color: '#80bf80', label: 'Farmland of statewide importance, if irrigated and drained' },
            { color: '#bf8080', label: 'Farmland of statewide importance, if irrigated and protected/not frequently flooded' },
            { color: '#b2b2cc', label: 'Farmland of statewide importance, if irrigated and reclaimed of salts/sodium' },
            { color: '#ffcce5', label: 'Farmland of statewide importance, if irrigated and I×C ≤ 60' },
            { color: '#ff80ff', label: 'Farmland of statewide importance, if protected/not frequently flooded' },
            { color: '#ccb280', label: 'Farmland of statewide importance, if warm enough' },
            { color: '#80c3bb', label: 'Farmland of statewide importance, if warm enough and drained/protected' },
            { color: '#80dfff', label: 'Farmland of unique importance' },
            { color: '#ff8080', label: 'Not prime farmland' },
            { color: '#80fccc', label: 'Prime farmland if drained' },
            { color: '#ffeb80', label: 'Prime farmland if drained and protected/not frequently flooded' },
            { color: '#ffff80', label: 'Prime farmland if irrigated' },
            { color: '#d29494', label: 'Prime farmland if irrigated and drained' },
            { color: '#dbd9b8', label: 'Prime farmland if irrigated and protected/not frequently flooded' },
            { color: '#80c5c5', label: 'Prime farmland if irrigated and reclaimed of salts/sodium' },
            { color: '#8fd8d4', label: 'Prime farmland if irrigated and I×C ≤ 60' },
            { color: '#bfff80', label: 'Prime farmland if protected/not frequently flooded' },
            { color: '#ffecdc', label: 'Prime farmland if subsoiled removing root-inhibiting layer' },
            { color: '#ededed', label: 'Not rated or not available' }
          ]
        };
      case 'soil-survey-hydrologic_group':
        return {
          title: 'Hydrologic Soil Group',
          items: [
            { color: '#f3adf3', label: 'A — High Infiltration / Low Runoff' },
            { color: '#afafe9', label: 'B — Moderate Infiltration' },
            { color: '#afdede', label: 'C — Slow Infiltration' },
            { color: '#fdaaaa', label: 'D — Very Slow Infiltration / High Runoff' },
            { color: '#afd4af', label: 'A/D — High Infiltration (if drained)' },
            { color: '#bfaaaa', label: 'B/D — Moderate Infiltration (if drained)' },
            { color: '#c9c9ad', label: 'C/D — Slow Infiltration (if drained)' },
            { color: '#ededed', label: 'Not rated or not available' }
          ]
        };
      case 'soil-survey-soil-analysis':
        return {
          title: 'Soil Map Units',
          items: [
            { color: '#FFA500', label: 'Map Unit Boundaries', isStroke: true }
          ]
        };
      case 'topography':
      return {
        title: 'Slope Classes',
        items: [
          { color: '#32CD32', label: '< 10 %' },
          { color: '#FFD700', label: '10–15 %' },
          { color: '#FF0000', label: '> 15 %' }
        ]
      };
      case 'environmental-due-diligence-wetlands':
        return {
          title: 'Wetlands Types',
          items: [
            { color: '#0066CC', label: 'Freshwater Emergent Wetland' },
            { color: '#004C99', label: 'Freshwater Forested/Shrub Wetland' },
            { color: '#99CCFF', label: 'Freshwater Pond' },
            { color: '#006600', label: 'Estuarine and Marine Wetland' },
            { color: '#FF6B6B', label: 'Other Wetland Types' }
          ]
        };
      case 'environmental-due-diligence-federal-wetlands':
        return {
          title: 'Federal Wetlands Types',
          items: [
            { color: '#007C88', label: 'Estuarine and Marine Deepwater' },
            { color: '#66C2A5', label: 'Estuarine and Marine Wetland' },
            { color: '#7FC31C', label: 'Freshwater Emergent Wetland' },
            { color: '#008837', label: 'Freshwater Forested/Shrub Wetland' },
            { color: '#688CC0', label: 'Freshwater Pond' },
            { color: '#13007C', label: 'Lake' },
            { color: '#B28653', label: 'Other' },
            { color: '#0190BF', label: 'Riverine' }
          ]
        };
      case 'environmental-due-diligence-state-wetlands':
        return {
          title: 'State Wetlands Types',
          items: [
            { color: '#007C88', label: 'Estuarine and Marine Deepwater' },
            { color: '#66C2A5', label: 'Estuarine and Marine Wetland' },
            { color: '#7FC31C', label: 'Freshwater Emergent Wetland' },
            { color: '#008837', label: 'Freshwater Forested/Shrub Wetland' },
            { color: '#688CC0', label: 'Freshwater Pond' },
            { color: '#13007C', label: 'Lake' },
            { color: '#B28653', label: 'Other' },
            { color: '#0190BF', label: 'Riverine' }
          ]
        };
      case 'environmental-due-diligence-te-species':
        return {
          title: 'T&E Species Critical Habitats',
          items: [
            { color: '#FF4444', label: 'Critical Habitat Present' },
            { color: '#FFFF00', label: '5-Mile Buffer Zone', isStroke: true, isDashed: true }
          ]
        };
      case 'environmental-due-diligence-archaeological':
        return {
          title: 'National Register of Historic Places',
          items: [
            { color: '#FF8C00', label: 'Historic Property (NRHP)' },
            { color: '#FFFF00', label: '2-Mile Buffer Zone', isStroke: true, isDashed: true }
          ]
        };
      case 'environmental-due-diligence-archaeological-state':
        return {
          title: 'State Historic Inventory',
          items: [
            { color: '#E53935', label: 'State Historic Property' },
            { color: '#FFFF00', label: '2-Mile Buffer Zone', isStroke: true, isDashed: true }
          ]
        };
      case 'environmental-due-diligence-cropland':
        return {
          title: 'USDA Cropland',
          items: [
            { color: '#FFD300', label: 'Corn' },
            { color: '#FF2626', label: 'Cotton' },
            { color: '#00A8E4', label: 'Rice' },
            { color: '#FF9E0B', label: 'Sorghum' },
            { color: '#267000', label: 'Soybeans' },
            { color: '#A5F28C', label: 'Other Hay/Non Alfalfa' },
            { color: '#A57000', label: 'Winter Wheat' },
            { color: '#D8B56B', label: 'Spring Wheat' },
            { color: '#00AF4B', label: 'Other Crops' },
            { color: '#BFBF77', label: 'Fallow/Idle Cropland' }
          ]
        };
      case 'environmental-due-diligence-land-cover':
        return {
          title: 'NLCD Land Cover',
          items: [
            { color: '#466B9F', label: 'Open Water' },
            { color: '#D1DEF8', label: 'Perennial Ice/Snow' },
            { color: '#DEC5C5', label: 'Developed, Open Space' },
            { color: '#D99282', label: 'Developed, Low Intensity' },
            { color: '#EB0000', label: 'Developed, Medium Intensity' },
            { color: '#AB0000', label: 'Developed, High Intensity' },
            { color: '#B3AC9F', label: 'Barren Land' },
            { color: '#68AB5F', label: 'Deciduous Forest' },
            { color: '#1C5F2C', label: 'Evergreen Forest' },
            { color: '#B5C58F', label: 'Mixed Forest' },
            { color: '#CCB879', label: 'Shrub/Scrub' },
            { color: '#DFDFC2', label: 'Grassland/Herbaceous' },
            { color: '#DCD939', label: 'Pasture/Hay' },
            { color: '#AB6C28', label: 'Cultivated Crops' },
            { color: '#B8D9EB', label: 'Woody Wetlands' },
            { color: '#6C9FB8', label: 'Emergent Herbaceous Wetlands' }
          ]
        };
      case 'environmental-due-diligence-fema':
        return {
          title: 'FEMA Flood Zones',
          items: FLOOD_ZONE_REPORT_LEGEND
        };
      case 'executive-summary':
        return {
          title: 'Site Location',
          items: [
            { color: '#FF8C00', label: 'Project Area', isStroke: true }
          ]
        };
      case 'environmental-due-diligence-conservation':
        return {
          title: 'Conservation Easements',
          items: [
            { color: '#4A90E2', label: 'Conservation Easement' },
            { color: '#FFFF00', label: '2-Mile Buffer Zone', isStroke: true, isDashed: true }
          ]
        };
      case 'hurricanes':
        return {
          title: 'Hurricane Track Categories',
          items: [
            { color: '#bd00ff', label: 'Category 5 (H5)', isStroke: true },
            { color: '#e80cae', label: 'Category 4 (H4)', isStroke: true },
            { color: '#e83b0c', label: 'Category 3 (H3)', isStroke: true },
            { color: '#ff7209', label: 'Category 2 (H2)', isStroke: true },
            { color: '#ffc309', label: 'Category 1 (H1)', isStroke: true },
            { color: '#6cc343', label: 'Tropical Storm (TS)', isStroke: true },
            { color: '#1c54ff', label: 'Tropical Depression (TD)', isStroke: true },
            { color: '#ffffff', label: 'Extratropical (ET)', isStroke: true },
            { color: '#ffffff', label: 'N/A', isStroke: true },
            { color: '#FFFF00', label: 'Analysis Buffer', isStroke: true, isDashed: true }
          ]
        };
      case 'land-ownership-details':
        return {
          title: 'Map Boundaries',
          items: [
            { color: '#FF8C00', label: 'Property Boundaries', isStroke: true },
            { color: '#0066CC', label: 'User-Defined Areas', isStroke: true }
          ]
        };
      case 'site-access':
        return {
          title: 'Project Area',
          items: [
            { color: '#FF8C00', label: 'Project Area', isStroke: true }
          ]
        };
      case 'zoning':
        return {
          title: 'Zoning Classifications',
          items: [
            { color: '#FF0000', label: 'Residential' },
            { color: '#0000FF', label: 'Commercial' },
            { color: '#964B00', label: 'Industrial' },
            { color: '#FFA500', label: 'Mixed Use' },
            { color: '#49CEFB', label: 'Public' },
            { color: '#C2FB6A', label: 'Open Space/Recreational' },
            { color: '#AA49AA', label: 'Special' },
            { color: '#A2A2A2', label: 'Other' }
          ]
        };
      case 'financial-incentives-low-income':
        return {
          title: 'Low-Income Community Analysis',
          items: [
            { color: '#90EE90', label: 'Category 1 Eligibility' },
            { color: '#696969', label: 'Additional Selection Criteria Geographic Option 1 CEJST Energy' },
            { color: '#9370DB', label: 'Additional Selection Criteria Geographic Option 2 Persistent Poverty County' }
          ]
        };
      case 'financial-incentives-energy-community':
        return {
          title: 'Energy Community',
          items: [
            { color: '#99E2C1', label: 'Likely Qualifies' },
            { color: '#F9E39A', label: 'Potentially Qualifies' },
            { color: '#FF0000', label: 'Unlikely to Qualify' }
          ]
        };
      case 'constraint-map-analysis':
        return {
          title: 'Constraint Map Layers',
          items: [
            { color: '#0066CC', label: 'Freshwater Emergent Wetland' },
            { color: '#004C99', label: 'Freshwater Forested/Shrub Wetland' },
            { color: '#99CCFF', label: 'Freshwater Pond' },
            { color: '#006600', label: 'Estuarine and Marine Wetland' },
            { color: '#FF6B6B', label: 'Other Wetland Types' },
            { color: '#87CEEB', label: 'Floodlands' },
            { color: '#FFFFFF', label: 'Roads',isStroke: true  },
            { color: '#FF8C00', label: 'Buildable Areas' },
            { color: '#FF4500', label: 'Transmission Lines', isStroke: true },
            { color: '#FF8C00', label: 'Project Boundary', isStroke: true }
          ]
        };
        case 'electrical-distribution':
          return {
            title: 'Distribution Infrastructure',
            items: [
              { color: '#00FF00', label: 'Hosting Capacity Available' },
              { color: '#FF0000', label: 'No Hosting Capacity' },
              { color: '#FF0000', label: '1-Mile Buffer Zone', isStroke: true, isDashed: true },
            ]
          };
        case 'electrical-transmission':
          return {
            title: 'Transmission Infrastructure',
            items: [
              { color: '#00FF00', label: 'Transmission Lines (within 5 mi)', isStroke: true },
              { color: '#DC143C', label: '5-Mile Buffer Zone', isStroke: true, isDashed: true }
            ]
          };
        case 'electrical-substations':
          return {
            title: 'Electrical Substations',
            items: [
              { color: '#FFD700', label: 'Electrical Substations', isStroke: false },
              { color: '#FF0000', label: '5-Mile Buffer Zone', isStroke: true, isDashed: true },
            ]
          };
         case 'electrical-service-territory':
          return {
            title: 'Service Territories',
            items: [
              { color: '#FF0000', label: 'Service Territory 1' },
              { color: '#00FF00', label: 'Service Territory 2' },
              { color: '#0000FF', label: 'Service Territory 3' },
            ]
          };
        case 'power-plants':
        case 'power-plants-power-plants':
          return {
            title: 'Power Plants',
            items: [
              { color: '#1E90FF', label: 'Power Plant' },
              { icon: '/icon/power plants/wind turbine.png', label: 'Wind Turbine' },
              { color: '#FF0000', label: 'Search Radius', isStroke: true, isDashed: true }
            ]
          };
        case 'gas-pipelines':
        case 'gas-pipelines-gas-pipelines':
          return {
            title: 'Gas Pipelines',
            items: [
              { color: '#1E3A8A', label: 'Interstate', isStroke: true },
              { color: '#3B82F6', label: 'Intrastate', isStroke: true },
              { color: '#FF0000', label: 'Search Radius', isStroke: true, isDashed: true }
            ]
          };
        case 'nearby-water-body':
        case 'nearby-water-body-nearby-water-body':
          return {
            title: 'Water Bodies',
            items: [
              { color: '#0066CC', label: 'Water Body', isFill: true },
              { color: '#004499', label: 'Water Body Outline', isStroke: true },
            ]
          };
        case 'quality-of-life':
        case 'quality-of-life-quality-of-life':
          return {
            title: 'Authority Having Jurisdiction',
            items: [
              { color: '#8E24AA', label: 'AHJ Evaluated (AreaVibes)', isFill: true },
              { color: '#00897B', label: 'AHJ Containing / Nearest to the Site', isFill: true },
            ]
          };
        case 'fiber-optics':
        case 'fiber-optics-fiber-optics':
          return {
            title: 'Fiber Optics',
            items: [
              { color: '#0066CC', label: 'Fiber Optics Location', isCircle: true }
            ]
          };
        case 'existing-datacenters':
        case 'existing-datacenters-existing-datacenters':
          return {
            title: 'Existing Datacenters',
            items: [
              { color: '#9B59B6', label: 'Datacenter' },
              { color: '#9B59B6', label: 'Search Radius', isStroke: true, isDashed: true }
            ]
          };
        case 'battery-sizing':
        case 'battery_sizing':
          return {
            title: 'BESS Layout',
            items: [
              { color: '#2563EB', label: 'Battery Cores' },
              { color: '#9CA3AF', label: 'Roads' },
              { color: '#10B981', label: 'Fence', isStroke: true }
            ]
          };
        case 'faa-notice-criteria':
          return {
            title: 'FAA Notice Criteria',
            items: [
              { color: '#2E7D32', label: 'Screened point - below notice criteria' },
              { color: '#C62828', label: 'Screened point - exceeds notice criteria' },
              { color: '#1565C0', label: 'Airport' },
              { color: '#263238', label: 'Runway', isStroke: true },
              { color: '#FFD700', label: '10 NM Radius', isStroke: true, isDashed: true },
            ],
          };
        case 'fcc':
        case 'fcc-fcc':
          return {
            title: 'FCC Stations',
            items: [
              { color: '#9B59B6', label: 'TV Station' },
              { color: '#42F5B3', label: 'FM Station' },
              { color: '#FFA500', label: 'AM Station' },
              { color: '#FF1493', label: 'ASR Tower' },
              { color: '#FF0000', label: 'Search Radius (2 miles)', isStroke: true, isDashed: true }
            ]
          };
        case 'protected-species-analysis':
          // Generate dynamic legend from species data if available
          if (!speciesData || speciesData.length === 0) {
            return {
              title: 'Protected Species',
              items: [
                { color: '#FF0000', label: '25-Mile Buffer Zone', isStroke: true, isDashed: true }
              ]
            };
          }
          
          // Extract unique species names (same logic as useSectionLayers.ts)
          const uniqueSpecies: any[] = [...new Set(
            speciesData.map((speciesFeature: any) => 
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
          
          // Build legend items: species colors + buffer zone
          const legendItems: { color: string; label: string; isStroke?: boolean; isDashed?: boolean }[] = uniqueSpecies.map((speciesName: string) => ({
            color: speciesColorMap[speciesName],
            label: speciesName
          }));
          
          // Add buffer zone at the end
          legendItems.push({
            color: '#FF0000',
            label: '25-Mile Buffer Zone',
            isStroke: true,
            isDashed: true
          });
          
          return {
            title: 'Protected Species',
            items: legendItems
          };
      default:
        return null;
    }
  };
export const Legend = ({ tabId, speciesData }: { tabId: string; speciesData?: any[] }) => {
    const legendData = getLegendData(tabId, speciesData);
    
    if (!legendData) return null;

    return (
      <div className="bg-muted/50 p-4 rounded-lg">
        <h5 className="font-medium text-sm mb-3">{legendData.title}</h5>
        <div className="space-y-2">
          {legendData.items.map((item: any, index: number) => (
            <div key={index} className="flex items-center gap-2 text-sm">
              {item.icon ? (
                <img src={item.icon} alt="" className="w-4 h-4 object-contain" />
              ) : item.isStroke ? (
                <div 
                  className={`w-6 h-0.5 border-t-2 ${item.isDashed ? 'border-dashed' : ''}`}
                  style={{ borderTopColor: item.color }}
                />
              ) : (
                <div 
                  className="w-4 h-4 border border-gray-400 rounded-sm" 
                  style={{ backgroundColor: item.color }}
                />
              )}
              <span className="text-xs">{item.label}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };