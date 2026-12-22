import React, { useState, useEffect } from "react";
import { ShimmerEffect } from "../components/shimmer";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Legend } from "../components/Legend";
import { Button } from "@/components/ui/button";
import { useReportStore } from '../../../stores/reportStore';
import { useTabContext } from '../contexts/TabContext';
import { EnvironmentalAnalysisData, ConstraintMapApiData } from '../types/reportSectionTypes';
import { ErrorDisplay } from '../components/ErrorDisplay';
import { archaeologicalExtraColumns, historicColumnValue, historicSiteAddress } from '../utils/archaeologicalTable';

export const EnvironmentalDueDiligence: React.FC = () => {
  const sections = useReportStore((state) => state.reportData.sections);
  const screenshots = useReportStore((state) => state.reportData.screenshots) as Record<string, string>;
  
  // Get environmental due diligence data from store
  const sectionData = sections['environmental_due_diligence'];
  const environmentalData = sectionData?.data as EnvironmentalAnalysisData;

  // Get constraint map data for boundary total acres
  const constraintMapSectionData = sections['constraint_map_analysis'];
  const constraintMapData = constraintMapSectionData?.data as ConstraintMapApiData;

  const [selectedTab, setSelectedTab] = useState("federal-wetlands");
  const { setCurrentTab } = useTabContext();

  const federalWetlandsData = environmentalData?.federal_wetlands_analysis;
  const stateWetlandsData = environmentalData?.state_wetlands_analysis;
  const femaData = environmentalData?.fema_analysis;
  const teSpeciesData = environmentalData?.te_species_analysis;
  const archaeologicalData = environmentalData?.archaeological_analysis;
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
                  <td className="p-2 font-medium">
                    {site.properties.resource_name || "Unnamed Property"}
                  </td>
                  <td className="p-2 text-sm">
                    {historicSiteAddress(site.properties)}
                  </td>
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
                    {site.properties.distance_miles !== undefined
                      ? site.properties.distance_miles.toFixed(1)
                      : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };
  const conservationData = environmentalData?.conservation_analysis;
  const landCoverData = environmentalData?.land_cover_analysis;
  const croplandData = environmentalData?.cropland_analysis;

  const [conservationCurrentPage, setConservationCurrentPage] = useState(1);
  const conservationItemsPerPage = 10;

  const handleTabChange = (tab: string) => {
    setSelectedTab(tab);
    setCurrentTab(tab); // Update the global tab context
  };

  // Set default tab when component mounts
  useEffect(() => {
    setCurrentTab('federal-wetlands');
  }, [setCurrentTab]);

  if (!environmentalData) {
    return <ShimmerEffect />;
  }



  return (
    <div className="space-y-4">
      <Tabs
        value={selectedTab}
        onValueChange={(value) => {
          const tab = value as 'federal-wetlands' | 'state-wetlands' | 'fema' | 'te-species' | 'archaeological' | 'conservation' | 'land-cover' | 'cropland';
          setSelectedTab(tab);
          handleTabChange(tab);
        }}
        className="w-full"
      >
        <TabsList className="flex w-full justify-between gap-0.5 p-1">
          <TabsTrigger value="federal-wetlands" className="flex-1 px-1 py-1 text-sm">
            Federal Wetlands
          </TabsTrigger>
          <TabsTrigger value="state-wetlands" className="flex-1 px-1 py-1 text-sm">
            State Wetlands
          </TabsTrigger>
          <TabsTrigger value="fema" className="flex-1 px-1 py-1 text-sm">
            FEMA
          </TabsTrigger>
          <TabsTrigger value="te-species" className="flex-1 px-1 py-1 text-sm">
            T&E Species
          </TabsTrigger>
          <TabsTrigger value="archaeological" className="flex-1 px-1 py-1 text-sm">
            Archaeological
          </TabsTrigger>
          <TabsTrigger value="conservation" className="flex-1 px-1 py-1 text-sm">
            Conservation
          </TabsTrigger>
          <TabsTrigger value="land-cover" className="flex-1 px-1 py-1 text-sm">
            Land Cover
          </TabsTrigger>
          {croplandData && (
            <TabsTrigger value="cropland" className="flex-1 px-1 py-1 text-sm">
              Cropland
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="federal-wetlands" className="mt-4">
          <div className="space-y-4">
            {/* Error Display */}
            {federalWetlandsData?.error ? (
              <ErrorDisplay error={federalWetlandsData.error} />
            ) : (
              <>
                {/* Federal Wetlands Header and Description */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h3 className="text-lg font-semibold text-foreground">
                    Federal Wetlands Analysis
                  </h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed text-foreground">
                      {federalWetlandsData?.analysis_summary || "Federal wetlands analysis data is loading..."}
                    </p>
                  </div>
                </div>

                {/* Map Screenshot Section */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Federal Wetlands Distribution Map</h4>

                  <div
                    className="relative w-full"
                    style={{ paddingBottom: "56.25%" }}
                  >
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      {screenshots[selectedTab] ? (
                        <img
                          src={screenshots[selectedTab]}
                          alt="Federal Wetlands Distribution Map"
                          className="w-full h-full object-contain "
                        />
                      ) : (
                        <p className="text-muted-foreground">No Map Available</p>
                      )}
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-federal-wetlands" />
                </div>

                {/* Federal Wetlands Detail Table */}
                {federalWetlandsData?.features && federalWetlandsData.features.length > 0 && (
                  <div className="bg-muted p-4 rounded-lg space-y-4">
                    <h4 className="font-semibold">Federal Wetlands Details</h4>
                    <div className="bg-muted/50 p-4 rounded-lg mb-4">
                      <p className="text-sm text-muted-foreground">
                        <strong>{federalWetlandsData.features.length}</strong> federal wetland feature
                        {federalWetlandsData.features.length !== 1 ? "s" : ""} identified within the analysis area.
                      </p>
                    </div>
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
                                    {p.wetland_code || p.wetlands_code || p.code || p.WETLAND_CODE || p.WETLANDS_CODE || p.CODE || 
                                     p.attribute || p.ATTRIBUTE || p.wetland_id || p.WETLAND_ID || '-'}
                                  </td>
                                  <td className="p-2">{p.wetland_type || p.WETLAND_TYPE || p.type || p.TYPE || '-'}</td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="state-wetlands" className="mt-4">
          <div className="space-y-4">
            {/* Error Display */}
            {stateWetlandsData?.error ? (
              <ErrorDisplay error={stateWetlandsData.error} />
            ) : (
              <>
                {/* State Wetlands Header and Description */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h3 className="text-lg font-semibold text-foreground">
                    State Wetlands Analysis
                  </h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed text-foreground">
                      {stateWetlandsData?.analysis_summary || "State wetlands analysis data is loading..."}
                    </p>
                  </div>
                </div>

                {/* Map Screenshot Section */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">State Wetlands Distribution Map</h4>

                  <div
                    className="relative w-full"
                    style={{ paddingBottom: "56.25%" }}
                  >
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      {screenshots[selectedTab] ? (
                        <img
                          src={screenshots[selectedTab]}
                          alt="State Wetlands Distribution Map"
                          className="w-full h-full object-contain "
                        />
                      ) : (
                        <p className="text-muted-foreground">No Map Available</p>
                      )}
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-state-wetlands" />
                </div>

                {/* State Wetlands Detail Table */}
                {stateWetlandsData?.features && stateWetlandsData.features.length > 0 && (
                  <div className="bg-muted p-4 rounded-lg space-y-4">
                    <h4 className="font-semibold">State Wetlands Details</h4>
                    <div className="bg-muted/50 p-4 rounded-lg mb-4">
                      <p className="text-sm text-muted-foreground">
                        <strong>{stateWetlandsData.features.length}</strong> state wetland feature
                        {stateWetlandsData.features.length !== 1 ? "s" : ""} identified within the analysis area.
                      </p>
                    </div>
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
                                    {p.wetland_code || p.wetlands_code || p.code || p.WETLAND_CODE || p.WETLANDS_CODE || p.CODE || 
                                     p.attribute || p.ATTRIBUTE || p.wetland_id || p.WETLAND_ID || '-'}
                                  </td>
                                  <td className="p-2">{p.wetland_type || p.WETLAND_TYPE || p.type || p.TYPE || '-'}</td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="fema" className="mt-4">
          <div className="space-y-4">
            {/* Error Display */}
            {femaData?.error ? (
              <ErrorDisplay error={femaData.error} />
            ) : (
              <>
                {/* FEMA Header and Description */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h3 className="text-lg font-semibold text-foreground">
                    FEMA Analysis
                  </h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed text-foreground">
                      {femaData?.analysis_summary || "FEMA analysis data is loading..."}
                    </p>
                  </div>
                </div>

                {/* Map Screenshot Section */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">FEMA Distribution Map</h4>

                  <div
                    className="relative w-full"
                    style={{ paddingBottom: "56.25%" }}
                  >
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      {screenshots[selectedTab] ? (
                        <img
                          src={screenshots[selectedTab]}
                          alt="FEMA Distribution Map"
                          className="w-full h-full object-contain "
                        />
                      ) : (
                        <p className="text-muted-foreground">No Map Available</p>
                      )}
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-fema" />
                </div>

                {/* FEMA Floodlands Detail Table */}
                {femaData?.features && femaData.features.length > 0 && (
                  <div className="bg-muted p-4 rounded-lg space-y-4">
                    <h4 className="font-semibold">FEMA Floodlands Details</h4>
                    <div className="bg-muted/50 p-4 rounded-lg mb-4">
                      <p className="text-sm text-muted-foreground">
                        <strong>{femaData.features.length}</strong> FEMA floodland feature
                        {femaData.features.length !== 1 ? "s" : ""} identified within the analysis area.
                      </p>
                    </div>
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
                          {femaData.features
                            .filter((f: any) => f.properties != null)
                            .map((f: any, i: number) => {
                              const p = f.properties;
                              const acres = p.areaAcres || 0;
                              const totalAcres = constraintMapData?.areasAcres?.boundary || 1;
                              const percentage = totalAcres > 0 ? (acres / totalAcres * 100) : 0;
                              
                              return (
                                <tr key={i} className="border-t">
                                  <td className="p-2 font-medium">
                                    {p.fld_zone || '-'}
                                  </td>
                                  <td className="p-2">{p.zone_subty || '-'}</td>
                                  <td className="p-2">{acres.toFixed(2)}</td>
                                  <td className="p-2">{percentage.toFixed(1)}%</td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="te-species" className="mt-4">
          <div className="space-y-4">
            {/* Error Display */}
            {teSpeciesData?.error ? (
              <ErrorDisplay error={teSpeciesData.error} />
            ) : (
              <>
                {/* T&E Species Header and Description */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h3 className="text-lg font-semibold text-foreground">
                    Threatened & Endangered Species Analysis
                  </h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed text-foreground">
                      {teSpeciesData?.analysis_summary || "T&E Species analysis data is loading..."}
                    </p>
                  </div>
                </div>

                {/* Map Screenshot Section */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">T&E Species Distribution Map</h4>

                  <div
                    className="relative w-full"
                    style={{ paddingBottom: "56.25%" }}
                  >
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      {screenshots[selectedTab] ? (
                        <img
                          src={screenshots[selectedTab]}
                          alt="T&E Species Distribution Map"
                          className="w-full h-full object-contain "
                        />
                      ) : (
                        <p className="text-muted-foreground">No Map Available</p>
                      )}
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-te-species" />
                </div>

                {teSpeciesData?.critical_habitats && teSpeciesData.critical_habitats.length > 0 && (
                  <div className="bg-muted p-4 rounded-lg space-y-4">
                    <h4 className="font-semibold">Critical Habitats Details</h4>
                    <div className="bg-muted/50 p-4 rounded-lg mb-4">
                      <p className="text-sm text-muted-foreground">
                        <strong>{teSpeciesData.critical_habitats.length}</strong>{" "}
                        critical habitat area
                        {teSpeciesData.critical_habitats.length !== 1
                          ? "s"
                          : ""}{" "}
                        identified within the analysis area.
                      </p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr className="border-b bg-muted/50">
                            <th className="text-left p-2 font-semibold">
                              Common Name
                            </th>
                            <th className="text-left p-2 font-semibold">
                              Scientific Name
                            </th>
                            <th className="text-left p-2 font-semibold">
                              Species Code
                            </th>
                            <th className="text-left p-2 font-semibold">
                              VIP Code
                            </th>
                            <th className="text-right p-2 font-semibold">
                              Distance (miles)
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {teSpeciesData.critical_habitats.map((habitat, index) => (
                            <tr
                              key={index}
                              className="border-b hover:bg-muted/50 transition-colors"
                            >
                              <td className="p-2 font-medium">
                                {habitat.properties?.species || "Unknown Species"}
                              </td>
                              <td className="p-2 text-sm italic">
                                {habitat.properties?.scientific_name || "-"}
                              </td>
                              <td className="p-2 text-sm">
                                {habitat.properties?.spcode || "-"}
                              </td>
                              <td className="p-2 text-sm">
                                {habitat.properties?.vipcode || "-"}
                              </td>
                              <td className="p-2 text-right">
                                {habitat.properties?.distance_miles !== undefined
                                  ? habitat.properties.distance_miles.toFixed(2)
                                  : "-"}
                              </td>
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
        </TabsContent>

        <TabsContent value="archaeological" className="mt-4">
          <div className="space-y-4">
            {/* Error Display */}
            {archaeologicalData?.error ? (
              <ErrorDisplay error={archaeologicalData.error} />
            ) : (
              <>
                {/* Archaeological Header and Description */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h3 className="text-lg font-semibold text-foreground">
                    Archaeological Analysis
                  </h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed text-foreground">
                      {archaeologicalData?.analysis_summary || "Archaeological analysis data is loading..."}
                    </p>
                  </div>
                </div>

                {archaeologicalNationalSites.length > 0 && screenshots["archaeological"] && (
                  <div className="bg-muted p-4 rounded-lg space-y-4">
                    <h4 className="font-semibold">National Register of Historic Places Map</h4>
                    <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
                      <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                        <img
                          src={screenshots["archaeological"]}
                          alt="National Register of Historic Places Map"
                          className="w-full h-full object-contain "
                        />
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
                        <img
                          src={screenshots["archaeological-state"]}
                          alt="State Historic Inventory Map"
                          className="w-full h-full object-contain "
                        />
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
        </TabsContent>

        <TabsContent value="conservation" className="mt-4">
          <div className="space-y-4">
            {/* Error Display */}
            {conservationData?.error ? (
              <ErrorDisplay error={conservationData.error} />
            ) : (
              <>
                {/* Conservation Header and Description */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h3 className="text-lg font-semibold text-foreground">
                    Conservation Analysis
                  </h3>
                  <div className="bg-muted/50 p-4 rounded-lg">
                    <p className="text-sm leading-relaxed text-foreground">
                      {conservationData?.analysis_summary || "Conservation analysis data is loading..."}
                    </p>
                  </div>
                </div>

                {/* Map Screenshot Section */}
                <div className="bg-muted p-4 rounded-lg space-y-4">
                  <h4 className="font-semibold">Conservation Distribution Map</h4>

                  <div
                    className="relative w-full"
                    style={{ paddingBottom: "56.25%" }}
                  >
                    <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                      {screenshots[selectedTab] ? (
                        <img
                          src={screenshots[selectedTab]}
                          alt="Conservation Distribution Map"
                          className="w-full h-full object-contain "
                        />
                      ) : (
                        <p className="text-muted-foreground">No Map Available</p>
                      )}
                    </div>
                  </div>
                  <Legend tabId="environmental-due-diligence-conservation" />
                </div>
                {/* Conservation Easements Details */}
                {conservationData?.conservation_features && conservationData.conservation_features.length > 0 && (
                  <div className="bg-muted p-4 rounded-lg space-y-4">
                    <h4 className="font-semibold">Conservation Easements Details</h4>
                    <div className="bg-muted/50 p-4 rounded-lg mb-4">
                      <p className="text-sm text-muted-foreground">
                        <strong>{conservationData.conservation_features.length}</strong> conservation easement{conservationData.conservation_features.length !== 1 ? 's' : ''} identified within the analysis area.
                      </p>
                    </div>
                    
                    {(() => {
                      // Calculate pagination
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
                                {currentItems.map((easement, index) => (
                                  <tr key={startIndex + index} className="border-b hover:bg-muted/50 transition-colors">
                                    <td className="p-2 font-medium">{easement.properties.site_name || 'Unknown Site'}</td>
                                    <td className="p-2 text-sm">{easement.properties.esmt_holder_name || '-'}</td>
                                    <td className="p-2 text-sm">
                                      <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                                        easement.properties.esmt_purpose === 'ENV'
                                          ? 'bg-green-100 text-green-800'
                                          : easement.properties.esmt_purpose === 'FARM'
                                          ? 'bg-yellow-100 text-yellow-800'
                                          : easement.properties.esmt_purpose === 'REC'
                                          ? 'bg-blue-100 text-blue-800'
                                          : easement.properties.esmt_purpose === 'FOR'
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : easement.properties.esmt_purpose === 'HIST'
                                          ? 'bg-purple-100 text-purple-800'
                                          : easement.properties.esmt_purpose === 'SCE'
                                          ? 'bg-pink-100 text-pink-800'
                                          : easement.properties.esmt_purpose === 'RAN'
                                          ? 'bg-orange-100 text-orange-800'
                                          : 'bg-gray-100 text-gray-800'
                                      }`}>
                                        {easement.properties.esmt_purpose || 'UNK'}
                                      </span>
                                    </td>
                                    <td className="p-2 text-right">
                                      {easement.properties.distance_miles !== undefined 
                                        ? easement.properties.distance_miles.toFixed(2) 
                                        : '-'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>

                          {/* Pagination Controls */}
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
        </TabsContent>

        <TabsContent value="land-cover" className="mt-4">
          <div className="space-y-4">
            {landCoverData?.error ? (
              <ErrorDisplay error={landCoverData.error} />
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
                      {screenshots[selectedTab] ? (
                        <img src={screenshots[selectedTab]} alt="Land Cover Map" className="w-full h-full object-contain" />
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
        </TabsContent>

        {croplandData && (
        <TabsContent value="cropland" className="mt-4">
          <div className="space-y-4">
            {croplandData.error ? (
              <ErrorDisplay error={croplandData.error} />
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
                      {screenshots[selectedTab] ? (
                        <img src={screenshots[selectedTab]} alt="Cropland Map" className="w-full h-full object-contain" />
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
        </TabsContent>
        )}
      </Tabs>
    </div>
  );
};
