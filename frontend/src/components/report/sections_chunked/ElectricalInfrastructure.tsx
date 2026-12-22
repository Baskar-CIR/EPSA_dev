import React, { useEffect, useMemo, useState } from 'react';
import { ScrollableTabs } from './ScrollableTabs';
import { Legend } from '../components/Legend';
import { ElectricalInfrastructureApiData } from '../types/reportSectionTypes';
import { useTabContext } from '../contexts/TabContext';
import { BessDistributionCategoryPanel } from './BessDistributionCategoryPanel';
import { BESS_DISTRIBUTION_TAB_ID, type BessDistribution1MiLike } from '../utils/bessDistributionUtils';
import {
  distributionTotalCount,
  limitFeaturesForDisplay,
  tableTruncationNote,
} from '../utils/electricalDistributionDisplayLimit';
import { hasProjectType, type ProjectType } from '@/constants/projectTypes';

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
  type?: string;
  status?: string;
  city?: string;
  naics_code?: string;
  naics_desc?: string;
}

interface Feature<T> {
  properties: T | null;
}

interface ElectricalInfrastructureProps {
  data: ElectricalInfrastructureApiData;
  screenshots?: Record<string, string>;
  projectType?: string;
  projectComponents?: string[];
}

export const ElectricalInfrastructure: React.FC<ElectricalInfrastructureProps> = ({
  data,
  screenshots = {},
  projectType,
  projectComponents,
}) => {
  const { setCurrentTab } = useTabContext();
  const [activeTab, setActiveTab] = useState<string>('service-territory');

  const typeFields = useMemo(
    () => ({
      projectType: projectType as ProjectType | undefined,
      projectComponents: projectComponents as ProjectType[] | undefined,
    }),
    [projectType, projectComponents],
  );
  const includesSolar = hasProjectType(typeFields, 'solar');
  const includesBess = hasProjectType(typeFields, 'bess');

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    setCurrentTab(tab);
  };

  const tabs = useMemo(() => {
    const list: Array<{ id: string; label: string }> = [
      { id: 'service-territory', label: 'Service Territory' },
      { id: 'electricity-price', label: 'Average Electricity Price' },
      { id: 'interconnection', label: 'Interconnection Queue' },
    ];
    // Solar hosting-capacity distribution only when project includes solar
    if (includesSolar) {
      list.push({ id: 'distribution', label: 'Distribution Lines — Solar' });
    }
    // BESS hosting-capacity distribution only when project includes BESS
    if (includesBess) {
      list.push({ id: BESS_DISTRIBUTION_TAB_ID, label: 'BESS Distribution Lines' });
    }
    list.push(
      { id: 'transmission', label: 'Transmission Lines' },
      { id: 'substations', label: 'Substations' },
    );
    return list;
  }, [includesSolar, includesBess]);

  // If project type hides the active tab, fall back to the first visible tab
  useEffect(() => {
    if (!tabs.some((t) => t.id === activeTab)) {
      const fallback = tabs[0]?.id || 'service-territory';
      setActiveTab(fallback);
      setCurrentTab(fallback);
    }
  }, [tabs, activeTab, setCurrentTab]);

  return (
    <>
      <ScrollableTabs tabs={tabs} activeTab={activeTab} onTabChange={handleTabChange} />

      {activeTab === 'service-territory' && (
        <div className="space-y-4">
          <div className="bg-muted p-4 rounded-lg">
            <p className="text-sm leading-relaxed text-foreground">
              This overview explains exactly which electric utilities cover the project site and how much of the land each one serves. It highlights the dominant utility, notes any areas where service territories overlap, and briefly discusses how a split-service situation could affect interconnection timelines, permitting, and tariff selection.
            </p>
          </div>

          {(screenshots[activeTab] || (data?.service_territories?.features || []).length > 0) && (
            <div className="bg-muted p-4 rounded-lg space-y-4">
              {screenshots[activeTab] && (
                <>
                  <h4 className="font-semibold">Service Territory Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots[activeTab]} alt="Service Territory Map" className="w-full h-full object-contain" />
                    </div>
                  </div>

                  <Legend tabId="electrical-service-territory" />
                </>
              )}

              {(data?.service_territories?.features || []).length > 0 && (
                <div className="space-y-4">
                  <h5 className="font-semibold text-lg">Intersecting Service Territories</h5>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm table-auto border-collapse">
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
                        {(data?.service_territories?.features || [])
                          .slice(0, 3)
                          .filter((f: Feature<ServiceTerritoryProperties>) => f.properties != null)
                          .map((f: Feature<ServiceTerritoryProperties>, i: number) => {
                            const p = f.properties!;
                            const colors = ['#FF0000', '#00FF00', '#0000FF'];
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
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'electricity-price' && (
        <div className="space-y-4">
          {(() => {
            const priceData = data?.electricity_price_data;
            if (!priceData || !priceData.state_data || !priceData.usa_data) {
              return null;
            }

            const normalizeSectorName = (name: string): string => name.toLowerCase();
            const getDisplayName = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();

            const stateDataMap = new Map(priceData.state_data.map(item => [normalizeSectorName(item.sector_name), item]));
            const usaDataMap = new Map(priceData.usa_data.map(item => [normalizeSectorName(item.sector_name), item]));

            const allSectors = new Set([
              ...priceData.state_data.map(item => normalizeSectorName(item.sector_name)),
              ...priceData.usa_data.map(item => normalizeSectorName(item.sector_name))
            ]);

            const targetSectors = ['residential', 'commercial', 'industrial'];
            const displaySectors = Array.from(allSectors).filter(sector => targetSectors.includes(sector));

            const generateSummary = () => {
              const commercialState = stateDataMap.get('commercial')?.price;
              const commercialUSA = usaDataMap.get('commercial')?.price;
              const industrialState = stateDataMap.get('industrial')?.price;
              const industrialUSA = usaDataMap.get('industrial')?.price;

              if (commercialState == null || commercialUSA == null || industrialState == null || industrialUSA == null) {
                return "Electricity price data is available for comparison between the state and national averages.";
              }

              const commercialHigher = commercialState > commercialUSA;
              const commercialLower = commercialState < commercialUSA;
              const industrialHigher = industrialState > industrialUSA;
              const industrialLower = industrialState < industrialUSA;

              let summary = "The average ";
              if (commercialHigher && industrialHigher) summary += "commercial and industrial electricity prices in ";
              else if (commercialLower && industrialLower) summary += "commercial and industrial electricity prices in ";
              else if (commercialHigher) summary += "commercial electricity price in ";
              else if (industrialHigher) summary += "industrial electricity price in ";
              else summary += "electricity prices in ";

              summary += priceData.state_description || priceData.state_code;

              if (commercialHigher && industrialHigher) summary += " tend to be higher than the national average";
              else if (commercialLower && industrialLower) summary += " tend to be lower than the national average";
              else if (commercialHigher && industrialLower) summary += " tend to be higher for commercial rates than the national average, while industrial rates are lower";
              else if (commercialLower && industrialHigher) summary += " tend to be higher for industrial rates than the national average, while commercial rates are lower";
              else summary += " tend to be lower than or similar to the national average";

              summary += ", indicating ";

              if (commercialHigher && industrialHigher) summary += "moderate economic feasibility";
              else if (commercialLower && industrialLower) summary += "favorable economic feasibility";
              else if (commercialHigher && industrialLower) summary += "favorable economic feasibility for industrial projects";
              else if (commercialLower && industrialHigher) summary += "favorable economic feasibility for commercial projects";
              else summary += "favorable economic feasibility";

              summary += " for energy projects in the region.";
              return summary;
            };

            const formatPeriod = (period: string | null) => {
              if (!period) return '—';
              if (period.includes('-')) {
                const parts = period.split('-');
                if (parts.length === 2) {
                  if (parts[0].length <= 3) return period;
                  const year = parts[0];
                  const month = parseInt(parts[1]);
                  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                  return `${monthNames[month - 1]}-${year.slice(-2)}`;
                }
              }
              return period;
            };

            return (
              <>
                <div className="bg-muted p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">{generateSummary()}</p>
                </div>
                {displaySectors.length > 0 && (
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
                          {displaySectors.map((sectorName, index) => {
                            const stateItem = stateDataMap.get(sectorName);
                            const usaItem = usaDataMap.get(sectorName);
                            return (
                              <tr key={index} className="border-t">
                                <td className="p-2 font-medium">{getDisplayName(sectorName)}</td>
                                <td className="p-2 text-right">
                                  {stateItem?.price != null ? `${stateItem.price.toFixed(2)} cents/kWh` : '—'}
                                </td>
                                <td className="p-2 text-right">
                                  {usaItem?.price != null ? `${usaItem.price.toFixed(2)} cents/kWh` : '—'}
                                </td>
                                <td className="p-2">{formatPeriod(priceData.period)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {activeTab === 'interconnection' && (
        <div className="space-y-4">
          {(() => {
            const queue = data?.interconnection_queue || [];
            const count = queue.length;
            const totalCapacity = queue.reduce((sum, iq) => sum + Number(iq.mw_capacity), 0);
            return (
              <div className="bg-muted p-4 rounded-lg">
                <h3 className="text-lg font-semibold">Interconnection Queue Overview</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed">
                    {count > 0 ? (
                      <>
                        In the service territory, there {count === 1 ? 'is' : 'are'}{' '}
                        <strong>{count} interconnection request{count !== 1 ? 's' : ''}</strong>{' '}
                        totaling <strong>{totalCapacity.toFixed(2)} MW</strong>. The interconnection queue
                        is the ordered registry of projects awaiting approval to connect to the transmission
                        network; see the table below for full application details.
                      </>
                    ) : (
                      <>
                        <strong>No</strong> interconnection requests were found in the service territory. The interconnection queue
                        is the ordered registry of projects awaiting approval to connect to the transmission
                        network.
                      </>
                    )}
                  </p>
                </div>
              </div>
            );
          })()}
          {!!data?.interconnection_queue?.length && (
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
                  {data.interconnection_queue!.map((iq) => (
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
          )}
        </div>
      )}

      {activeTab === 'distribution' && includesSolar && (
        <div className="space-y-4">
          {data?.capacity_mw_ac != null && typeof data.capacity_mw_ac === 'number' && data.capacity_mw_ac >= 10 && (
            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-4 rounded-lg">
              <div className="flex items-start">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-blue-600 dark:text-blue-400" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3 space-y-1">
                  <h4 className="text-sm font-medium text-blue-800 dark:text-blue-200"><strong>Disclaimer</strong></h4>
                  <p className="text-xs text-blue-700 dark:text-blue-300 leading-relaxed text-justify">
                    This project has a capacity of{" "}
                    {data.capacity_mw_ac.toFixed(2)} MW AC, which exceeds 10 MW AC.{" "}
                    <strong>Distribution infrastructure is typically designed to serve projects up to 10 MW AC. Projects exceeding this capacity require alternative interconnection solutions.</strong>
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="bg-muted p-4 rounded-lg">
            <p className="text-sm leading-relaxed text-foreground">
              {(() => {
                const distCount = distributionTotalCount(data?.distribution_1mi);
                return (
                  <>
                    This section analyzes the medium-voltage distribution network within a 1-mile radius of the project site. It identifies available distribution circuits, their voltage classes, and hosting capacity data to determine interconnection viability for small projects (&lt; 10 MW AC). The analysis highlights the nearest distribution infrastructure and any capacity constraints that may require upgrades.{' '}
                    {distCount > 0 ? (
                      <>
                        Analysis identified <strong>{distCount}</strong> distribution line{distCount !== 1 ? 's' : ''} within 1 mile.
                      </>
                    ) : (
                      <>
                        Analysis identified <strong>no</strong> distribution lines within 1 mile.
                      </>
                    )}
                  </>
                );
              })()}
            </p>
          </div>

          {(() => {
            const hasDistributionScreenshot = !!screenshots[activeTab];
            const hasDistributionRows = (data?.distribution_1mi?.features || [])
              .filter((f: Feature<DistributionLineProperties>) => f.properties != null).length > 0;
            if (!hasDistributionScreenshot && !hasDistributionRows) {
              return null;
            }
            return (
          <div className="bg-muted p-4 rounded-lg space-y-4">
            {hasDistributionScreenshot && (
              <>
                <h4 className="font-semibold">Distribution Lines Map</h4>
                <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                  <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                    <img src={screenshots[activeTab]} alt="Distribution Lines Map" className="w-full h-full object-contain" />
                  </div>
                </div>

                <Legend tabId="electrical-distribution" />
              </>
            )}

            {hasDistributionRows && (
            <div className="space-y-4">
              <h5 className="font-semibold text-lg">Distribution Lines within 1 Mile</h5>
              {(() => {
                const allValid = (data?.distribution_1mi?.features || []).filter(
                  (f: Feature<DistributionLineProperties>) => f.properties != null,
                );
                const note = tableTruncationNote(
                  Math.max(distributionTotalCount(data?.distribution_1mi), allValid.length),
                );
                return note ? (
                  <p className="text-xs text-muted-foreground">{note}</p>
                ) : null;
              })()}
              <div className="overflow-x-auto">
                {(() => {
                  const hasValue = (value: any): boolean => {
                    if (value === null || value === undefined) return false;
                    if (typeof value === 'string' && value.trim() === '') return false;
                    if (typeof value === 'number' && isNaN(value)) return false;
                    return true;
                  };

                  const formatValue = (value: any): string => {
                    if (!hasValue(value)) return '-';
                    if (typeof value === 'number') {
                      if (Number.isInteger(value)) return value.toString();
                      return value.toFixed(2);
                    }
                    return String(value);
                  };

                  const getColumnName = (key: string): string => {
                    return key.replace(/_/g, ' ').replace(/([A-Z])/g, ' $1').trim()
                      .split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
                  };

                  const allInBuffer = (data?.distribution_1mi?.features || []).filter(
                    (f: Feature<DistributionLineProperties>) => f.properties != null,
                  );
                  const { displayFeatures: processedFeatures } = limitFeaturesForDisplay(allInBuffer);

                  const allPropertyKeys = new Set<string>();
                  allInBuffer.forEach((f: Feature<DistributionLineProperties>) => {
                    const props = f.properties as any;
                    if (props) Object.keys(props).forEach(key => { if (hasValue(props[key])) allPropertyKeys.add(key); });
                  });

                  const standardColumns = ['feeder_id', 'feeder_name', 'owner_name', 'state_code', 'substation', 'voltage_kv', 'hosting_capacity_kw'];
                  const standardCols = standardColumns.filter(col => allPropertyKeys.has(col));
                  const additionalCols = Array.from(allPropertyKeys).filter(col => !standardColumns.includes(col)).sort();
                  const allColumns = [...standardCols, ...additionalCols];

                  const isNumericColumn = (key: string): boolean => {
                    const lowerKey = key.toLowerCase();
                    return lowerKey.includes('kv') || lowerKey.includes('kw') || lowerKey.includes('mw') ||
                      lowerKey.includes('capacity') || lowerKey.includes('voltage') || lowerKey.includes('distance') ||
                      lowerKey.includes('count') || lowerKey.includes('amount') || lowerKey.includes('value') ||
                      lowerKey.includes('price') || lowerKey.includes('rate');
                  };

                  if (processedFeatures.length === 0) {
                    return null;
                  }

                  return (
                    <table className="w-full text-sm table-auto border-collapse">
                      <thead>
                        <tr className="bg-muted/50">
                          {allColumns.map((colKey) => (
                            <th key={colKey} className={`p-2 ${isNumericColumn(colKey) ? 'text-right' : 'text-left'}`}>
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
                                <td key={colKey} className={`p-2 ${isNumericColumn(colKey) ? 'text-right' : 'text-left'}`}>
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
              </div>
            </div>
            )}
          </div>
            );
          })()}
        </div>
      )}

      {activeTab === BESS_DISTRIBUTION_TAB_ID && includesBess && (
        <BessDistributionCategoryPanel
          bessDistribution1mi={data?.bess_distribution_1mi as BessDistribution1MiLike | undefined}
          screenshots={screenshots}
        />
      )}

      {activeTab === 'transmission' && (
        <div className="space-y-4">
          <div className="bg-muted p-4 rounded-lg">
            <p className="text-sm leading-relaxed text-foreground">
              All high-voltage transmission lines within a 5-mile radius of the project site are analyzed here. The table shows key details including voltage class, owner, and operational status to assess interconnection opportunities for both small and large solar projects.
            </p>
          </div>

          {(() => {
            const hasTransmissionScreenshot = !!screenshots[activeTab];
            const transmissionFeatures = (data?.transmission_5mi?.features || [])
              .filter((f: Feature<TransmissionLineProperties>) => f.properties != null);
            const hasTransmissionRows = transmissionFeatures.length > 0;
            if (!hasTransmissionScreenshot && !hasTransmissionRows) {
              return null;
            }
            return (
              <div className="bg-muted p-4 rounded-lg space-y-4">
                {hasTransmissionScreenshot && (
                  <>
                    <h4 className="font-semibold">Transmission Lines Map</h4>
                    <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                      <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                        <img src={screenshots[activeTab]} alt="Transmission Lines Map" className="w-full h-full object-contain" />
                      </div>
                    </div>

                    <Legend tabId="electrical-transmission" />
                  </>
                )}

                {hasTransmissionRows && (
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
                          {transmissionFeatures.map((f: Feature<TransmissionLineProperties>, i: number) => {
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
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {activeTab === 'substations' && (
        <div className="space-y-4">
          <div className="bg-muted p-4 rounded-lg">
            <p className="text-sm leading-relaxed text-foreground">
              Shows all electrical substations within a 5-mile radius of the project site. These substations represent potential interconnection points and provide critical information about voltage levels and operational capacity for project planning.
            </p>
          </div>

          {(() => {
            const hasSubstationScreenshot = !!screenshots[activeTab];
            const substationFeatures = (data?.substations_5mi?.features || [])
              .filter((f: Feature<SubstationProperties>) => f.properties != null);
            const hasSubstationRows = substationFeatures.length > 0;
            if (!hasSubstationScreenshot && !hasSubstationRows) {
              return null;
            }
            return (
              <div className="bg-muted p-4 rounded-lg space-y-4">
                {hasSubstationScreenshot && (
                  <>
                    <h4 className="font-semibold">Substations Map</h4>
                    <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                      <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                        <img src={screenshots[activeTab]} alt="Substations Map" className="w-full h-full object-contain" />
                      </div>
                    </div>

                    <Legend tabId="electrical-substations" />
                  </>
                )}

                {hasSubstationRows && (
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
                          {substationFeatures.map((f: Feature<SubstationProperties>, i: number) => {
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
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </>
  );
};
