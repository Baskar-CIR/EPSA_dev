import React, { useState, useEffect } from 'react';
import { ShimmerEffect } from '../components/shimmer';
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReportStore } from '../../../stores/reportStore';
import { useTabContext } from '../contexts/TabContext';
import { energyCommunityFillColor, energyCommunityStatusMessage } from '../utils/energyCommunityMapUtils';
import {
  STATE_OPPORTUNITY_ZONE_DESCRIPTION,
  stateOpportunityZoneSummary,
} from '../utils/stateOpportunityZoneSummary';
// Consumes split payload provided by backend stream: { lowIncome: FC, energyCommunity: FC }

interface FeatureProperties {
  layer_name: string;
  [key: string]: any;
}

interface Feature {
  properties: FeatureProperties;
}

export const FinancialIncentives: React.FC = () => {
  const sections = useReportStore((state) => state.reportData.sections);
  const screenshots = useReportStore((state) => state.reportData.screenshots) as Record<string, string>;
  const [financialTab, setFinancialTab] = useState<"low-income" | "energy-community" | "opportunity-zones">("low-income");
  const { setCurrentTab } = useTabContext();

  useEffect(() => {
    setCurrentTab('low-income');
  }, [setCurrentTab]);

  // Get financial incentives split data from store
  const sectionData = sections['financial_incentives'];
  const fiData = sectionData?.data as any | undefined;
  const lowIncomeFC = fiData?.lowIncome?.features as Feature[] | undefined;
  const energyCommunityFC = fiData?.energyCommunity?.features as any[] | undefined;
  const opportunityZonesFC = fiData?.opportunityZones?.features as any[] | undefined;
  const stateOpportunityZonesFC = fiData?.stateOpportunityZones?.features as any[] | undefined;

  if (!fiData || (!lowIncomeFC && !energyCommunityFC && !opportunityZonesFC && !stateOpportunityZonesFC)) {
    return <ShimmerEffect />;
  }

  // Financial Incentives layer definitions
  const lowIncomeLayers = [
    "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County",
    "Additional Selection Criteria  Geographic Option 1  CEJST Energy",
    "Category_1_Eligibility_from_20240901_through"
  ];

  // Energy Community legend uses symbology values present in data

  const financialIncentivesColorMap: Record<string, string> = {
    // Low-Income Community Analysis 
    "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County": "#814b94", // deep lavender
    "Additional Selection Criteria  Geographic Option 1  CEJST Energy": "#d3c3dd", // light lavender
    "Category_1_Eligibility_from_20240901_through": "#84b69a", // sage green

    // Energy Community Analysis
    "Likely Qualifies": "#99E2C1",
    "Potentially Qualifies": "#F9E39A",
    "Unlikely to Qualify": "#FF0000",

    "Federal Opportunity Zones": "#6DE1D2",
    "State Opportunity Zones": "#3B82F6",
  };

  const handleTabChange = (tab: string) => {
    setFinancialTab(tab as "low-income" | "energy-community" | "opportunity-zones");
    setCurrentTab(tab);
  };

  const getDisplayName = (layer: string) => {
    const displayNameMap: Record<string, string> = {
      "Category_1_Eligibility_from_20240901_through": "Category 1 Eligibility",
      // Add more mappings if needed
    };
    return displayNameMap[layer] || layer.replace(/_/g, ' ');
  };
  
  const formatLayerNames = (layers: string[]) => {
    const formatted = layers.map(l => getDisplayName(l));
    if (formatted.length === 0) return 'no qualifying layers';
    if (formatted.length === 1) return formatted[0];
    if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`;
    return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`;
  };
  
  // Get layer names based on current tab
  const getCurrentTabLayerNames = () => {
    if (financialTab === 'low-income') {
      return Array.from(
        new Set(
          (lowIncomeFC || [])
            .filter(f => lowIncomeLayers.includes(f.properties.layer_name))
            .map(f => f.properties.layer_name)
        )
      ) as string[];
    } else if (financialTab === 'energy-community') {
      // For EC tab, show unique symbology categories present
      const symSet = new Set<string>();
      (energyCommunityFC || []).forEach((f: any) => {
        const s = String(f?.properties?.symbology || '').trim();
        if (s) symSet.add(s);
      });
      return Array.from(symSet);
    } else if (financialTab === 'opportunity-zones') {
      return ['Federal Opportunity Zones'];
    }
    return [];
  };

  const currentTabLayerNames = getCurrentTabLayerNames();
  // Dynamic EC message based on symbology present
  const ecStatusMessage = energyCommunityStatusMessage(currentTabLayerNames);

  return (
    <div className="space-y-4">
    <Tabs
      defaultValue="low-income"
      value={financialTab}
      onValueChange={handleTabChange}
      className="w-full"
    >
      <TabsList className="w-full">
        <TabsTrigger value="low-income">Low-Income Community Analysis</TabsTrigger>
        <TabsTrigger value="energy-community">Energy Community Analysis</TabsTrigger>
        <TabsTrigger value="opportunity-zones">Opportunity Zones</TabsTrigger>
      </TabsList>

      <TabsContent value="low-income" className="mt-4">
      <div className="space-y-4">
      <div className="bg-muted p-4 rounded-lg space-y-4">
        <h3 className="text-lg font-semibold text-foreground">Low-Income Community Analysis</h3>
            <div className="mb-4 text-sm">
              The Inflation Reduction Act, enacted in 2022, introduced substantial changes to clean energy and climate policy, 
              including modifications to tax incentives such as the Production Tax Credit (PTC) and Investment Tax Credit (ITC). 
              These changes aim to promote investment in low-income areas by providing bonus credits for projects located in energy 
              communities, low-income neighborhoods, and Tribal lands. The legislation also supports job creation by offering 
              incentives for projects that pay prevailing wages, utilize apprenticeships, and incorporate domestically produced 
              materials such as steel and iron.<br /><br />
              Under the provisions for energy storage facilities located in connection with the Low-Income Communities program, 
              facilities with a maximum net output of less than 5 MW that qualify as energy storage technology are eligible for 
              an additional 10% investment tax credit.<br /><br />
              <b>As per the Low-Income Community Map, the proposed site falls under the category of {
                formatLayerNames(currentTabLayerNames.map(getDisplayName))
              }.</b>
            </div>
            </div>
            <div className="bg-muted p-4 rounded-lg space-y-4">
            <div className="relative w-full mb-4" style={{ paddingBottom: '56.25%' }}>
              <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                {screenshots && screenshots['low-income'] ? (
                  <img
                    src={screenshots['low-income']}
                    alt="Low-Income Community Analysis Map"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <p className="text-muted-foreground">No Map Available</p>
                )}
              </div>
            </div>
            {/* Color legend for current tab layers */}
            <div className="flex flex-col gap-2 mt-4">
              {currentTabLayerNames.map(layer => (
                <div key={layer} className="flex items-center gap-2">
                  <span
                    className="inline-block w-4 h-4 rounded"
                    style={{ backgroundColor: financialIncentivesColorMap[layer] }}
                  />
                  <span className="text-white text-sm font-normal" style={{ fontFamily: 'inherit' }}>
                    {getDisplayName(layer)}
                  </span>
                </div>
              ))}
            </div>
            </div>
          </div>
      </TabsContent>

      <TabsContent value="energy-community" className="mt-4">
      <div className="space-y-4 ">
      <div className="bg-muted p-4 rounded-lg space-y-4">
        <h3 className="text-lg font-semibold text-foreground">Energy Community</h3>
        <div className="mb-4 text-sm">
          The Inflation Reduction Act of 2022 defines an energy community as either:<br /><br />
          • a brownfield site, or<br />
          • metropolitan statistical area or nonmetropolitan statistical area which has 0.17% or greater direct employment or at least 25% of local tax revenues related to the extraction, processing, transport or storage of coal, oil or natural gas, and has an unemployment rate greater than the national average unemployment rate for the previous year, or<br />
          • a community which is in proximity to a coal mine which has closed after Dec. 31, 1999, or in proximity to a coal-fired electric generating unit that was retired after Dec. 31, 2009. A closed coal mine or retired coal-fired electric generating unit must have been closed within the census tract, or in a directly adjacent tract.<br /><br />
          {ecStatusMessage && (<b>{ecStatusMessage}</b>)}
        </div>
        
        </div>
        <div className="bg-muted p-4 rounded-lg space-y-4">
        <div className="relative w-full mb-4" style={{ paddingBottom: '56.25%' }}>
          <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
            {screenshots && screenshots['energy-community'] ? (
              <img
                src={screenshots['energy-community']}
                alt="Energy Community Analysis Map"
                className="w-full h-full object-contain"
              />
            ) : (
              <p className="text-muted-foreground">No Map Available</p>
            )}
          </div>
        </div>
        {/* Color legend for current tab layers */}
        <div className="flex flex-col gap-2 mt-4">
          {currentTabLayerNames.map(layer => (
            <div key={layer} className="flex items-center gap-2">
              <span
                className="inline-block w-4 h-4 rounded"
                style={{ backgroundColor: energyCommunityFillColor(layer, financialIncentivesColorMap[layer]) }}
              />
              <span
                className="text-white text-sm font-normal"
                style={{ fontFamily: 'inherit' }}
              >
                {getDisplayName(layer)}
              </span>
            </div>
          ))}
        </div>
        </div>
        </div>
      </TabsContent>

      <TabsContent value="opportunity-zones" className="mt-4">
      <div className="space-y-4">
      <div className="bg-muted p-4 rounded-lg space-y-4">
        <h3 className="text-lg font-semibold text-foreground">Opportunity Zones</h3>
        <div className="mb-4 text-sm">
          <strong>Opportunity Zones</strong><br />
          Established by the Tax Cuts and Jobs Act of 2017, Opportunity Zones aim
          to revitalize economically distressed communities across the United States. These designated areas offer 
          significant tax incentives to attract investments in real estate development, businesses, and infrastructure 
          projects. By incentivizing qualified investments, Opportunity Zones aim to spur economic development, create 
          jobs, and ultimately improve the lives of residents in these underserved communities.<br /><br />
          <b>The subject location {opportunityZonesFC && opportunityZonesFC.length > 0 
            ? (() => {
                const zoneNames = opportunityZonesFC
                  .map((f: any) => f.properties?.name)
                  .filter((name: any) => name)
                  .filter((name: string, index: number, arr: string[]) => arr.indexOf(name) === index); // unique
                const zoneName = zoneNames.length > 0 ? zoneNames[0] : null;
                const additionalInfo = opportunityZonesFC.length > 1 
                  ? ` (and ${opportunityZonesFC.length - 1} other zone${opportunityZonesFC.length - 1 > 1 ? 's' : ''})`
                  : '';
                return zoneName 
                  ? `falls within ${zoneName}${additionalInfo} and thus qualifies for the New Markets Tax Credit.`
                  : `falls within ${opportunityZonesFC.length} designated Opportunity Zone${opportunityZonesFC.length > 1 ? 's' : ''} and thus qualifies for the New Markets Tax Credit.`;
              })()
            : 'does not fall within a designated Opportunity Zone.'}</b>
        </div>
        <div className="text-sm">
          <strong>State Opportunity Zones</strong>
          <p className="mt-2">{STATE_OPPORTUNITY_ZONE_DESCRIPTION}</p>
          <p className="mt-2 font-semibold">
            {stateOpportunityZoneSummary(stateOpportunityZonesFC, fiData?.stateOpportunityZonesError)}
          </p>
        </div>
        {/* Additional Opportunity Zone Details */}
        {opportunityZonesFC && opportunityZonesFC.length > 0 && (
          <div className="mt-4 p-3 bg-muted/50 rounded-lg border">
            <h4 className="text-sm font-semibold mb-2">Opportunity Zone Details:</h4>
            <div className="space-y-1 text-xs">
              {(() => {
                const firstZone = opportunityZonesFC[0]?.properties;
                const details: Array<{label: string, value: any}> = [];
                
                if (firstZone?.census_tract_fips) {
                  details.push({ label: 'Census Tract FIPS', value: firstZone.census_tract_fips });
                }
                if (firstZone?.state) {
                  details.push({ label: 'State', value: firstZone.state });
                }
                if (firstZone?.county) {
                  details.push({ label: 'County', value: firstZone.county });
                }
                if (firstZone?.metro_designation) {
                  details.push({ label: 'Metro Designation', value: firstZone.metro_designation });
                }
                if (firstZone?.total_population !== undefined && firstZone?.total_population !== null) {
                  details.push({ label: 'Total Population', value: firstZone.total_population.toLocaleString() });
                }
                if (firstZone?.poverty_rate !== undefined && firstZone?.poverty_rate !== null) {
                  details.push({ label: 'Poverty Rate', value: `${(firstZone.poverty_rate * 100).toFixed(1)}%` });
                }
                if (firstZone?.median_family_income !== undefined && firstZone?.median_family_income !== null) {
                  details.push({ label: 'Median Family Income', value: `$${firstZone.median_family_income.toLocaleString()}` });
                }
                if (firstZone?.unemployment_rate !== undefined && firstZone?.unemployment_rate !== null) {
                  details.push({ label: 'Unemployment Rate', value: `${(firstZone.unemployment_rate * 100).toFixed(1)}%` });
                }
                
                return details.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2">
                    {details.map((detail, idx) => (
                      <div key={idx}>
                        <span className="font-medium">{detail.label}:</span> <span>{detail.value}</span>
                      </div>
                    ))}
                  </div>
                ) : null;
              })()}
              {opportunityZonesFC.length > 1 && (
                <div className="mt-2 text-xs text-muted-foreground">
                  Note: {opportunityZonesFC.length} opportunity zones intersect this location.
                </div>
              )}
            </div>
          </div>
        )}
        </div>
        <div className="bg-muted p-4 rounded-lg space-y-4">
        <div className="relative w-full mb-4" style={{ paddingBottom: '56.25%' }}>
          <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
            {screenshots && screenshots['opportunity-zones'] ? (
              <img
                src={screenshots['opportunity-zones']}
                alt="Opportunity Zones Map"
                className="w-full h-full object-contain"
              />
            ) : (
              <p className="text-muted-foreground">No Map Available</p>
            )}
            <div className="absolute bottom-3 right-3 z-10 rounded border border-black bg-white/95 px-3 py-2 text-black shadow-sm">
              <div className="mb-1 text-xs font-semibold">Opportunity Zones</div>
              {['Federal Opportunity Zones'].map((layer) => (
                <div key={layer} className="mt-1 flex items-center gap-2">
                  <span
                    className="inline-block h-3 w-4 border border-black"
                    style={{ backgroundColor: financialIncentivesColorMap[layer] }}
                  />
                  <span className="text-xs">{layer}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
        </div>
        {screenshots?.['state-opportunity-zones'] && (
          <div className="bg-muted p-4 rounded-lg space-y-4">
            <h4 className="text-sm font-semibold">State Opportunity Zones Map</h4>
            <div className="relative w-full mb-4" style={{ paddingBottom: '56.25%' }}>
              <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                <img
                  src={screenshots['state-opportunity-zones']}
                  alt="State Opportunity Zones Map"
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-block w-4 h-4 rounded" style={{ backgroundColor: financialIncentivesColorMap['State Opportunity Zones'] }} />
              <span className="text-white text-sm font-normal">State Opportunity Zones</span>
            </div>
          </div>
        )}
        </div>
      </TabsContent>
    </Tabs>
  </div>
  );
}; 

