import React, { useState, useEffect } from 'react';
import { ShimmerEffect } from '../components/shimmer';
import { ScrollableTabs } from './ScrollableTabs';
import { useTabContext } from '../contexts/TabContext';
import { energyCommunityFillColor, energyCommunityStatusMessage } from '../utils/energyCommunityMapUtils';
import {
  STATE_OPPORTUNITY_ZONE_DESCRIPTION,
  stateOpportunityZoneSummary,
} from '../utils/stateOpportunityZoneSummary';

interface Props {
  data: Record<string, any>;
  screenshotUrl?: string | null;
  screenshots?: Record<string, string>;
}

export const FinancialIncentives: React.FC<Props> = ({ data, screenshots = {} }) => {
  const [financialTab, setFinancialTab] = useState<string>('low-income');
  const { setCurrentTab } = useTabContext();

  useEffect(() => {
    setCurrentTab('low-income');
  }, [setCurrentTab]);

  const handleTabChange = (tab: string) => {
    setFinancialTab(tab);
    setCurrentTab(tab);
  };

  if (!data) return <ShimmerEffect />;

  const lowIncomeFC = data?.lowIncome?.features as any[] | undefined;
  const energyCommunityFC = data?.energyCommunity?.features as any[] | undefined;
  const opportunityZonesFC = data?.opportunityZones?.features as any[] | undefined;
  const stateOpportunityZonesFC = data?.stateOpportunityZones?.features as any[] | undefined;

  if (!lowIncomeFC && !energyCommunityFC && !opportunityZonesFC && !stateOpportunityZonesFC) {
    return <ShimmerEffect />;
  }

  const tabs = [
    { id: 'low-income', label: 'Low-Income Community' },
    { id: 'energy-community', label: 'Energy Community' },
    { id: 'opportunity-zones', label: 'Opportunity Zones' },
  ];

  const lowIncomeLayers = [
    "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County",
    "Additional Selection Criteria  Geographic Option 1  CEJST Energy",
    "Category_1_Eligibility_from_20240901_through"
  ];

  const financialIncentivesColorMap: Record<string, string> = {
    "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County": "#814b94",
    "Additional Selection Criteria  Geographic Option 1  CEJST Energy": "#d3c3dd",
    "Category_1_Eligibility_from_20240901_through": "#84b69a",
    "Likely Qualifies": "#99E2C1",
    "Potentially Qualifies": "#F9E39A",
    "Unlikely to Qualify": "#FF0000",
    "Federal Opportunity Zones": "#6DE1D2",
    "State Opportunity Zones": "#3B82F6",
  };

  const getDisplayName = (layer: string) => {
    const displayNameMap: Record<string, string> = {
      "Category_1_Eligibility_from_20240901_through": "Category 1 Eligibility",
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

  const getCurrentTabLayerNames = () => {
    if (financialTab === 'low-income') {
      return Array.from(
        new Set(
          (lowIncomeFC || [])
            .filter((f: any) => lowIncomeLayers.includes(f.properties?.layer_name))
            .map((f: any) => f.properties?.layer_name)
        )
      ) as string[];
    } else if (financialTab === 'energy-community') {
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

  const ecStatusMessage = energyCommunityStatusMessage(currentTabLayerNames);

  return (
    <div className="space-y-4">
      <ScrollableTabs tabs={tabs} activeTab={financialTab} onTabChange={handleTabChange} />

      {financialTab === 'low-income' && (
        <div className="space-y-4">
          <div className="bg-muted p-4 rounded-lg space-y-4">
            <h3 className="text-lg font-semibold text-foreground">Low-Income Community Analysis</h3>
            <div className="text-sm">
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
          {screenshots['low-income'] && (
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  <img src={screenshots['low-income']} alt="Low-Income Community Analysis Map" className="w-full h-full object-contain" />
                </div>
              </div>
              <div className="flex flex-col gap-2 mt-4">
                {currentTabLayerNames.map(layer => (
                  <div key={layer} className="flex items-center gap-2">
                    <span className="inline-block w-4 h-4 rounded" style={{ backgroundColor: financialIncentivesColorMap[layer] }} />
                    <span className="text-sm">{getDisplayName(layer)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {financialTab === 'energy-community' && (
        <div className="space-y-4">
          <div className="bg-muted p-4 rounded-lg space-y-4">
            <h3 className="text-lg font-semibold text-foreground">Energy Community</h3>
            <div className="text-sm">
              The Inflation Reduction Act of 2022 defines an energy community as either:<br /><br />
              • a brownfield site, or<br />
              • metropolitan statistical area or nonmetropolitan statistical area which has 0.17% or greater direct employment or at least 25% of local tax revenues related to the extraction, processing, transport or storage of coal, oil or natural gas, and has an unemployment rate greater than the national average unemployment rate for the previous year, or<br />
              • a community which is in proximity to a coal mine which has closed after Dec. 31, 1999, or in proximity to a coal-fired electric generating unit that was retired after Dec. 31, 2009. A closed coal mine or retired coal-fired electric generating unit must have been closed within the census tract, or in a directly adjacent tract.<br /><br />
              {ecStatusMessage && (<b>{ecStatusMessage}</b>)}
            </div>
          </div>
          {screenshots['energy-community'] && (
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  <img src={screenshots['energy-community']} alt="Energy Community Analysis Map" className="w-full h-full object-contain" />
                </div>
              </div>
              <div className="flex flex-col gap-2 mt-4">
                {currentTabLayerNames.map(layer => (
                  <div key={layer} className="flex items-center gap-2">
                    <span className="inline-block w-4 h-4 rounded" style={{ backgroundColor: energyCommunityFillColor(layer, financialIncentivesColorMap[layer]) }} />
                    <span className="text-sm">{getDisplayName(layer)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {financialTab === 'opportunity-zones' && (
        <div className="space-y-4">
          <div className="bg-muted p-4 rounded-lg space-y-4">
            <h3 className="text-lg font-semibold text-foreground">Opportunity Zones</h3>
            <div className="text-sm">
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
                      .filter((name: string, index: number, arr: string[]) => arr.indexOf(name) === index);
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
                {stateOpportunityZoneSummary(stateOpportunityZonesFC, data?.stateOpportunityZonesError)}
              </p>
            </div>
          </div>
          {screenshots['opportunity-zones'] && (
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
                <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
                  <img src={screenshots['opportunity-zones']} alt="Opportunity Zones Map" className="w-full h-full object-contain" />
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
          )}
          {screenshots['state-opportunity-zones'] && (
            <div className="bg-muted p-4 rounded-lg space-y-4">
              <h4 className="text-sm font-semibold">State Opportunity Zones Map</h4>
              <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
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
                <span className="text-sm">State Opportunity Zones</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
