import React from 'react';
import * as Sentry from '@sentry/react';
import {
  ExecutiveSummary,
  CountySentimentAnalysis,
  SiteAccess,
  LandOwnership,
  SolarResource,
  MeteorologicalAssessment,
  ConstraintMapAnalysis,
  SystemDesign,
  EnergyYieldAnalysis,
  ElectricalInfrastructure,
  PowerPlants,
  GasPipelines,
  WaterBodies,
  FiberOptics,
  AviationCommunicationCompliance,
  EnvironmentalDueDiligence,
  TopographyAnalysis,
  SoilSurvey,
  Permitting,
  Zoning,
  FinancialIncentives,
  HurricaneAnalysis,
  TechnologyOverview,
  BatterySizing,
  CommunicationAviationCompliance,
  ExistingDatacenters,
  ProtectedSpeciesAnalysis,
  ISOProcedureTimeline
} from '../sections';
import {
  ReportSectionDetailsProps,
  sectionTitles} from '../types/reportSectionTypes';
import { ShimmerEffect } from './shimmer';
import { ErrorDisplay } from './ErrorDisplay';
import { Badge } from '@/components/ui/badge';

// Transform API data to component-specific format

export const ReportSectionDetails: React.FC<ReportSectionDetailsProps> = ({ 
  activeSection,
  sectionData,
  error,
  isLoading,
  sections,
  projectType,
  projectComponents,
}) => {
 
  // Retry function for section-specific errors
  const handleRetry = () => {
    // For section-specific errors, we can trigger a re-fetch of the report
    // This would typically involve re-triggering the useFullReport hook
    window.location.reload();
  };

  const normalizeError = (err: unknown): Error => {
    if (err && typeof err === 'object' && 'message' in (err as any)) {
      return err as Error;
    }
    try {
      return new Error(typeof err === 'string' ? err : JSON.stringify(err));
    } catch {
      return new Error(String(err));
    }
  };

  const renderSection = () => {
   

    // Check for global error first
    if (error) {
      console.error("Error in ReportSectionDetails", error);
      try {
        Sentry.captureException(normalizeError(error), { extra: { source: 'ReportSectionDetails', sectionId: activeSection } });
      } catch {}
      return <ErrorDisplay error={error} />;
    }

    // Check for section-specific error
    if (sectionData?.error) {
      console.error("Error in ReportSectionDetails", sectionData.error);
      try {
        Sentry.captureException(normalizeError(sectionData.error), { extra: { source: 'ReportSectionDetails', sectionId: activeSection } });
      } catch {}
      return <ErrorDisplay error={sectionData.error} onRetry={handleRetry} />;
    }
    if (isLoading) {
      return <ShimmerEffect />;
    }

    if (!sectionData?.data && activeSection !== 'technology-overview') {
      return (
        <ErrorDisplay
          error="This section is not available for this report. Try regenerating the report or choose another section."
          onRetry={handleRetry}
        />
      );
    }

    switch (activeSection) {
      case 'executive-summary':
        return <ExecutiveSummary />;
      case 'county-sentiment-analysis':
        return <CountySentimentAnalysis />;
      case 'site-access':
        return <SiteAccess />;
      case 'land-ownership-details':
        return <LandOwnership />;
      case 'solar-resource':
        return <SolarResource />;
      case 'meteorology-assessment':
        return <MeteorologicalAssessment />;
      case 'constraint-map-analysis':
        return <ConstraintMapAnalysis />;
      case 'battery-sizing':
        return <BatterySizing />;
      case 'system-design-equipment':
        return <SystemDesign />;
      case 'energy-yield-analysis':
        return <EnergyYieldAnalysis />;
      case 'electrical':
        return (
          <ElectricalInfrastructure
            projectType={projectType}
            projectComponents={projectComponents}
          />
        );
      case 'existing-datacenters':
        return <ExistingDatacenters />;
      case 'power-plants':
        return <PowerPlants />;
      case 'gas-pipelines':
        return <GasPipelines />;
      case 'nearby-water-body':
        return <WaterBodies />;
      case 'fiber-optics':
        return <FiberOptics />;
      case 'aviation-communication-compliance':
        return <AviationCommunicationCompliance />;
      case 'environmental-due-diligence':
        return <EnvironmentalDueDiligence />;
      case 'protected-species-analysis':
        return <ProtectedSpeciesAnalysis />;
      case 'topography':
        return <TopographyAnalysis />;
      case 'soil-survey':
        return <SoilSurvey />;
      case 'permitting':
        return <Permitting />;
      case 'zoning':
        return <Zoning />;
      case 'financial-incentives':
        return <FinancialIncentives />;
      case 'hurricanes':
        return <HurricaneAnalysis />;
      case 'technology-overview':
        return <TechnologyOverview />;
      case 'communication-aviation-compliance':
        return <CommunicationAviationCompliance />;
      case 'iso-procedure-timeline':
        return <ISOProcedureTimeline />;
      default:
        return null;
    }
  };

  // Get title from sections array if available, otherwise fall back to sectionTitles
  const getSectionTitle = () => {
    if (sections) {
      const section = sections.find(s => s.id === activeSection);
      if (section?.title) {
        return section.title;
      }
    }
    return sectionTitles[activeSection] || 'Report Section';
  };

  const showBetaBadge =
    sections?.find((s) => s.id === activeSection)?.isBeta === true;

  return (
    <div className="relative">
      <div className="flex items-center justify-between border-b sticky top-0 bg-background z-10">
        <div className="flex items-center gap-2 p-3 min-w-0">
          <span className="font-semibold capitalize text-lg truncate">
            {getSectionTitle()}
          </span>
          {showBetaBadge ? (
            <Badge
              variant="outline"
              className="shrink-0 text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0 h-5 border-primary/50 text-primary"
            >
              Beta
            </Badge>
          ) : null}
        </div>
      </div>
      <div className="p-4">
        {renderSection()}
      </div>
    </div>
  );
}; 