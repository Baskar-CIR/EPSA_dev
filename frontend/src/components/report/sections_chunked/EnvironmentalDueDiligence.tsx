import React, { useState } from "react";
import { ScrollableTabs } from './ScrollableTabs';
import { Legend } from "../components/Legend";
import { Button } from "@/components/ui/button";
import { EnvironmentalAnalysisData, ConstraintMapApiData } from '../types/reportSectionTypes';
import { useTabContext } from '../contexts/TabContext';
import { archaeologicalExtraColumns, historicColumnValue, historicSiteAddress } from '../utils/archaeologicalTable';
import { DATASET_TABS } from '../utils/datasetTabs';
import { DatasetTab } from './DatasetTab';

const renderAnalysisSummary = (value: string | undefined, fallback: string) =>
  (value || fallback).split(/(<b>.*?<\/b>)/gi).map((part, index) => {
    const match = part.match(/^<b>(.*?)<\/b>$/i);
    return match ? <strong key={index}>{match[1]}</strong> : part;
  });

const reportableAcres = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

const FEMA_ABSENCE_SUMMARY =
  "Based on the project's constraint map analysis, EPSA has reviewed the FEMA flood zone dataset for the project site and identified that <b>no</b> flood zones are present within the project boundary.";

interface EnvironmentalDueDiligenceProps {
  data: EnvironmentalAnalysisData;
  constraintMapData?: ConstraintMapApiData;
  screenshots?: Record<string, string>;
}

export const EnvironmentalDueDiligence: React.FC<EnvironmentalDueDiligenceProps> = ({
  data,
  constraintMapData,
  screenshots = {},
}) => {
  const { setCurrentTab } = useTabContext();
  const [activeTab, setActiveTab] = useState("federal-wetlands");
  const [conservationCurrentPage, setConservationCurrentPage] = useState(1);
  const conservationItemsPerPage = 10;

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    setCurrentTab(tab);
  };

  const tabs = [
    { id: "federal-wetlands", label: "Federal Wetlands" },
    { id: "state-wetlands", label: "State Wetlands" },
    { id: "fema", label: "FEMA" },
    { id: "te-species", label: "T&E Species" },
    { id: "archaeological", label: "Archaeological" },
    { id: "conservation", label: "Conservation" },
    { id: "land-cover", label: "Land Cover" },
    // Reports generated before cropland existed have no cropland_analysis block.
    ...(data?.cropland_analysis ? [{ id: "cropland", label: "Cropland" }] : []),
    // DDR dataset tabs are only present for the project types that generate them.
    ...DATASET_TABS.filter((tab) => data?.[tab.block]).map((tab) => ({ id: tab.id, label: tab.label })),
  ];

  const federalWetlandsData = data?.federal_wetlands_analysis;
  const stateWetlandsData = data?.state_wetlands_analysis;
  const femaData = data?.fema_analysis;
  const teSpeciesData = data?.te_species_analysis;
  const archaeologicalData = data?.archaeological_analysis;
  const archaeologicalSites = archaeologicalData?.site_features || [];
  const archaeologicalStateSites = archaeologicalSites.filter(
    (site: any) => site.properties?.constraintType === "state_historic_site",
  );
  const archaeologicalNationalSites = archaeologicalSites.filter(
    (site: any) => site.properties?.constraintType !== "state_historic_site",
  );

  const renderArchaeologicalTable = (heading: string, sites: any[]) => {
    if (sites.length === 0) return null;
    const columns = archaeologicalExtraColumns(sites);
    return (
      <div className="bg-muted p-4 rounded-lg space-y-4">
        <h4 className="font-semibold">{heading}</h4>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left p-2 font-semibold">Property Name</th>
                <th className="text-left p-2 font-semibold">Address</th>
                {columns.map((column) => (
                  <th key={column.key} className="text-left p-2 font-semibold">
                    {column.label}
                  </th>
                ))}
                <th className="text-left p-2 font-semibold">Source</th>
                <th className="text-right p-2 font-semibold">Distance (miles)</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((site: any, index: number) => (
                <tr key={index} className="border-b hover:bg-muted/50 transition-colors">
                  <td className="p-2 font-medium">{site.properties.resource_name || "Unnamed Property"}</td>
                  <td className="p-2 text-sm">{historicSiteAddress(site.properties)}</td>
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={`p-2 text-sm${column.key === "resource_type" ? " capitalize" : ""}`}
                    >
                      {historicColumnValue(site.properties, column.key)}
                    </td>
                  ))}
                  <td className="p-2 text-sm">{site.properties.source || "-"}</td>
                  <td className="p-2 text-right">
                    {site.properties.distance_miles !== undefined ? site.properties.distance_miles.toFixed(1) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };
  const conservationData = data?.conservation_analysis;
  const landCoverData = data?.land_cover_analysis;
  const croplandData = data?.cropland_analysis;

  return (
    <div className="space-y-4">
      <ScrollableTabs tabs={tabs} activeTab={activeTab} onTabChange={handleTabChange} />

      {activeTab === "federal-wetlands" && (
        <div className="space-y-4">
          {federalWetlandsData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{federalWetlandsData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">Federal Wetlands Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {renderAnalysisSummary(
                      federalWetlandsData?.analysis_summary,
                      "Federal wetlands analysis data is loading...",
                    )}
                  </p>
                </div>
              </div>

              {screenshots[activeTab] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Federal Wetlands Distribution Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots[activeTab]} alt="Federal Wetlands Distribution Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-federal-wetlands" />
                </div>
              )}

              {federalWetlandsData && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Federal Wetlands Details</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      {federalWetlandsData?.features && federalWetlandsData.features.length > 0 ? (
                        <>
                          <strong>{federalWetlandsData.features.length}</strong> federal wetland feature{federalWetlandsData.features.length !== 1 ? "s" : ""} identified within the analysis area.
                        </>
                      ) : (
                        <>
                          <strong>No</strong> federal wetland features were identified within the analysis area.
                        </>
                      )}
                    </p>
                  </div>
                  {federalWetlandsData?.features && federalWetlandsData.features.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm table-auto border-collapse">
                        <thead>
                          <tr className="bg-muted/50">
                            <th className="p-2 text-left">Wetland Code</th>
                            <th className="p-2 text-left">Wetland Type</th>
                          </tr>
                        </thead>
                        <tbody>
                          {federalWetlandsData.features
                            .filter((f: any) => f.properties != null)
                            .map((f: any, i: number) => {
                              const p = f.properties;
                              return (
                                <tr key={i} className="border-t">
                                  <td className="p-2 font-medium">
                                    {p.wetland_code || p.wetlands_code || p.code || p.WETLAND_CODE || p.WETLANDS_CODE || p.CODE || p.attribute || p.ATTRIBUTE || p.wetland_id || p.WETLAND_ID || '-'}
                                  </td>
                                  <td className="p-2">{p.wetland_type || p.WETLAND_TYPE || p.type || p.TYPE || '-'}</td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === "state-wetlands" && (
        <div className="space-y-4">
          {stateWetlandsData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{stateWetlandsData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">State Wetlands Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {renderAnalysisSummary(
                      stateWetlandsData?.analysis_summary,
                      "State wetlands analysis data is loading...",
                    )}
                  </p>
                </div>
              </div>

              {screenshots[activeTab] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">State Wetlands Distribution Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots[activeTab]} alt="State Wetlands Distribution Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-state-wetlands" />
                </div>
              )}

              {stateWetlandsData && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">State Wetlands Details</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      {stateWetlandsData?.features && stateWetlandsData.features.length > 0 ? (
                        <>
                          <strong>{stateWetlandsData.features.length}</strong> state wetland feature{stateWetlandsData.features.length !== 1 ? "s" : ""} identified within the analysis area.
                        </>
                      ) : (
                        <>
                          <strong>No</strong> state wetland features were identified within the analysis area.
                        </>
                      )}
                    </p>
                  </div>
                  {stateWetlandsData?.features && stateWetlandsData.features.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm table-auto border-collapse">
                        <thead>
                          <tr className="bg-muted/50">
                            <th className="p-2 text-left">Wetland Code</th>
                            <th className="p-2 text-left">Wetland Type</th>
                          </tr>
                        </thead>
                        <tbody>
                          {stateWetlandsData.features
                            .filter((f: any) => f.properties != null)
                            .map((f: any, i: number) => {
                              const p = f.properties;
                              return (
                                <tr key={i} className="border-t">
                                  <td className="p-2 font-medium">
                                    {p.wetland_code || p.wetlands_code || p.code || p.WETLAND_CODE || p.WETLANDS_CODE || p.CODE || p.attribute || p.ATTRIBUTE || p.wetland_id || p.WETLAND_ID || '-'}
                                  </td>
                                  <td className="p-2">{p.wetland_type || p.WETLAND_TYPE || p.type || p.TYPE || '-'}</td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === "fema" && (
        <div className="space-y-4">
          {femaData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{femaData.error}</p>
            </div>
          ) : (
            <>
              {(() => {
                const femaAcres = reportableAcres(
                  femaData?.total_acres ?? constraintMapData?.areasAcres?.floodlands,
                );
                const femaRows = (femaData?.features || []).filter((f: any) => {
                  const acres = reportableAcres(f?.properties?.areaAcres ?? f?.properties?.acres);
                  return f?.properties != null && acres >= 0.01;
                });
                const storedSummary = String(femaData?.analysis_summary || "");
                const femaSummary =
                  femaAcres < 0.01 && femaRows.length === 0
                    ? FEMA_ABSENCE_SUMMARY
                    : /0\.00/.test(storedSummary) && femaRows.length === 0
                      ? FEMA_ABSENCE_SUMMARY
                      : storedSummary;
                return (
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">FEMA Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {renderAnalysisSummary(
                      femaSummary,
                      "FEMA analysis data is loading...",
                    )}
                  </p>
                </div>
              </div>
                );
              })()}

              {screenshots[activeTab] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">FEMA Distribution Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots[activeTab]} alt="FEMA Distribution Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-fema" />
                </div>
              )}

              {femaData && (() => {
                const femaRows = (femaData.features || []).filter((f: any) => {
                  const acres = reportableAcres(f?.properties?.areaAcres ?? f?.properties?.acres);
                  return f?.properties != null && acres >= 0.01;
                });
                return (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">FEMA Floodlands Details</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      {femaRows.length > 0 ? (
                        <>
                          <strong>{femaRows.length}</strong> FEMA floodland feature{femaRows.length !== 1 ? "s" : ""} identified within the analysis area.
                        </>
                      ) : (
                        <>
                          <strong>No</strong> FEMA floodland features were identified within the analysis area.
                        </>
                      )}
                    </p>
                  </div>
                  {femaRows.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm table-auto border-collapse">
                        <thead>
                          <tr className="bg-muted/50">
                            <th className="p-2 text-left">Flood Zone</th>
                            <th className="p-2 text-left">Zone Type</th>
                            <th className="p-2 text-left">Acres</th>
                            <th className="p-2 text-left">(%) of Land</th>
                          </tr>
                        </thead>
                        <tbody>
                          {femaRows.map((f: any, i: number) => {
                              const p = f.properties;
                              const acres = reportableAcres(p.areaAcres ?? p.acres);
                              const totalAcres = constraintMapData?.areasAcres?.boundary || 1;
                              const percentage = totalAcres > 0 ? (acres / totalAcres * 100) : 0;
                              return (
                                <tr key={i} className="border-t">
                                  <td className="p-2 font-medium">{p.fld_zone || '-'}</td>
                                  <td className="p-2">{p.zone_subty || '-'}</td>
                                  <td className="p-2">{acres.toFixed(2)}</td>
                                  <td className="p-2">{percentage.toFixed(1)}%</td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
                );
              })()}
            </>
          )}
        </div>
      )}

      {activeTab === "te-species" && (
        <div className="space-y-4">
          {teSpeciesData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{teSpeciesData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">Threatened & Endangered Species Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {renderAnalysisSummary(
                      teSpeciesData?.analysis_summary,
                      "T&E Species analysis data is loading...",
                    )}
                  </p>
                </div>
              </div>

              {screenshots[activeTab] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">T&E Species Distribution Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots[activeTab]} alt="T&E Species Distribution Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-te-species" />
                </div>
              )}

              {teSpeciesData && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Critical Habitats Details</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      {teSpeciesData?.critical_habitats && teSpeciesData.critical_habitats.length > 0 ? (
                        <>
                          <strong>{teSpeciesData.critical_habitats.length}</strong> critical habitat area{teSpeciesData.critical_habitats.length !== 1 ? "s" : ""} identified within the analysis area.
                        </>
                      ) : (
                        <>
                          <strong>No</strong> critical habitat areas were identified within the analysis area.
                        </>
                      )}
                    </p>
                  </div>
                  {teSpeciesData?.critical_habitats && teSpeciesData.critical_habitats.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr className="border-b bg-muted/50">
                            <th className="text-left p-2 font-semibold">Common Name</th>
                            <th className="text-left p-2 font-semibold">Scientific Name</th>
                            <th className="text-left p-2 font-semibold">Species Code</th>
                            <th className="text-left p-2 font-semibold">VIP Code</th>
                            <th className="text-right p-2 font-semibold">Distance (miles)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {teSpeciesData.critical_habitats.map((habitat: any, index: number) => (
                            <tr key={index} className="border-b hover:bg-muted/50 transition-colors">
                              <td className="p-2 font-medium">{habitat.properties?.species || "Unknown Species"}</td>
                              <td className="p-2 text-sm italic">{habitat.properties?.scientific_name || "-"}</td>
                              <td className="p-2 text-sm">{habitat.properties?.spcode || "-"}</td>
                              <td className="p-2 text-sm">{habitat.properties?.vipcode || "-"}</td>
                              <td className="p-2 text-right">
                                {habitat.properties?.distance_miles !== undefined ? habitat.properties.distance_miles.toFixed(2) : "-"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === "archaeological" && (
        <div className="space-y-4">
          {archaeologicalData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{archaeologicalData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">Archaeological Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {renderAnalysisSummary(
                      archaeologicalData?.analysis_summary,
                      "Archaeological analysis data is loading...",
                    )}
                  </p>
                </div>
              </div>

              {archaeologicalNationalSites.length > 0 && screenshots["archaeological"] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">National Register of Historic Places Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots["archaeological"]} alt="National Register of Historic Places Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-archaeological" />
                </div>
              )}

              {archaeologicalStateSites.length > 0 && screenshots["archaeological-state"] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">State Historic Inventory Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots["archaeological-state"]} alt="State Historic Inventory Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-archaeological-state" />
                </div>
              )}

              {renderArchaeologicalTable("National Register of Historic Places", archaeologicalNationalSites)}
              {renderArchaeologicalTable("State Historic Inventory", archaeologicalStateSites)}
            </>
          )}
        </div>
      )}

      {activeTab === "conservation" && (
        <div className="space-y-4">
          {conservationData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{conservationData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">Conservation Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {renderAnalysisSummary(
                      conservationData?.analysis_summary,
                      "Conservation analysis data is loading...",
                    )}
                  </p>
                </div>
              </div>

              {screenshots[activeTab] && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Conservation Distribution Map</h4>
                  <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      <img src={screenshots[activeTab]} alt="Conservation Distribution Map" className="w-full h-full object-contain" />
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-conservation" />
                </div>
              )}

              {conservationData && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Conservation Easements Details</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      {conservationData?.conservation_features && conservationData.conservation_features.length > 0 ? (
                        <>
                          <strong>{conservationData.conservation_features.length}</strong> conservation easement{conservationData.conservation_features.length !== 1 ? 's' : ''} identified within the analysis area.
                        </>
                      ) : (
                        <>
                          <strong>No</strong> conservation easements were identified within the analysis area.
                        </>
                      )}
                    </p>
                  </div>

                  {conservationData?.conservation_features && conservationData.conservation_features.length > 0 && (() => {
                    const totalItems = conservationData.conservation_features.length;
                    const totalPages = Math.ceil(totalItems / conservationItemsPerPage);
                    const startIndex = (conservationCurrentPage - 1) * conservationItemsPerPage;
                    const endIndex = startIndex + conservationItemsPerPage;
                    const currentItems = conservationData.conservation_features.slice(startIndex, endIndex);

                    return (
                      <>
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse">
                            <thead>
                              <tr className="border-b bg-muted/50">
                                <th className="text-left p-2 font-semibold">Site Name</th>
                                <th className="text-left p-2 font-semibold">Holder</th>
                                <th className="text-left p-2 font-semibold">Purpose</th>
                                <th className="text-right p-2 font-semibold">Distance (miles)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {currentItems.map((easement: any, index: number) => (
                                <tr key={startIndex + index} className="border-b hover:bg-muted/50 transition-colors">
                                  <td className="p-2 font-medium">{easement.properties.site_name || 'Unknown Site'}</td>
                                  <td className="p-2 text-sm">{easement.properties.esmt_holder_name || '-'}</td>
                                  <td className="p-2 text-sm">
                                    <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                                      easement.properties.esmt_purpose === 'ENV' ? 'bg-green-100 text-green-800'
                                      : easement.properties.esmt_purpose === 'FARM' ? 'bg-yellow-100 text-yellow-800'
                                      : easement.properties.esmt_purpose === 'REC' ? 'bg-blue-100 text-blue-800'
                                      : easement.properties.esmt_purpose === 'FOR' ? 'bg-emerald-100 text-emerald-800'
                                      : easement.properties.esmt_purpose === 'HIST' ? 'bg-purple-100 text-purple-800'
                                      : easement.properties.esmt_purpose === 'SCE' ? 'bg-pink-100 text-pink-800'
                                      : easement.properties.esmt_purpose === 'RAN' ? 'bg-orange-100 text-orange-800'
                                      : 'bg-gray-100 text-gray-800'
                                    }`}>
                                      {easement.properties.esmt_purpose || 'UNK'}
                                    </span>
                                  </td>
                                  <td className="p-2 text-right">
                                    {easement.properties.distance_miles !== undefined ? easement.properties.distance_miles.toFixed(2) : '-'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {totalPages > 1 && (
                          <div className="flex items-center justify-between pt-4">
                            <div className="text-sm text-muted-foreground">
                              Showing {startIndex + 1}-{Math.min(endIndex, totalItems)} of {totalItems} easements
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setConservationCurrentPage(Math.max(1, conservationCurrentPage - 1))}
                                disabled={conservationCurrentPage === 1}
                              >
                                Previous
                              </Button>
                              <span className="text-sm px-3 py-1 bg-muted rounded">
                                {conservationCurrentPage} of {totalPages}
                              </span>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setConservationCurrentPage(Math.min(totalPages, conservationCurrentPage + 1))}
                                disabled={conservationCurrentPage === totalPages}
                              >
                                Next
                              </Button>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {DATASET_TABS.map((tab) => {
        const analysis = data?.[tab.block];
        return activeTab === tab.id && analysis ? (
          <DatasetTab
            key={tab.id}
            tab={tab}
            analysis={analysis}
            screenshot={screenshots[tab.id]}
            renderSummary={renderAnalysisSummary}
          />
        ) : null;
      })}

      {activeTab === "land-cover" && (
        <div className="space-y-4">
          {landCoverData?.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{landCoverData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">Land Cover Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {landCoverData?.analysis_summary || "Land cover analysis data is loading..."}
                  </p>
                </div>
              </div>

              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h4 className="font-semibold">Land Cover Map</h4>
                <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                  <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                    {screenshots[activeTab] ? (
                      <img src={screenshots[activeTab]} alt="Land Cover Map" className="w-full h-full object-contain" />
                    ) : (
                      <p className="text-muted-foreground">No Map Available</p>
                    )}
                  </div>
                </div>
                <Legend tabId="environmental-due-diligence-land-cover" />
              </div>

              {landCoverData?.classes && landCoverData.classes.length > 0 && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Land Cover Classes</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      <strong>{landCoverData.total_acres?.toFixed?.(2) ?? landCoverData.total_acres}</strong> acres classified inside the project boundary.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm table-auto border-collapse">
                      <thead>
                        <tr className="bg-muted/50">
                          <th className="p-2 text-left">Class</th>
                          <th className="p-2 text-right">Acres</th>
                          <th className="p-2 text-right">Percent</th>
                        </tr>
                      </thead>
                      <tbody>
                        {landCoverData.classes.map((row) => (
                          <tr key={row.class_code} className="border-t">
                            <td className="p-2 font-medium">
                              <span className="inline-block w-3 h-3 rounded-sm mr-2 align-middle" style={{ backgroundColor: row.color }} />
                              {row.class_name}
                            </td>
                            <td className="p-2 text-right">{row.acres.toFixed(2)}</td>
                            <td className="p-2 text-right">{row.percentage.toFixed(1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === "cropland" && croplandData && (
        <div className="space-y-4">
          {croplandData.error ? (
            <div className="bg-destructive/10 p-4 rounded-lg border border-destructive/20">
              <p className="text-sm text-destructive">{croplandData.error}</p>
            </div>
          ) : (
            <>
              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h3 className="text-lg font-semibold text-foreground">Cropland Analysis</h3>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <p className="text-sm leading-relaxed text-foreground">
                    {croplandData?.analysis_summary || "Cropland analysis data is loading..."}
                  </p>
                </div>
              </div>

              <div className="bg-muted p-4 rounded-lg space-y-4">
                <h4 className="font-semibold">Cropland Map</h4>
                <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                  <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                    {screenshots[activeTab] ? (
                      <img src={screenshots[activeTab]} alt="Cropland Map" className="w-full h-full object-contain" />
                    ) : (
                      <p className="text-muted-foreground">No Map Available</p>
                    )}
                  </div>
                </div>
                <Legend tabId="environmental-due-diligence-cropland" />
              </div>

              {croplandData?.classes && croplandData.classes.length > 0 && (
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Cropland Classes</h4>
                  <div className="bg-muted/50 p-4 rounded-lg mb-4">
                    <p className="text-sm text-muted-foreground">
                      <strong>{croplandData.total_acres?.toFixed?.(2) ?? croplandData.total_acres}</strong> acres classified inside the project boundary.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm table-auto border-collapse">
                      <thead>
                        <tr className="bg-muted/50">
                          <th className="p-2 text-left">Class</th>
                          <th className="p-2 text-right">Acres</th>
                          <th className="p-2 text-right">Percent</th>
                        </tr>
                      </thead>
                      <tbody>
                        {croplandData.classes.map((row) => (
                          <tr key={row.class_code} className="border-t">
                            <td className="p-2 font-medium">
                              <span className="inline-block w-3 h-3 rounded-sm mr-2 align-middle" style={{ backgroundColor: row.color }} />
                              {row.class_name}
                            </td>
                            <td className="p-2 text-right">{row.acres.toFixed(2)}</td>
                            <td className="p-2 text-right">{row.percentage.toFixed(1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
