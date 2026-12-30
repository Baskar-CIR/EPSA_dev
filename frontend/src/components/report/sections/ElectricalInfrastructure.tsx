import React, { useState, useEffect } from 'react';
import { ShimmerEffect } from '../components/shimmer';
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Legend } from '../components/Legend';
import { InterconnectionProcedures } from '../components/InterconnectionProcedures';
import { useReportStore } from '../../../stores/reportStore';
import { useTabContext } from '../contexts/TabContext';
import { ElectricalInfrastructureApiData } from '../types/reportSectionTypes';


// Define types for the feature properties
interface ServiceTerritoryProperties {
  service_territory_name: string;
  type?: string;
  regulated?: string;
  coverage_percent?: number;
  customers?: number;
  summer_peak?: number;
  winter_peak?: number;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  website?: string;
}

interface DistributionLineProperties {
  [key: string]: any;
}

interface TransmissionLineProperties {
  id: string;
  type: string;
  voltage: number;
  volt_class: string;
  status: string;
  owner: string;
  sub_1: string;
  sub_2: string;
}

interface SubstationProperties {
  name?: string;
  substation?: string;
  substation_type?: string;
  frequency?: number | string;
  freq?: number | string;
  freq_hz?: number | string;
  operator?: string;
  max_volt?: number | string;
  min_volt?: number | string;
  // Legacy/compatibility fields
  type?: string;
  status?: string;
  city?: string;
  naics_code?: string;
  naics_desc?: string;
}

interface Feature<T> {
  properties: T | null;
}

export const ElectricalInfrastructure: React.FC = () => {
  const sections = useReportStore((state) => state.reportData.sections);
  const screenshots = useReportStore((state) => state.reportData.screenshots) as Record<string, string>;
  
  // Get electrical infrastructure data from store
  const sectionData = sections['electrical'];
  const electricalInfraData = sectionData?.data as ElectricalInfrastructureApiData;
  console.log('electricalInfraData', electricalInfraData);

  const [selectedInfraTab, setSelectedInfraTab] = useState<string>('service-territory');
  const { setCurrentTab } = useTabContext();

  const handleTabChange = (tab: string) => {
    console.log("Tab changed to:", tab);
    setSelectedInfraTab(tab);
    setCurrentTab(tab); // Update the global tab context
  };

  // Set default tab when component mounts
  useEffect(() => {
    setCurrentTab('service-territory');
  }, [setCurrentTab]);

  // Debug: Log distribution line data structure
  useEffect(() => {
    if (!electricalInfraData?.distribution_1mi?.features) return;
    console.log('Distribution Lines Data:', {
      totalFeatures: electricalInfraData.distribution_1mi.features.length,
      firstFeature: electricalInfraData.distribution_1mi.features[0],
      firstFeatureProperties: electricalInfraData.distribution_1mi.features[0]?.properties,
      propertyKeys: Object.keys(electricalInfraData.distribution_1mi.features[0]?.properties || {})
    });
  }, [electricalInfraData]);

  if (!electricalInfraData) {
    return <ShimmerEffect />;
  }

  

  return (
    <>
      <Tabs
        value={selectedInfraTab}
        onValueChange={(val: string) => {
          const tab = val as 'service-territory'| 'electricity-price'| 'interconnection'| 'distribution' | 'interconnection-procedure' | 'transmission' | 'substations';
          console.log("Tab value changed to:", tab);
          setSelectedInfraTab(tab);
          handleTabChange(tab);
        }}
        className="space-y-4"
      >
        <div className="bg-muted p-2 rounded-lg">
  <TabsList className="grid w-full grid-cols-7 items-stretch gap-1">
    <TabsTrigger
      value="service-territory"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs transform -translate-y-1 leading-tight"
    >
      Service Territory
    </TabsTrigger>

    <TabsTrigger
      value="electricity-price"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs transform -translate-y-1 whitespace-pre-line leading-tight"
    >
      {"Average\nElectricity Price"}
    </TabsTrigger>

    <TabsTrigger
      value="interconnection"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs whitespace-pre-line transform -translate-y-1 leading-tight"
    >
      {"Interconnection\nQueue"}
    </TabsTrigger>

    <TabsTrigger
      value="distribution"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs transform -translate-y-1 whitespace-pre-line leading-tight"
    >
      {"Distribution\nLines"}
    </TabsTrigger>

    <TabsTrigger
      value="interconnection-procedure"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs transform -translate-y-1 whitespace-pre-line leading-tight"
    >
      {"IC\nProcedure"}
    </TabsTrigger>

    <TabsTrigger
      value="transmission"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs transform -translate-y-1 whitespace-pre-line leading-tight"
    >
      {"Transmission\nLines"}
    </TabsTrigger>

    <TabsTrigger
      value="substations"
      className="!grid !h-full !p-0 place-items-center px-2 py-2 text-center text-xs transform -translate-y-1 leading-tight"
    >
      Substations
    </TabsTrigger>
  </TabsList>
</div>




      
        <TabsContent value="service-territory">
          <div className="space-y-4">
            {/* 1) Static summary placeholder */}
            <div className="bg-muted p-4 rounded-lg">
              <p className="text-sm leading-relaxed text-foreground">
              This overview explains exactly which electric utilities cover the project site and how much of the land each one serves. It highlights the dominant utility, notes any areas where service territories overlap, and briefly discusses how a split-service situation could affect interconnection timelines, permitting, and tariff selection.
              </p>
            </div>

            {/* 2) Map screenshot + legend */}
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <h4 className="font-semibold">Service Territory Map</h4>

              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  {screenshots[selectedInfraTab] ? (
                    <img
                      src={screenshots[selectedInfraTab]}
                      alt="Service Territory Map"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-sm text-muted-foreground">No map available</div>
                  )}
                </div>
              </div>
                
              <Legend tabId="electrical-service-territory" />
                
              {/* 3) Service Territory detail table */}
              <div className="space-y-4">
                <h5 className="font-semibold text-lg">Intersecting Service Territories</h5>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm table-auto border-collapse ">
                    <thead>
                      <tr className="bg-muted/50">
                        <th className="p-2 text-left">Service Territory Name</th>
                        <th className="p-2 text-left">Type</th>
                        <th className="p-2 text-left">Regulated</th>
                        <th className="p-2 text-right">Coverage %</th>
                        <th className="p-2 text-right">Customers</th>
                        <th className="p-2 text-right">Summer Peak (MW)</th>
                        <th className="p-2 text-right">Winter Peak (MW)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(electricalInfraData.service_territories?.features || [])
                        .slice(0, 3) // Limit to top 3
                        .filter((f: Feature<ServiceTerritoryProperties>) => f.properties != null)
                        .map((f: Feature<ServiceTerritoryProperties>, i: number) => {
                          const p = f.properties!;
                          const colors = ['#FF0000', '#00FF00', '#0000FF']; // R, G, B
                          return (
                            <tr key={i} className="border-t">
                              <td className="p-2 font-medium">
                                <span style={{ color: colors[i] }}>{p.service_territory_name}</span>
                              </td>
                              <td className="p-2">{p.type ?? '—'}</td>
                              <td className="p-2">{p.regulated ?? '—'}</td>
                              <td className="p-2 text-right">
                                {p.coverage_percent != null && typeof p.coverage_percent === 'number' ? `${p.coverage_percent.toFixed(1)}%` : '—'}
                              </td>
                              <td className="p-2 text-right">
                                {p.customers != null && typeof p.customers === 'number' ? p.customers.toLocaleString() : '—'}
                              </td>
                              <td className="p-2 text-right">
                                {p.summer_peak != null && typeof p.summer_peak === 'number' ? p.summer_peak.toFixed(1) : '—'}
                              </td>
                              <td className="p-2 text-right">
                                {p.winter_peak != null && typeof p.winter_peak === 'number' ? p.winter_peak.toFixed(1) : '—'}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                  {(electricalInfraData.service_territories?.features || []).length === 0 && (
                    <div className="text-center py-4 text-muted-foreground">
                      No service territories found intersecting with the project area
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="electricity-price" className="space-y-4">
          {(() => {
            const priceData = electricalInfraData.electricity_price_data;
            
            if (!priceData || !priceData.state_data || !priceData.usa_data) {
              return (
                <div className="bg-muted p-4 rounded-lg">
                  <p className="text-sm text-muted-foreground">No electricity price data available.</p>
                </div>
              );
            }

            // Helper function to normalize sector names (case-insensitive)
            const normalizeSectorName = (name: string): string => {
              return name.toLowerCase();
            };

            // Helper function to get display name (capitalize first letter)
            const getDisplayName = (name: string): string => {
              return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
            };

            // Create a map of sector data for easy lookup (using normalized lowercase keys)
            const stateDataMap = new Map(
              priceData.state_data.map(item => [normalizeSectorName(item.sector_name), item])
            );
            const usaDataMap = new Map(
              priceData.usa_data.map(item => [normalizeSectorName(item.sector_name), item])
            );

            // Get all unique sectors (from both state and USA data) with normalized names
            const allSectors = new Set([
              ...priceData.state_data.map(item => normalizeSectorName(item.sector_name)),
              ...priceData.usa_data.map(item => normalizeSectorName(item.sector_name))
            ]);

            // Filter to only show Residential, Commercial, and Industrial (case-insensitive)
            const targetSectors = ['residential', 'commercial', 'industrial'];
            const displaySectors = Array.from(allSectors).filter(sector => 
              targetSectors.includes(sector)
            );

            // Generate dynamic summary
            const generateSummary = () => {
              const commercialState = stateDataMap.get('commercial')?.price;
              const commercialUSA = usaDataMap.get('commercial')?.price;
              const industrialState = stateDataMap.get('industrial')?.price;
              const industrialUSA = usaDataMap.get('industrial')?.price;

              if (commercialState === null || commercialState === undefined || 
                  commercialUSA === null || commercialUSA === undefined ||
                  industrialState === null || industrialState === undefined ||
                  industrialUSA === null || industrialUSA === undefined) {
                return "Electricity price data is available for comparison between the state and national averages.";
              }

              const commercialHigher = commercialState > commercialUSA;
              const commercialLower = commercialState < commercialUSA;
              const industrialHigher = industrialState > industrialUSA;
              const industrialLower = industrialState < industrialUSA;

              let summary = "The average ";
              
              // Determine what to mention in the summary
              if (commercialHigher && industrialHigher) {
                summary += "commercial and industrial electricity prices in ";
              } else if (commercialLower && industrialLower) {
                summary += "commercial and industrial electricity prices in ";
              } else if (commercialHigher) {
                summary += "commercial electricity price in ";
              } else if (industrialHigher) {
                summary += "industrial electricity price in ";
              } else {
                summary += "electricity prices in ";
              }

              summary += priceData.state_description || priceData.state_code;
              
              // Describe the comparison
              if (commercialHigher && industrialHigher) {
                summary += " tend to be higher than the national average";
              } else if (commercialLower && industrialLower) {
                summary += " tend to be lower than the national average";
              } else if (commercialHigher && industrialLower) {
                summary += " tend to be higher for commercial rates than the national average, while industrial rates are lower";
              } else if (commercialLower && industrialHigher) {
                summary += " tend to be higher for industrial rates than the national average, while commercial rates are lower";
              } else {
                summary += " tend to be lower than or similar to the national average";
              }

              summary += ", indicating ";

              // Determine feasibility assessment
              if (commercialHigher && industrialHigher) {
                summary += "moderate economic feasibility";
              } else if (commercialLower && industrialLower) {
                summary += "favorable economic feasibility";
              } else if (commercialHigher && industrialLower) {
                summary += "favorable economic feasibility for industrial projects";
              } else if (commercialLower && industrialHigher) {
                summary += "favorable economic feasibility for commercial projects";
              } else {
                summary += "favorable economic feasibility";
              }

              summary += " for energy projects in the region.";

              return summary;
            };

            // Format period for display (e.g., "Nov-24")
            const formatPeriod = (period: string | null) => {
              if (!period) return '—';
              // Assuming period is in format like "2024-11" or "Nov-24"
              if (period.includes('-')) {
                const parts = period.split('-');
                if (parts.length === 2) {
                  // If it's already in "Nov-24" format, return as is
                  if (parts[0].length <= 3) {
                    return period;
                  }
                  // If it's in "2024-11" format, convert to "Nov-24"
                  const year = parts[0];
                  const month = parseInt(parts[1]);
                  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                  return `${monthNames[month - 1]}-${year.slice(-2)}`;
                }
              }
              return period;
            };

            return (
              <div className="space-y-4">
                {/* Summary card first */}
                <div className="bg-muted p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {generateSummary()}
                  </p>
                </div>

                {/* Table second */}
                <div className="bg-muted p-4 rounded-lg">
                  <h3 className="text-lg font-semibold mb-4">Average Price of Electricity</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm table-auto border-collapse">
                      <thead>
                        <tr className="bg-muted/50 border-b">
                          <th className="p-2 text-left">Sector</th>
                          <th className="p-2 text-right">{priceData.state_description || priceData.state_code}</th>
                          <th className="p-2 text-right">USA</th>
                          <th className="p-2 text-left">Period</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displaySectors.length > 0 ? displaySectors.map((sectorName, index) => {
                          const stateItem = stateDataMap.get(sectorName);
                          const usaItem = usaDataMap.get(sectorName);
                          
                          return (
                            <tr key={index} className="border-t">
                              <td className="p-2 font-medium">{getDisplayName(sectorName)}</td>
                              <td className="p-2 text-right">
                                {stateItem?.price !== null && stateItem?.price !== undefined
                                  ? `${stateItem.price.toFixed(2)} cents/kWh`
                                  : '—'}
                              </td>
                              <td className="p-2 text-right">
                                {usaItem?.price !== null && usaItem?.price !== undefined
                                  ? `${usaItem.price.toFixed(2)} cents/kWh`
                                  : '—'}
                              </td>
                              <td className="p-2">{formatPeriod(priceData.period)}</td>
                            </tr>
                          );
                        }) : (
                          <tr>
                            <td colSpan={4} className="p-4 text-center text-muted-foreground">
                              No electricity price data available for display.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}
        </TabsContent>
      
        <TabsContent value="interconnection" className="space-y-4">
          {/* Interconnection overview based on service territory */}
            {(() => {
              const queue = electricalInfraData.interconnection_queue || [];
              const count = queue.length;
              const totalCapacity = queue.reduce(
                (sum, iq) => sum + Number(iq.mw_capacity),
                0
              );
              return (
                <div className="bg-muted p-4 rounded-lg">
                  <h3 className="text-lg font-semibold">Interconnection Queue Overview</h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed">
                      In the service territory, there {count === 1 ? 'is' : 'are'}{' '}
                      <strong>{count} interconnection request{count !== 1 ? 's' : ''}</strong>{' '}
                      totaling <strong>{totalCapacity.toFixed(2)} MW</strong>. The interconnection queue
                      is the ordered registry of projects awaiting approval to connect to the transmission
                      network; see the table below for full application details.
                    </p>
                  </div>
                </div>
              );
            })()}
          {electricalInfraData.interconnection_queue?.length ? (
            <div className="overflow-x-auto bg-muted p-4 rounded-lg">
              <table className="w-full text-sm table-auto border-collapse">
                <thead>
                  <tr className="bg-muted/50 border-b">
                    <th className="p-2 text-left">Application ID</th>
                    <th className="p-2 text-left">POI Name</th>
                    <th className="p-2 text-left">Status</th>
                    <th className="p-2 text-left">Transmission Owner</th>
                    <th className="p-2 text-left">Fuel</th>
                    <th className="p-2 text-right">Capacity (MW)</th>
                    <th className="p-2 text-left">In Service Date</th>
                    <th className="p-2 text-left">ISO Type</th>
                    <th className="p-2 text-left">Service Type</th>
                  </tr>
                </thead>
                <tbody>
                  {electricalInfraData.interconnection_queue!.map((iq) => (
                    <tr key={iq.application_id} className="hover:bg-muted/50 border-t">
                      <td className="p-2">{iq.application_id}</td>
                      <td className="p-2">{iq.poi_name}</td>
                      <td className="p-2">{iq.status ?? '—'}</td>
                      <td className="p-2">{iq.transmission_owner}</td>
                      <td className="p-2">{iq.fuel}</td>
                      <td className="p-2 text-right">{Number(iq.mw_capacity).toFixed(1)}</td>
                      <td className="p-2">{iq.actual_in_service_date}</td>
                      <td className="p-2">{iq.iso_type}</td>
                      <td className="p-2">{iq.service_type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No interconnection requests found.</p>
          )}
        </TabsContent>
        
        <TabsContent value="distribution">
          <div className="space-y-4">
            {electricalInfraData.capacity_mw_ac != null &&
              typeof electricalInfraData.capacity_mw_ac === 'number' &&
              electricalInfraData.capacity_mw_ac >= 10 && (
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-4 rounded-lg">
                  <div className="flex items-start">
                    <div className="flex-shrink-0">
                      <svg
                        className="h-5 w-5 text-blue-600 dark:text-blue-400"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                      >
                        <path
                          fillRule="evenodd"
                          d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                          clipRule="evenodd"
                        />
                      </svg>
                    </div>
                    <div className="ml-3 space-y-1">
                      <h4 className="text-sm font-medium text-blue-800 dark:text-blue-200">
                        <strong>Disclaimer</strong>
                      </h4>
                      <p className="text-xs text-blue-700 dark:text-blue-300 leading-relaxed text-justify">
                        This project has a capacity of{" "}
                        {electricalInfraData.capacity_mw_ac != null &&
                        typeof electricalInfraData.capacity_mw_ac === "number"
                          ? electricalInfraData.capacity_mw_ac.toFixed(2)
                          : "N/A"}{" "}
                        MW AC, which exceeds 10 MW AC.{" "}
                        <strong>
                          Distribution infrastructure is typically designed to serve projects up to 10 MW AC. Projects exceeding this capacity require alternative interconnection solutions.
                        </strong>
                      </p>
                    </div>
                  </div>
                </div>
              )}
            {/* 1) Static summary placeholder */}
            <div className="bg-muted p-4 rounded-lg">
              <p className="text-sm leading-relaxed text-foreground">
                  This section analyzes the medium-voltage distribution network within a 1-mile radius of the project site. It identifies available distribution circuits, their voltage classes, and hosting capacity data to determine interconnection viability for small projects (&lt; 10 MW AC). The analysis highlights the nearest distribution infrastructure and any capacity constraints that may require upgrades.
              </p>
            </div>

            {/* 2) Map screenshot + legend */}
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <h4 className="font-semibold">Distribution Lines Map</h4>

              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  {screenshots[selectedInfraTab] ? (
                    <img
                      src={screenshots[selectedInfraTab]}
                      alt="Distribution Lines Map"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-sm text-muted-foreground">No map available</div>
                  )}
                </div>
              </div>
              
              <Legend tabId="electrical-distribution" />

              {/* 3) Distribution detail table - 1 mile */}
              <div className="space-y-4">
                <h5 className="font-semibold text-lg">Distribution Lines within 1 Mile</h5>
                <div className="overflow-x-auto">
                  {(() => {
                    // Helper function to check if a value is meaningful (not null, empty, or whitespace)
                    const hasValue = (value: any): boolean => {
                      if (value === null || value === undefined) return false;
                      if (typeof value === 'string' && value.trim() === '') return false;
                      if (typeof value === 'number' && isNaN(value)) return false;
                      return true;
                    };

                    // Helper function to format a value for display
                    const formatValue = (value: any): string => {
                      if (!hasValue(value)) return '-';
                      if (typeof value === 'number') {
                        // Format numbers with appropriate decimals
                        if (Number.isInteger(value)) return value.toString();
                        return value.toFixed(2);
                      }
                      return String(value);
                    };

                    // Helper function to get a human-readable column name from a key
                    const getColumnName = (key: string): string => {
                      // Convert snake_case or camelCase to Title Case
                      return key
                        .replace(/_/g, ' ')
                        .replace(/([A-Z])/g, ' $1')
                        .trim()
                        .split(' ')
                        .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
                        .join(' ');
                    };

                    // Process features and deduplicate
                    const processedFeatures = (electricalInfraData.distribution_1mi?.features || [])
                      .filter((f: Feature<DistributionLineProperties>) => f.properties != null)
                      // Deduplicate by feeder_id, keeping the closest one to the project
                      .reduce((unique: Feature<DistributionLineProperties>[], current: Feature<DistributionLineProperties>) => {
                        const p = current.properties as DistributionLineProperties | null;
                        if (!p) return unique;
                        // Use feeder_id when present; fall back to id. Do not drop rows when distance is 0.
                        const feederKey = p.feeder_id ?? p.id;
                        const distance = typeof p.distance_from_edge === 'number' ? p.distance_from_edge : Number.POSITIVE_INFINITY;
                        // If we still don't have a key, just include the row
                        if (feederKey == null) { unique.push(current); return unique; }

                        const existingIndex = unique.findIndex(f => {
                          const fp = f.properties as DistributionLineProperties | null;
                          if (!fp) return false;
                          const key = fp.feeder_id ?? fp.id;
                          return key === feederKey;
                        });
                        if (existingIndex === -1) {
                          unique.push(current);
                        } else {
                          const existingDistance = (() => {
                            const ep = unique[existingIndex].properties as DistributionLineProperties | null;
                            return ep && typeof ep.distance_from_edge === 'number' ? ep.distance_from_edge : Number.POSITIVE_INFINITY;
                          })();
                          if (distance < existingDistance) {
                            unique[existingIndex] = current;
                          }
                        }
                        return unique;
                      }, []);

                    // Collect all property keys that have at least one non-empty value across all features
                    const allPropertyKeys = new Set<string>();
                    processedFeatures.forEach((f: Feature<DistributionLineProperties>) => {
                      const props = f.properties as any;
                      if (props) {
                        Object.keys(props).forEach(key => {
                          if (hasValue(props[key])) {
                            allPropertyKeys.add(key);
                          }
                        });
                      }
                    });

                    // Define standard columns (priority order)
                    const standardColumns = [
                      'feeder_id',
                      'feeder_name',
                      'owner_name',
                      'state_code',
                      'substation',
                      'voltage_kv',
                      'hosting_capacity_kw'
                    ];

                    // Separate standard and additional columns
                    const standardCols = standardColumns.filter(col => allPropertyKeys.has(col));
                    const additionalCols = Array.from(allPropertyKeys)
                      .filter(col => !standardColumns.includes(col))
                      .sort(); // Sort alphabetically for consistency

                    // Combine columns: standard first, then additional
                    const allColumns = [...standardCols, ...additionalCols];

                    // Determine if a column should be right-aligned (numeric columns)
                    const isNumericColumn = (key: string): boolean => {
                      const lowerKey = key.toLowerCase();
                      return lowerKey.includes('kv') || 
                             lowerKey.includes('kw') || 
                             lowerKey.includes('mw') || 
                             lowerKey.includes('capacity') || 
                             lowerKey.includes('voltage') ||
                             lowerKey.includes('distance') ||
                             (lowerKey.includes('_id') && lowerKey !== 'feeder_id') ||
                             lowerKey.includes('count') ||
                             lowerKey.includes('amount') ||
                             lowerKey.includes('value') ||
                             lowerKey.includes('price') ||
                             lowerKey.includes('rate');
                    };

                    return (
                      <table className="w-full text-sm table-auto border-collapse">
                        <thead>
                          <tr className="bg-muted/50">
                            {allColumns.map((colKey) => (
                              <th 
                                key={colKey} 
                                className={`p-2 ${isNumericColumn(colKey) ? 'text-right' : 'text-left'}`}
                              >
                                {getColumnName(colKey)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {processedFeatures.map((f: Feature<DistributionLineProperties>, i: number) => {
                            const p = f.properties as any;
                            return (
                              <tr key={i} className="border-t">
                                {allColumns.map((colKey) => (
                                  <td 
                                    key={colKey} 
                                    className={`p-2 ${isNumericColumn(colKey) ? 'text-right' : 'text-left'}`}
                                  >
                                    {formatValue(p[colKey])}
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    );
                  })()}
                  {(() => {
                    const processedFeatures = (electricalInfraData.distribution_1mi?.features || [])
                      .filter((f: Feature<DistributionLineProperties>) => f.properties != null)
                      .reduce((unique: Feature<DistributionLineProperties>[], current: Feature<DistributionLineProperties>) => {
                        const p = current.properties as DistributionLineProperties | null;
                        if (!p) return unique;
                        const feederKey = p.feeder_id ?? p.id;
                        const distance = typeof p.distance_from_edge === 'number' ? p.distance_from_edge : Number.POSITIVE_INFINITY;
                        if (feederKey == null) { unique.push(current); return unique; }

                        const existingIndex = unique.findIndex(f => {
                          const fp = f.properties as DistributionLineProperties | null;
                          if (!fp) return false;
                          const key = fp.feeder_id ?? fp.id;
                          return key === feederKey;
                        });
                        if (existingIndex === -1) {
                          unique.push(current);
                        } else {
                          const existingDistance = (() => {
                            const ep = unique[existingIndex].properties as DistributionLineProperties | null;
                            return ep && typeof ep.distance_from_edge === 'number' ? ep.distance_from_edge : Number.POSITIVE_INFINITY;
                          })();
                          if (distance < existingDistance) {
                            unique[existingIndex] = current;
                          }
                        }
                        return unique;
                      }, []);
                    
                    return processedFeatures.length === 0 && (
                      <div className="text-center py-4 text-muted-foreground">
                        No distribution lines found within 1 mile
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>
      
        <TabsContent value="interconnection-procedure">
          <InterconnectionProcedures
            procedures={electricalInfraData?.interconnection_procedures}
            source={electricalInfraData?.interconnection_source}
          />
        </TabsContent>

        <TabsContent value="transmission">
          {/* wrap the whole panel */}
          <div className="space-y-4">

            {/* 1) Static summary placeholder */}
            <div className="bg-muted p-4 rounded-lg">
              <p className="text-sm leading-relaxed text-foreground">
              All high-voltage transmission lines within a 5-mile radius of the project site are analyzed here. The table shows key details including voltage class, owner, and operational status to assess interconnection opportunities for both small and large solar projects.
              </p>
            </div>

            {/* 2) Map screenshot + legend */}
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <h4 className="font-semibold">Transmission Lines Map</h4>
              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  {screenshots[selectedInfraTab] ? (
                    <img
                      src={screenshots[selectedInfraTab]}
                      alt="Transmission Lines Map"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-sm text-muted-foreground">No map available</div>
                  )}
                </div>
              </div>
                
              <Legend tabId="electrical-transmission" />
                
              {/* 3) Transmission table */}
              <div className="space-y-4">
                <h5 className="font-semibold text-lg">Transmission Lines within 5 Miles</h5>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm table-auto border-collapse">
                    <thead>
                      <tr className="bg-muted/50">
                        <th className="p-2 text-left">Type</th>
                        <th className="p-2 text-left">Voltage</th>
                        <th className="p-2 text-left">Voltage Class</th>
                        <th className="p-2 text-left">Status</th>
                        <th className="p-2 text-left">Owner</th>
                        <th className="p-2 text-left">Substation 1</th>
                        <th className="p-2 text-left">Substation 2</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(electricalInfraData.transmission_5mi?.features || [])
                        .filter((f: Feature<TransmissionLineProperties>) => f.properties != null)
                        .map((f: Feature<TransmissionLineProperties>, i: number) => {
                          const p = f.properties!;
                          return (
                            <tr key={i} className="border-t">
                              <td className="p-2">{p.type || '-'}</td>
                              <td className="p-2">{p.voltage ? `${p.voltage} kV` : '-'}</td>
                              <td className="p-2">{p.volt_class || '-'}</td>
                              <td className="p-2">{p.status || '-'}</td>
                              <td className="p-2">{p.owner || '-'}</td>
                              <td className="p-2">{p.sub_1 || '-'}</td>
                              <td className="p-2">{p.sub_2 || '-'}</td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                  {(electricalInfraData.transmission_5mi?.features || []).length === 0 && (
                    <div className="text-center py-4 text-muted-foreground">
                      No transmission lines found within 5 miles
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>
         
        <TabsContent value="substations">
          <div className="space-y-4">
            {/* 1) Static summary placeholder */}
            <div className="bg-muted p-4 rounded-lg">
              <p className="text-sm leading-relaxed text-foreground">
              Shows all electrical substations within a 5-mile radius of the project site. These substations represent potential interconnection points and provide critical information about voltage levels and operational capacity for project planning.
              </p>
            </div>

            {/* 2) Map screenshot + legend */}
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <h4 className="font-semibold">Substations Map</h4>

              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  {screenshots[selectedInfraTab] ? (
                    <img
                      src={screenshots[selectedInfraTab]}
                      alt="Substations Map"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-sm text-muted-foreground">No map available</div>
                  )}
                </div>
              </div>
                
              <Legend tabId="electrical-substations" />
                
              {/* 3) Substations detail table */}
              <div className="space-y-4">
                <h5 className="font-semibold text-lg">Substations within 5 Miles</h5>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm table-auto border-collapse">
                    <thead>
                      <tr className="bg-muted/50">
                        <th className="p-2 text-left">Name</th>
                        <th className="p-2 text-left">Substation Type</th>
                        <th className="p-2 text-left">Operator</th>
                        <th className="p-2 text-left">Frequency (Hz)</th>
                        <th className="p-2 text-right">Max Voltage (kV)</th>
                        <th className="p-2 text-right">Min Voltage (kV)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(electricalInfraData.substations_5mi?.features || [])
                        .filter((f: Feature<SubstationProperties>) => f.properties != null)
                        .map((f: Feature<SubstationProperties>, i: number) => {
                          const p = f.properties!;
                                                      return (
                              <tr key={i} className="border-t">
                                <td className="p-2">{p.name || '-'}</td>
                                <td className="p-2">{p.substation ?? p.substation_type ?? p.type ?? '-'}</td>
                                <td className="p-2">{p.operator || '-'}</td>
                                <td className="p-2">{p.frequency ?? p.freq ?? p.freq_hz ?? '-'}</td>
                                <td className="p-2 text-right">{p.max_volt || '-'}</td>
                                <td className="p-2 text-right">{p.min_volt || '-'}</td>
                              </tr>
                            );
                        })}
                    </tbody>
                  </table>
                  {(electricalInfraData.substations_5mi?.features || []).length === 0 && (
                    <div className="text-center py-4 text-muted-foreground">
                      No substations found within 5 miles
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>

      </Tabs>
  </>
  );
}; 