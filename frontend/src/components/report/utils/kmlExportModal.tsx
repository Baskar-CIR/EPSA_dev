import React, { useState, useMemo } from 'react';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Label } from '../../ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '../../ui/dialog';
import { Separator } from '../../ui/separator';
import { Download, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { analyticsService } from '@/services/analytics';
import { buildKmz, kmzFilename, type KmzLegendItem, type KmzLegendSection } from '@/utils/kmzExport';
import { CONSTRAINT_MAP_LEGEND } from '@/components/map/constraintMapLegendItems';

interface SectionData {
  data?: any;
  error?: string;
}

interface KMLExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  sections: Record<string, SectionData>;
  projectName: string;
  aoiFeatures: any[];
  projectType?: "solar" | "bess" | "datacenter";
  isLoadingSections?: boolean;
  loadedCount?: number;
  totalCount?: number;
}

// Helper function to check if a section has GeoJSON data
const hasGeoJSONData = (sectionData: SectionData): boolean => {
  if (!sectionData?.data || sectionData.error) return false;
  
  const data = sectionData.data;
  
  // Check for common GeoJSON structures in different sections
  if (data.geojson?.features) return true;
  if (data.features) return true;
  if (data.constraint_features?.features) return true;
  if (data.service_territories?.features) return true;
  if (data.distribution_1mi?.features) return true;
  if (data.bess_distribution_1mi?.features) return true;
  if (data.transmission_5mi?.features) return true;
  if (data.substations_5mi?.features) return true;
  if (data.powerplants?.features) return true;
  if (data.pipelines?.features) return true;
  if (data.federal_wetlands_analysis?.features) return true;
  if (data.state_wetlands_analysis?.features) return true;
  if (data.fema_analysis?.features) return true;
  if (data.te_species_analysis?.critical_habitats) return true;
  if (data.archaeological_analysis?.site_features) return true;
  if (data.conservation_analysis?.conservation_features) return true;
  if (data.lowIncome?.features) return true;
  if (data.energyCommunity?.features) return true;
  
  // Check for topography data structure
  if (data.lt10?.features || data.gt10to15?.features || data.gt15?.features) return true;
  
  // Check for zoning data structure
  if (data.zoning?.features) return true;
  
  // Check for BESS layout data
  if (data.layout_geojson?.features) return true;
  
  return false;
};

// Helper function to get proper section display names
const getSectionDisplayName = (sectionId: string): string => {
  const sectionNames: Record<string, string> = {
    'battery_sizing': 'BESS Layout',
    'constraint_map_analysis': 'Constraint Map Analysis',
    'electrical': 'Electrical Infrastructure',
    'power_plants': 'Power Plants',
    'gas_pipelines': 'Nearby Gas Pipelines',
    'environmental_due_diligence': 'Environmental Due Diligence',
    'soil_survey': 'Soil Survey',
    'financial_incentives': 'Financial Incentives',
    'topography': 'Topography',
    'zoning': 'Zoning'
  };
  
  return sectionNames[sectionId] || sectionId.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
};

// Helper function to get section order (same as report layout)
const getSectionOrder = (sectionId: string): number => {
  const sectionOrder: Record<string, number> = {
    'battery_sizing': 0,
    'constraint_map_analysis': 1,
    'electrical': 3,
    'gas_pipelines': 3.5,
    'power_plants': 2,
    'environmental_due_diligence': 4,
    'soil_survey': 6,
    'topography': 5,
    'zoning': 7,
    'financial_incentives': 8
  };
  
  return sectionOrder[sectionId] || 999; // Unknown sections go to the end
};

// Helper function to extract GeoJSON features from section data
const extractGeoJSONFeatures = (sectionData: SectionData, sectionId: string): any[] => {
  if (!sectionData?.data) return [];
  
  const data = sectionData.data;
  let features: any[] = [];
  
  switch (sectionId) {
    case 'battery_sizing': {
      const layoutFeatures: any[] = data.layout_geojson?.features || [];
      const bessColorMap: Record<string, { fillColor: string; strokeColor: string; fillOpacity: number; strokeWidth: number; constraintType: string }> = {
        'core':              { fillColor: '#2563EB', strokeColor: '#1E40AF', fillOpacity: 0.6, strokeWidth: 1.5, constraintType: 'Battery Cores' },
        'roads':             { fillColor: '#6B7280', strokeColor: '#6B7280', fillOpacity: 0.4, strokeWidth: 1,   constraintType: 'Access Roads' },
        'fence':             { fillColor: '#10B981', strokeColor: '#10B981', fillOpacity: 0.0, strokeWidth: 2,   constraintType: 'Fence Line' },
        'pcs':               { fillColor: '#F97316', strokeColor: '#EA580C', fillOpacity: 0.6, strokeWidth: 1.5, constraintType: 'Power Conversion Systems' },
        'transformer':       { fillColor: '#EAB308', strokeColor: '#CA8A04', fillOpacity: 0.6, strokeWidth: 1.5, constraintType: 'Transformers' },
        'switchgear':        { fillColor: '#A855F7', strokeColor: '#9333EA', fillOpacity: 0.6, strokeWidth: 1.5, constraintType: 'Switchgear' },
        'control_building':  { fillColor: '#14B8A6', strokeColor: '#0D9488', fillOpacity: 0.6, strokeWidth: 1.5, constraintType: 'Control Building' },
        'containment_basin': { fillColor: '#38BDF8', strokeColor: '#0284C7', fillOpacity: 0.3, strokeWidth: 2,   constraintType: 'Containment Basin' },
      };

      const bessMeta: Record<string, any> = {};
      if (data.manufacturer) bessMeta['Manufacturer'] = data.manufacturer;
      if (data.model) bessMeta['Model'] = data.model;
      if (data.configuration) bessMeta['Configuration'] = data.configuration;
      if (data.energy_requirement_mw) bessMeta['Energy Requirement (MW)'] = data.energy_requirement_mw;
      if (data.energy_backup_mwh) bessMeta['Energy Backup (MWh)'] = data.energy_backup_mwh;
      if (data.energy_per_container_mwh) bessMeta['Energy Per Container (MWh)'] = data.energy_per_container_mwh;
      if (data.num_containers) bessMeta['Container Count'] = data.num_containers;
      if (data.layout) bessMeta['Layout (Rows x Cols)'] = `${data.layout.rows} x ${data.layout.cols}`;

      const getBessFeatureName = (f: any): string => {
        const props = f.properties || {};
        const fType = props.type;
        if (fType === 'core') return `Core ${props.row}-${props.col} (Unit ${props.unit_index})`;
        if (fType === 'roads') return 'Fire Access Roads';
        if (fType === 'fence') return 'Fence Line';
        if (fType === 'label') return props.text || 'Label';
        return props.label || props.equipment_type || bessColorMap[fType]?.constraintType || fType;
      };

      features = layoutFeatures
        .map((f: any) => {
          const featureType = f.properties?.type || 'unknown';

          if (featureType === 'label') {
            return {
              ...f,
              properties: {
                ...f.properties,
                ...bessMeta,
                constraintType: 'Labels',
                bessName: getBessFeatureName(f),
              }
            };
          }

          const style = bessColorMap[featureType];
          if (!style) return null;
          return {
            ...f,
            properties: {
              ...f.properties,
              ...bessMeta,
              constraintType: style.constraintType,
              fillColor: style.fillColor,
              strokeColor: style.strokeColor,
              fillOpacity: style.fillOpacity,
              strokeWidth: style.strokeWidth,
              bessName: getBessFeatureName(f),
            }
          };
        })
        .filter(Boolean);
      break;
    }
    case 'constraint_map_analysis':
      if (data.geojson?.features) {
        // Paint each constraint type in its on-map legend color (e.g. one
        // Federal Wetlands blue rather than a color per wetland type). Areas
        // keep their own outline color; line types are drawn by stroke alone.
        features = data.geojson.features.map((f: any) => {
          const legend = CONSTRAINT_MAP_LEGEND[f.properties?.constraintType];
          if (!legend) return f;
          const stroke = legend.isStroke ? { strokeColor: legend.color } : {};
          return {
            ...f,
            properties: { ...f.properties, fillColor: legend.color, ...stroke, legendLabel: legend.label }
          };
        });
      }
      break;
         case 'electrical':
       // Combine all electrical infrastructure features
       if (data.service_territories?.features) {
         // Create color mapping for service territories (same as in useSectionLayers.ts)
         const territoryNames: string[] = [...new Set(data.service_territories.features.map((f: any) => f.properties?.service_territory_name || 'Unknown'))] as string[];
         const simpleColors = ['#FF0000', '#00FF00', '#0000FF']; // Red, Green, Blue
         
         const territoryColors: { [key: string]: string } = {};
         territoryNames.forEach((name: string, index: number) => {
           territoryColors[name] = simpleColors[index % simpleColors.length];
         });

         features.push(...data.service_territories.features.map((f: any) => {
           const territoryName = f.properties?.service_territory_name || 'Unknown';
           const territoryColor = territoryColors[territoryName];
           
           return {
             ...f,
             properties: { 
               ...f.properties, 
               constraintType: 'Service Territory',
               strokeColor: territoryColor,
               fillColor: territoryColor,
               strokeWidth: 2,
               fillOpacity: 0.3
             }
           };
         }));
       }
             if (data.bess_distribution_1mi?.features) {
         features.push(...data.bess_distribution_1mi.features.map((f: any) => {
           const category = String(f.properties?.category || '').toLowerCase();
           const bessColor = '#7C3AED';
           return {
             ...f,
             properties: {
               ...f.properties,
               constraintType: 'BESS Distribution Line',
               strokeColor: bessColor,
               fillColor: bessColor,
               strokeWidth: 3,
               fillOpacity: 0.5
             }
           };
         }));
       }
             if (data.distribution_1mi?.features) {
         features.push(...data.distribution_1mi.features.map((f: any) => {
           // Distribution lines - color by hosting capacity (same as map)
           const hostingCapacity = f.properties?.hosting_capacity_kw || 0;
           const hasCapacity = hostingCapacity > 0;
           const distributionColor = hasCapacity ? '#00FF00' : '#FF0000'; // Green if capacity > 0, Red if no capacity
           
           return {
             ...f,
             properties: { 
               ...f.properties, 
               constraintType: 'Distribution Line',
               strokeColor: distributionColor,
               fillColor: distributionColor,
               strokeWidth: 3,
               fillOpacity: 0.5
             }
           };
         }));
       }
       if (data.transmission_5mi?.features) {
         features.push(...data.transmission_5mi.features.map((f: any) => ({
           ...f,
           properties: { 
             ...f.properties, 
             constraintType: 'Transmission Line',
             strokeColor: '#00FF00',  // Green color for transmission lines (same as map)
             fillColor: '#00FF00',
             strokeWidth: 3,
             fillOpacity: 0
           }
         })));
       }
       if (data.substations_5mi?.features) {
         features.push(...data.substations_5mi.features.map((f: any) => ({
           ...f,
           properties: { 
             ...f.properties, 
             constraintType: 'Substation',
             strokeColor: '#000000',  // Black stroke for substations (same as map)
             fillColor: '#FFD700',    // Gold color for substations (same as map)
             strokeWidth: 2,
             fillOpacity: 0.9
           }
         })));
       }
      break;
    case 'power_plants':
      if (data.powerplants?.features) {
        features = data.powerplants.features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Power Plant' }
        }));
      }
      break;
    case 'gas_pipelines':
      // Same colors as the report map: Interstate dark blue, Intrastate light blue.
      if (data.pipelines?.features) {
        features = data.pipelines.features.map((f: any) => {
          const pipeType = String(f.properties?.typepipe || '').toLowerCase();
          const [constraintType, color] =
            pipeType === 'interstate' ? ['Interstate Pipeline', '#1E3A8A']
            : pipeType === 'intrastate' ? ['Intrastate Pipeline', '#3B82F6']
            : ['Gas Pipeline', '#808080'];
          return {
            ...f,
            properties: { ...f.properties, constraintType, strokeColor: color, fillColor: color, strokeWidth: 3, fillOpacity: 0 }
          };
        });
      }
      break;
    case 'environmental_due_diligence':
      // Combine all environmental features
      if (data.federal_wetlands_analysis?.features) {
        features.push(...data.federal_wetlands_analysis.features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Federal Wetlands' }
        })));
      }
      if (data.state_wetlands_analysis?.features) {
        features.push(...data.state_wetlands_analysis.features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'State Wetlands' }
        })));
      }
      if (data.fema_analysis?.features) {
        features.push(...data.fema_analysis.features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'FEMA Flood Zone' }
        })));
      }
      if (data.te_species_analysis?.critical_habitats) {
        features.push(...data.te_species_analysis.critical_habitats.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Critical Habitat' }
        })));
      }
      if (data.archaeological_analysis?.site_features) {
        features.push(...data.archaeological_analysis.site_features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Archaeological Site' }
        })));
      }
      if (data.conservation_analysis?.conservation_features) {
        features.push(...data.conservation_analysis.conservation_features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Conservation Area' }
        })));
      }
      break;
         case 'soil_survey':
       if (data.geojson?.features) {
         features = data.geojson.features.map((f: any) => ({
           ...f,
           properties: { 
             ...f.properties, 
             constraintType: 'Soil Survey',
             strokeColor: '#FFA500',  // Orange color from map layers
             strokeWidth: 2,          // Line width from map layers
             fillOpacity: 0.0         // No fill - transparent
           }
         }));
       }
       break;
    case 'financial_incentives':
      // Combine financial incentive features
      if (data.lowIncome?.features) {
        features.push(...data.lowIncome.features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Low Income Community' }
        })));
      }
      if (data.energyCommunity?.features) {
        features.push(...data.energyCommunity.features.map((f: any) => ({
          ...f,
          properties: { ...f.properties, constraintType: 'Energy Community' }
        })));
             }
       break;
     case 'topography':
       // Process topography data with slope categories (same as sectionConfigs.ts)
       const processTopographyFeatures = (features: any[], slopeType: string) => {
         return features.map((feature: any) => ({
           type: "Feature",
           geometry: feature.geometry,
           properties: {
             ...feature.properties,
             slopeType,
             constraintType: 'Topography'
           }
         }));
       };

       const allTopographyFeatures = [
         ...processTopographyFeatures(data.lt10?.features || [], "lt10"),
         ...processTopographyFeatures(data.gt10to15?.features || [], "gt10to15"),
         ...processTopographyFeatures(data.gt15?.features || [], "gt15")
       ];

       // Add styling based on slope type (same colors as sectionConfigs.ts)
       features = allTopographyFeatures.map((f: any) => {
         let fillColor = '#808080'; // Default gray
         switch (f.properties.slopeType) {
           case 'lt10':
             fillColor = '#32CD32'; // Light green for slopes < 10%
             break;
           case 'gt10to15':
             fillColor = '#FFD700'; // Yellow for slopes 10-15%
             break;
           case 'gt15':
             fillColor = '#FF0000'; // Red-orange for slopes > 15%
             break;
         }
         
         return {
           ...f,
           properties: {
             ...f.properties,
             fillColor,
             strokeColor: fillColor,
             strokeWidth: 1,
             fillOpacity: 0.7
           }
         };
       });
       break;
     case 'zoning':
       if (data.geojson?.features) {
         // Process zoning data exactly like in sectionConfigs.ts
         features = data.geojson.features.map((feature: any) => ({
           type: "Feature",
           geometry: feature.geometry,
           properties: {
             ...feature.properties,
             constraintType: 'Zoning',
             strokeColor: feature.properties.color || "#A2A2A2",  // Use actual zone color
             fillColor: feature.properties.color || "#A2A2A2",    // Use actual zone color
             strokeWidth: 2,
             fillOpacity: 1
           }
         }));
       }
       break;
     default:
       if (data.geojson?.features) {
         features = data.geojson.features;
       } else if (data.features) {
         features = data.features;
       }
   }
  
  return features;
};

// Helper function to convert hex color to KML color format (AABBGGRR)
const hexToKMLColor = (hex: string, opacity: number = 1.0): string => {
  const hexColor = hex.replace('#', '');
  const r = parseInt(hexColor.substr(0, 2), 16);
  const g = parseInt(hexColor.substr(2, 2), 16);
  const b = parseInt(hexColor.substr(4, 2), 16);
  const a = Math.round(opacity * 255);
  return `${a.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${r.toString(16).padStart(2, '0')}`;
};

// Style a feature is exported with: GeoJSON style properties, else defaults.
// The KMZ legend is built from this too, so it always matches the polygons.
const resolveFeatureStyle = (properties: any) => {
  const strokeColor: string = properties.strokeColor || properties.color || '#FF0000';
  const fillColor: string = properties.fillColor || properties.color || '#FF0000';
  const strokeWidth = properties.strokeWidth || 2;
  // Special handling for soil survey - ensure transparent fill
  const fillOpacity = properties.constraintType === 'Soil Survey' ? 0.0 : (properties.fillOpacity ?? 0.5);
  return { strokeColor, fillColor, strokeWidth, fillOpacity, shouldFill: fillOpacity > 0 };
};

const TOPOGRAPHY_LABELS: Record<string, string> = {
  lt10: 'Slope < 10 %',
  gt10to15: 'Slope 10–15 %',
  gt15: 'Slope > 15 %',
};

// Legend label for a feature; types colored per feature get a qualifier.
const getLegendLabel = (properties: any): string => {
  const constraintType = properties.constraintType || 'Unknown';
  if (properties.legendLabel) return properties.legendLabel;
  switch (constraintType) {
    case 'Topography':
      return TOPOGRAPHY_LABELS[properties.slopeType] || constraintType;
    case 'Zoning':
      return properties.zone_type || properties.zone_name || constraintType;
    case 'Service Territory':
      return properties.service_territory_name || constraintType;
    case 'Distribution Line':
      return (properties.hosting_capacity_kw || 0) > 0
        ? 'Distribution Line (hosting capacity)'
        : 'Distribution Line (no hosting capacity)';
    default:
      return constraintType;
  }
};

// One legend section per exported report section, one entry per distinct
// label/color. Points are skipped: Google Earth draws them as pushpins.
const buildLegendSections = (selectedSections: Record<string, any[]>, aoiFeatures: any[]): KmzLegendSection[] => {
  const legend: KmzLegendSection[] = [];
  if (aoiFeatures?.some((f) => f.geometry)) {
    legend.push({ title: 'Project', items: [{ label: 'Project Boundary', color: '#2563EB', isStroke: true }] });
  }
  Object.entries(selectedSections).forEach(([sectionId, features]) => {
    const items = new Map<string, KmzLegendItem>();
    features.forEach((feature) => {
      const geometryType = feature.geometry?.type;
      if (!geometryType || geometryType === 'Point' || geometryType === 'MultiPoint') return;
      const properties = feature.properties || {};
      const style = resolveFeatureStyle(properties);
      const isStroke = geometryType.includes('LineString') || !style.shouldFill;
      const color = isStroke ? style.strokeColor : style.fillColor;
      const label = getLegendLabel(properties);
      const key = `${label}|${color}|${isStroke}`;
      if (!items.has(key)) items.set(key, { label, color, isStroke });
    });
    legend.push({ title: getSectionDisplayName(sectionId), items: [...items.values()] });
  });
  return legend;
};

// Helper function to convert geometry to KML format
const geometryToKML = (geometry: any): string => {
  if (!geometry) return '';
  
  switch (geometry.type) {
    case 'Point':
      return `<Point><coordinates>${geometry.coordinates[0]},${geometry.coordinates[1]}</coordinates></Point>`;
    case 'LineString':
      const lineCoords = geometry.coordinates.map((coord: number[]) => `${coord[0]},${coord[1]}`).join(' ');
      return `<LineString><coordinates>${lineCoords}</coordinates></LineString>`;
    case 'MultiLineString':
      const multiLineParts = geometry.coordinates.map((lineString: number[][]) => {
        const coords = lineString.map((coord: number[]) => `${coord[0]},${coord[1]}`).join(' ');
        return `<LineString><coordinates>${coords}</coordinates></LineString>`;
      }).join('');
      return `<MultiGeometry>${multiLineParts}</MultiGeometry>`;
    case 'Polygon': {
      const outerCoords = geometry.coordinates[0].map((coord: number[]) => `${coord[0]},${coord[1]}`).join(' ');
      let polyKml = `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outerCoords}</coordinates></LinearRing></outerBoundaryIs>`;
      for (let i = 1; i < geometry.coordinates.length; i++) {
        const innerCoords = geometry.coordinates[i].map((coord: number[]) => `${coord[0]},${coord[1]}`).join(' ');
        polyKml += `<innerBoundaryIs><LinearRing><coordinates>${innerCoords}</coordinates></LinearRing></innerBoundaryIs>`;
      }
      polyKml += `</Polygon>`;
      return polyKml;
    }
    case 'MultiPolygon': {
      const multiPolyParts = geometry.coordinates.map((polygon: number[][][]) => {
        const outerRing = polygon[0].map((coord: number[]) => `${coord[0]},${coord[1]}`).join(' ');
        let partKml = `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outerRing}</coordinates></LinearRing></outerBoundaryIs>`;
        for (let i = 1; i < polygon.length; i++) {
          const innerRing = polygon[i].map((coord: number[]) => `${coord[0]},${coord[1]}`).join(' ');
          partKml += `<innerBoundaryIs><LinearRing><coordinates>${innerRing}</coordinates></LinearRing></innerBoundaryIs>`;
        }
        partKml += `</Polygon>`;
        return partKml;
      }).join('');
      return `<MultiGeometry>${multiPolyParts}</MultiGeometry>`;
    }
    default:
      return '';
  }
};

// Helper function to create HTML table for feature properties
const createPropertiesTable = (properties: any): string => {
  if (!properties) return '<table><tr><td>No properties available</td></tr></table>';
  
  const excludeKeys = new Set(['selected', 'visible', 'fillColor', 'fillOpacity', 'strokeColor', 'strokeWidth', 'strokeOpacity', 'color', 'isBuffer', 'bounds', 'bessName', 'legendLabel']);
  const rows = Object.entries(properties)
    .filter(([key]) => !excludeKeys.has(key))
    .map(([key, value]) => {
      const safeKey = String(key).replace(/_/g, ' ');
      const safeVal = value === null || value === undefined || value === '' ? '-' : String(value);
      return `<tr><td><strong>${safeKey}:</strong></td><td>${safeVal}</td></tr>`;
    })
    .join('');
  
  return `<table style="border-collapse: collapse; width: 100%; font-family: Arial, sans-serif; font-size: 12px;">
    <tbody>${rows || '<tr><td>No attributes</td></tr>'}</tbody>
  </table>`;
};

// Helper function to generate KML content
const generateKML = (selectedSections: Record<string, any[]>, projectName: string, aoiFeatures: any[]): string => {
  const kmlHeader = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${projectName} - EPSA Report Data</name>
  <description>Exported from EPSA Report</description>`;

  const kmlFooter = `
</Document>
</kml>`;

  let kmlContent = '';
  
     // Add project boundary if available
   if (aoiFeatures && aoiFeatures.length > 0) {
     kmlContent += `
   <Folder>
     <name>Project Boundary</name>
     <description>Project Area</description>`;
    
    aoiFeatures.forEach((feature, index) => {
      if (feature.geometry) {
        const geometryKML = geometryToKML(feature.geometry);
        if (geometryKML) {
                   kmlContent += `
     <Placemark>
       <name>Project Boundary ${index + 1}</name>
       <description><![CDATA[${createPropertiesTable(feature.properties)}]]></description>
      <Style>
        <LineStyle>
          <color>FFEB6325</color>
          <width>4</width>
        </LineStyle>
        <PolyStyle>
          <color>00EB6325</color>
          <fill>0</fill>
          <outline>1</outline>
        </PolyStyle>
      </Style>
      ${geometryKML}
    </Placemark>`;
        }
      }
    });
    
    kmlContent += `
  </Folder>`;
  }

  // Add section data
  Object.entries(selectedSections).forEach(([sectionId, features]) => {
    if (features.length === 0) return;
    
         const sectionName = getSectionDisplayName(sectionId);
     kmlContent += `
   <Folder>
     <name>${sectionName}</name>
     <description>${sectionName} data from EPSA report</description>`;
    
    // Group features by constraint type if available
    const groupedFeatures = features.reduce((acc: Record<string, any[]>, feature: any) => {
      const constraintType = feature.properties?.constraintType || 'Unknown';
      if (!acc[constraintType]) acc[constraintType] = [];
      acc[constraintType].push(feature);
      return acc;
    }, {});
    
              Object.entries(groupedFeatures).forEach(([constraintType, typeFeatures]) => {
       kmlContent += `
     <Folder>
       <name>${constraintType}</name>
       <description>${constraintType} features</description>`;
       
               typeFeatures.forEach((feature, index) => {
          if (feature.geometry) {
            const geometryKML = geometryToKML(feature.geometry);
            if (geometryKML) {
             const properties = feature.properties || {};
             const { strokeColor, fillColor, strokeWidth, fillOpacity, shouldFill } = resolveFeatureStyle(properties);

             // Convert hex colors to KML format (AABBGGRR)
             const strokeColorKML = hexToKMLColor(strokeColor, 1.0);

             // Only generate fill color if we actually want to fill
             const polyStyleColor = shouldFill ? hexToKMLColor(fillColor, fillOpacity) : '00000000';
             
             const placemarkName = properties.bessName || `${constraintType} ${index + 1}`;
             kmlContent += `
       <Placemark>
         <name>${placemarkName}</name>
         <description><![CDATA[${createPropertiesTable(feature.properties)}]]></description>
         <Style>
           <LineStyle>
             <color>${strokeColorKML}</color>
             <width>${strokeWidth}</width>
           </LineStyle>
           <PolyStyle>
             <color>${polyStyleColor}</color>
             <fill>${shouldFill ? 1 : 0}</fill>
             <outline>1</outline>
           </PolyStyle>
         </Style>
         ${geometryKML}
       </Placemark>`;
           }
         }
       });
      
      kmlContent += `
    </Folder>`;
    });
    
    kmlContent += `
  </Folder>`;
  });
  
  return kmlHeader + kmlContent + kmlFooter;
};

export const KMLExportModal: React.FC<KMLExportModalProps> = ({
  isOpen,
  onClose,
  sections,
  projectName,
  aoiFeatures,
  projectType,
  isLoadingSections = false,
  loadedCount = 0,
  totalCount = 0,
}) => {
  const [selectedSections, setSelectedSections] = useState<Set<string>>(new Set());
  const [isExporting, setIsExporting] = useState(false);

  // Get sections that have GeoJSON data
  const availableSections = useMemo(() => {
    return Object.entries(sections)
      .filter(([sectionId, sectionData]) => {
        if (sectionId === 'battery_sizing' && projectType !== 'bess') return false;
        return hasGeoJSONData(sectionData);
      })
      .map(([sectionId, sectionData]) => ({
        id: sectionId,
        name: getSectionDisplayName(sectionId),
        featureCount: extractGeoJSONFeatures(sectionData, sectionId).length
      }))
      .sort((a, b) => getSectionOrder(a.id) - getSectionOrder(b.id));
  }, [sections, projectType]);

  const handleSectionToggle = (sectionId: string) => {
    setSelectedSections(prev => {
      const newSet = new Set(prev);
      if (newSet.has(sectionId)) {
        newSet.delete(sectionId);
      } else {
        newSet.add(sectionId);
      }
      return newSet;
    });
  };



  const toggleAll = () => {
    if (selectedSections.size === availableSections.length) {
      setSelectedSections(new Set());
    } else {
      setSelectedSections(new Set(availableSections.map(s => s.id)));
    }
  };

  const handleExport = async () => {
    if (selectedSections.size === 0) {
      toast.error('Please select at least one section to export.');
      return;
    }

    setIsExporting(true);

        try {
      // Extract GeoJSON features from selected sections
      const sectionFeatures: Record<string, any[]> = {};
      selectedSections.forEach(sectionId => {
        const sectionData = sections[sectionId];
        if (sectionData) {
          sectionFeatures[sectionId] = extractGeoJSONFeatures(sectionData, sectionId);
        }
      });

      // Generate KML content and package it with the logos and legend
      const kmlContent = generateKML(sectionFeatures, projectName, aoiFeatures);
      const blob = await buildKmz(kmlContent, buildLegendSections(sectionFeatures, aoiFeatures));

      // Download file
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = kmzFilename(projectName);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      toast.success('KMZ file exported successfully!');
      
      // Track export event
      analyticsService.trackEvent('report_kml_exported', {
        project_name: projectName,
        sections_exported: Array.from(selectedSections),
        total_features: Object.values(sectionFeatures).flat().length,
        format: 'kmz'
      });

      onClose();
    } catch (error) {
      console.error('Error exporting KMZ:', error);
      toast.error('Failed to export KMZ file. Please try again.');
      
      analyticsService.trackError('report_kml_export_failed', error instanceof Error ? error.message : 'Unknown error', {
        project_name: projectName,
        sections_exported: Array.from(selectedSections)
      });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Export KMZ</DialogTitle>
        </DialogHeader>
        
        <div className="space-y-4">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="select-all"
              checked={selectedSections.size === availableSections.length && availableSections.length > 0}
              onCheckedChange={toggleAll}
            />
            <Label htmlFor="select-all" className="font-medium">
              Select All Available Sections ({availableSections.length})
            </Label>
          </div>

          <Separator />

          {isLoadingSections ? (
            <div className="text-center py-8 text-muted-foreground">
              <div className="w-8 h-8 mx-auto mb-4 animate-spin">
                <svg className="w-8 h-8" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
              </div>
              <p>Loading section data...</p>
              <p className="text-sm">{loadedCount} / {totalCount} sections loaded</p>
            </div>
          ) : availableSections.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <FileText className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>No sections with GeoJSON data available.</p>
              <p className="text-sm">Generate a report first to see available data.</p>
            </div>
          ) : (
            <div className="space-y-3 max-h-60 overflow-y-auto">
              {availableSections.map(section => (
                <div key={section.id} className="flex items-center space-x-2">
                  <Checkbox
                    id={section.id}
                    checked={selectedSections.has(section.id)}
                    onCheckedChange={() => handleSectionToggle(section.id)}
                  />
                  <Label htmlFor={section.id} className="text-sm flex-1 cursor-pointer">
                    <div className="flex justify-between items-center">
                      <span>{section.name}</span>
                      <span className="text-xs text-muted-foreground">&nbsp;&nbsp;
                        {section.featureCount} features
                      </span>
                    </div>
                  </Label>
                </div>
              ))}
            </div>
          )}
        </div>
        
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isExporting}>
            Cancel
          </Button>
          <Button 
            onClick={handleExport} 
            disabled={isExporting || selectedSections.size === 0}
            className="flex items-center gap-2"
          >
            {isExporting ? (
              <>
                <div className="w-4 h-4 animate-spin mr-2">
                  <svg className="w-4 h-4" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                </div>
                Exporting...
              </>
            ) : (
              <>
                <Download className="h-4 w-4" />
                Export KMZ ({selectedSections.size} sections)
              </>
            )}
          </Button>
        </DialogFooter>
        <DialogDescription className="sr-only">
          Select sections with GeoJSON data to export as a KMZ file for Google Earth
        </DialogDescription>
      </DialogContent>
    </Dialog>
  );
};
