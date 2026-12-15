import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import mapboxgl from 'mapbox-gl';
import * as turf from '@turf/turf';
import type { ProjectType } from '@/constants/projectTypes';
import { Sidebar, ReportSection } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { MapComponent, MapComponentRef } from './components/Map';
import { Separator } from '../ui/separator';
import { Badge } from '../ui/badge';
import { ChunkedSectionDetails } from './sections_chunked/ChunkedSectionDetails';
import { useAllSections } from '../../hooks/useAllSections';
import { useReportStore } from '../../stores/reportStore';
import { useSectionLayers } from './utils/useSectionLayers';
import { TabProvider, useTabContext } from './contexts/TabContext';
import { DownloadModal } from './utils/downloadModal';
import { KMLExportModal } from './utils/kmlExportModal';
import type { ReportManifest } from '../../hooks/useReportManifest';
import {
  captureVerifiedBessMapScreenshot,
  isAcceptableBessMapScreenshot,
} from './utils/bessMapScreenshot';
import { clearElectricalMapLayers } from './utils/electricalMapLayerCleanup';
import { oneMileAoiBufferCollection } from './utils/reportBufferUtils';
import { limitBessFeaturesForDisplay } from './utils/bessDistributionDisplayLimit';
import {
  BESS_DISTRIBUTION_LINE_COLOR,
  BESS_DISTRIBUTION_TAB_ID,
  allBessDistributionFeatures,
  bessScreenshotForUnifiedTab,
  isJoinedBessLineSet,
  electricalScreenshotsForBessPanel,
} from './utils/bessDistributionUtils';

interface ChunkedReportViewProps {
  projectNo: string;
  projectName: string;
  projectType: string;
  /** Hybrid projects: the other technologies (see constants/projectTypes). */
  projectComponents?: ProjectType[];
  locationName: string;
  sections: ReportSection[];
  activeSection: string;
  onSectionChange: (section: string) => void;
  onBack: () => void;
  onProjectNameChange?: (name: string) => void;
  isSavingProjectName?: boolean;
  manifest: ReportManifest;
  jobId: string;
}

function ChunkedReportViewInner({
  projectNo,
  projectName,
  projectType,
  projectComponents,
  locationName,
  sections,
  activeSection,
  onSectionChange,
  onBack,
  onProjectNameChange,
  isSavingProjectName = false,
  manifest,
  jobId,
}: ChunkedReportViewProps) {
  const { currentTab } = useTabContext();
  const detailsPanelRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapComponentRef>(null);
  const aoiFeatures = useReportStore((state) => state.reportData.aoiFeatures);
  const updateSectionScreenshot = useReportStore(
    (state) => state.updateSectionScreenshot,
  );
  const bessMapImageRecapturedRef = useRef(false);
  /** Client-captured BESS map image (job screenshots are often empty/stale). */
  const [bessMapScreenshot, setBessMapScreenshot] = useState<string | null>(null);
  const bessMapScreenshotRef = useRef<string | null>(null);

  // Export modal state
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);
  const [isGeneratingReport, setIsGeneratingReport] = useState(false);
  const [isKMLExportModalOpen, setIsKMLExportModalOpen] = useState(false);

  

  // Section ID mapping (hyphenated UI key -> underscore API key)
  const sectionIdMap: Record<string, string> = {
    'nearby-water-body': 'waterbodies',
    'fiber-optics': 'fiber_optics',
    'technology-overview': 'bess_technology_overview',
  };
  const activeSectionKey = sectionIdMap[activeSection] || activeSection.replace(/-/g, '_');

  // Single source of truth: all section data + screenshots
  const { allSections, isLoadingAll, loadedCount, totalCount } =
    useAllSections(jobId, manifest);

  // Drop stale job BESS map stills until a verified purple capture is available.
  const allSectionsWithOverrides = useMemo(() => {
    const electrical = allSections.electrical;
    if (!electrical) return allSections;
    return {
      ...allSections,
      electrical: {
        ...electrical,
        screenshots: electricalScreenshotsForBessPanel(
          electrical.screenshots ?? {},
          bessMapScreenshot,
        ),
      },
    };
  }, [allSections, bessMapScreenshot]);

  // Derive active section data from allSections
  const activeEntry = allSectionsWithOverrides[activeSectionKey];
  const activeData = activeEntry?.section?.data ?? null;
  const activeScreenshotUrl = activeEntry?.screenshotUrl ?? null;
  const activeScreenshots = activeEntry?.screenshots ?? {};
  // Still on its way (a section whose request failed stops loading once all requests settle).
  const isActiveLoading = !activeData && isLoadingAll;

  // Auxiliary data from allSections (no separate fetches needed)
  const nriEntry = allSections['fema_nri_analysis'];
  const fccEntry = allSections['fcc'];

  const auxiliaryData = useMemo(() => {
    const aux: Record<string, any> = {};
    if (nriEntry?.section?.data) aux.fema_nri_analysis = nriEntry.section.data;
    if (fccEntry?.section?.data) {
      aux.fcc = fccEntry.section.data;
      aux.fcc_screenshots = fccEntry.screenshots ?? {};
    }
    return aux;
  }, [nriEntry, fccEntry]);

  // Filter sidebar sections to only those available in manifest
  const sectionsWithData = useMemo(() => {
    const available = new Set(manifest.sections_available);
    return sections.filter((s) => {
      if (s.id === 'technology-overview') {
        return available.has('bess_technology_overview') || available.has('bess_safety_requirements');
      }
      const dataKey = sectionIdMap[s.id] || s.id.replace(/-/g, '_');
      return available.has(dataKey);
    });
  }, [sections, manifest.sections_available]);

  // Auto-select first section if current one is not available
  useEffect(() => {
    if (sectionsWithData.length === 0) return;
    const ids = new Set(sectionsWithData.map((s) => s.id));
    if (!ids.has(activeSection)) {
      onSectionChange(sectionsWithData[0].id);
    }
  }, [sectionsWithData, activeSection, onSectionChange]);

  // Scroll details panel to top on section change
  useEffect(() => {
    if (detailsPanelRef.current) {
      detailsPanelRef.current.scrollTop = 0;
    }
  }, [activeSection]);

  // Reset BESS image override when switching report jobs.
  useEffect(() => {
    bessMapImageRecapturedRef.current = false;
    bessMapScreenshotRef.current = null;
    setBessMapScreenshot(null);
  }, [jobId]);

  // Push screenshot to Zustand for map overlay usage
  useEffect(() => {
    if (activeScreenshotUrl && activeSectionKey) {
      useReportStore.getState().updateSectionScreenshot(activeSectionKey, activeScreenshotUrl);
    }
  }, [activeScreenshotUrl, activeSectionKey]);

  // Set report metadata in store (needed by map)
  useEffect(() => {
    useReportStore.getState().setReportMetadata({
      projectNo,
      projectName,
      projectType: projectType as any,
      locationName,
    });
  }, [projectNo, projectName, projectType, locationName]);

  // Build reportSections for useSectionLayers
  const reportSections = useMemo(() => {
    if (!activeData) return {};
    const result: Record<string, any> = { [activeSectionKey]: activeEntry?.section };
    if (fccEntry?.section?.data) result['fcc'] = fccEntry.section;
    return result;
  }, [activeSectionKey, activeData, activeEntry, fccEntry]);

  const storeScreenshots = useReportStore((state) => state.reportData.screenshots) as Record<string, string>;
  const selectedParcelNumber = useReportStore((state) => state.selectedParcelNumber);

  // Map layer integration
  useSectionLayers({
    activeSection,
    currentTab,
    mapRef,
    aoiFeatures,
    reportSections,
    screenshots: storeScreenshots,
    selectedParcelNumber,
  });

  // Job screenshots for BESS are often empty while the interactive map has lines.
  // Re-capture once from the same category-limited features used by tables/map.
  useEffect(() => {
    if (bessMapScreenshotRef.current) return;
    if (!aoiFeatures?.length) return;

    const electricalData =
      allSections.electrical?.section?.data ??
      (allSections.electrical?.section as { data?: Record<string, unknown> } | undefined)?.data;
    const bessFc = (electricalData as { bess_distribution_1mi?: unknown } | null | undefined)
      ?.bess_distribution_1mi;
    if (!bessFc) return;

    const allFeatures = allBessDistributionFeatures(bessFc as any).filter(
      (f) => f?.properties != null,
    );
    const displayFeatures = isJoinedBessLineSet(allFeatures)
      ? allFeatures
      : limitBessFeaturesForDisplay(allFeatures).displayFeatures;
    if (!displayFeatures.length) return;

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const runCapture = (attempt: number) => {
      if (cancelled) return;
      const mapInstance = mapRef.current?.getMapInstance();
      if (!mapInstance) {
        if (attempt < 40) {
          retryTimer = setTimeout(() => runCapture(attempt + 1), 250);
        } else {
          bessMapImageRecapturedRef.current = false;
        }
        return;
      }
      if (bessMapImageRecapturedRef.current) return;
      bessMapImageRecapturedRef.current = true;

      const sourceId = 'infra-bess-distribution-1mi';
      const lineColor = BESS_DISTRIBUTION_LINE_COLOR;
      const filteredFc: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: displayFeatures,
      };

      try {
        clearElectricalMapLayers(mapInstance);
        for (const layerSuffix of ['-line', '-fill', '-outline'] as const) {
          const layerId = `${sourceId}${layerSuffix}`;
          if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
        }
        if (mapInstance.getSource(sourceId)) mapInstance.removeSource(sourceId);

        mapInstance.addSource(sourceId, { type: 'geojson', data: filteredFc });
        mapInstance.addLayer({
          id: `${sourceId}-line`,
          type: 'line',
          source: sourceId,
          filter: [
            'in',
            ['geometry-type'],
            ['literal', ['LineString', 'MultiLineString']],
          ],
          paint: { 'line-color': lineColor, 'line-width': 4.5, 'line-opacity': 1 },
        });
        mapInstance.addLayer({
          id: `${sourceId}-fill`,
          type: 'fill',
          source: sourceId,
          filter: [
            'in',
            ['geometry-type'],
            ['literal', ['Polygon', 'MultiPolygon']],
          ],
          paint: { 'fill-color': lineColor, 'fill-opacity': 0.55 },
        });
        mapInstance.addLayer({
          id: `${sourceId}-outline`,
          type: 'line',
          source: sourceId,
          filter: [
            'in',
            ['geometry-type'],
            ['literal', ['Polygon', 'MultiPolygon']],
          ],
          paint: { 'line-color': lineColor, 'line-width': 2, 'line-opacity': 0.9 },
        });

        const circleSourceId = 'bess-distribution-circle-1mi';
        const circleLayerId = `${circleSourceId}-line`;
        if (mapInstance.getLayer(circleLayerId)) mapInstance.removeLayer(circleLayerId);
        if (mapInstance.getSource(circleSourceId)) {
          mapInstance.removeSource(circleSourceId);
        }
        mapInstance.addSource(circleSourceId, {
          type: 'geojson',
          data: oneMileAoiBufferCollection(aoiFeatures),
        });
        mapInstance.addLayer({
          id: circleLayerId,
          type: 'line',
          source: circleSourceId,
          paint: {
            'line-color': '#FFD700',
            'line-width': 2.5,
            'line-opacity': 0.8,
            'line-dasharray': [5, 5],
          },
        });

        const bounds = new mapboxgl.LngLatBounds();
        const bufferFeature = turf.buffer(
          turf.centroid(turf.featureCollection(aoiFeatures as any)),
          1,
          { units: 'miles' },
        );
        if (bufferFeature?.geometry?.type === 'Polygon') {
          bufferFeature.geometry.coordinates[0].forEach((coord: number[]) => {
            bounds.extend([coord[0], coord[1]]);
          });
        }
        mapInstance.fitBounds(bounds, {
          padding: { top: 200, bottom: 200, left: 100, right: 100 },
          animate: false,
        });

        mapInstance.once('idle', () => {
          if (cancelled) return;
          void captureVerifiedBessMapScreenshot(mapInstance, aoiFeatures).then((dataUrl) => {
            if (cancelled) return;
            if (!dataUrl) {
              bessMapImageRecapturedRef.current = false;
              return;
            }
            bessMapScreenshotRef.current = dataUrl;
            setBessMapScreenshot(dataUrl);
            updateSectionScreenshot(BESS_DISTRIBUTION_TAB_ID, dataUrl);
            console.info(
              '[ChunkedReportView] Recaptured BESS Distribution Lines Map',
              { featureCount: displayFeatures.length },
            );
          });
        });
      } catch (err) {
        console.error('[ChunkedReportView] Failed to recapture BESS map image', err);
        bessMapImageRecapturedRef.current = false;
      }
    };

    const existingUrl = bessScreenshotForUnifiedTab(allSections.electrical?.screenshots ?? {});
    if (existingUrl) {
      void isAcceptableBessMapScreenshot(existingUrl).then((acceptable) => {
        if (cancelled) return;
        if (acceptable) {
          bessMapScreenshotRef.current = existingUrl;
          setBessMapScreenshot(existingUrl);
          bessMapImageRecapturedRef.current = true;
          return;
        }
        runCapture(0);
      });
    } else {
      runCapture(0);
    }

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      // A section reload can cancel the wait before the lines are painted.
      // Allow the next effect run to capture again unless the image was saved.
      if (!bessMapScreenshotRef.current) {
        bessMapImageRecapturedRef.current = false;
      }
    };
  }, [allSections, aoiFeatures, updateSectionScreenshot]);

  // Map component (memoized)
  const mapComponent = useMemo(
    () => <MapComponent ref={mapRef} projectId={projectNo} />,
    [projectNo],
  );

  // Section title
  const getSectionTitle = useCallback(() => {
    const section = sectionsWithData.find((s) => s.id === activeSection);
    if (section?.title) return section.title;
    return (
      sectionsWithData[0]?.title ||
      activeSection.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    );
  }, [sectionsWithData, activeSection]);

  const showBetaBadge = sectionsWithData.find((s) => s.id === activeSection)?.isBeta === true;

  const handleDownloadClick = () => setIsDownloadModalOpen(true);
  const handleKMLExportClick = () => setIsKMLExportModalOpen(true);

  const buildReportFilename = (format: "pdf" | "docx") => {
    const safeProjectName = (projectName || "project")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    const safeProjectType = (projectType || "report")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return `${safeProjectName}_${safeProjectType}_EPSA_report.${format}`;
  };

  const handleReportGeneration = async (
    _selectedSections: string[],
    format: "pdf" | "docx",
    companyLogo?: string,
    companyLogoName?: string,
  ) => {
    setIsDownloadModalOpen(false);
    setIsGeneratingReport(true);

    try {
      const { api, API_BASE_URL } = await import("@/lib/api");
      const { toast } = await import("sonner");
      toast.loading(`Generating ${format.toUpperCase()}...`, { id: "export" });

      const { data } = await api.post("/reports/export", {
        job_id: jobId,
        format,
        company_logo: companyLogo,
        company_logo_name: companyLogoName,
      });
      const exportJobId = data?.export_job_id;
      if (!exportJobId) throw new Error("No export job ID");

      const { auth } = await import("@/lib/firebase");
      const token = await auth.currentUser?.getIdToken();
      const url = `${API_BASE_URL}/reports/export/${exportJobId}/status/stream`;
      const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(`Export failed: ${res.status}`);

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No response");
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const evt = JSON.parse(line.slice(6));
            if (evt.type === "completed") {
              toast.success("Export ready", { id: "export" });
              const { data: dl } = await api.get<{ download_url: string }>(`/reports/jobs/${jobId}/download`, {
                params: { format, filename: buildReportFilename(format) },
              });
              if (!dl?.download_url) throw new Error("Download link not available");
              window.location.assign(dl.download_url);
              return;
            }
            if (evt.type === "error") {
              throw new Error(evt.message || "Export failed");
            }
          } catch (e) {
            if (e instanceof SyntaxError) continue;
            throw e;
          }
        }
      }
      toast.error("Export timed out", { id: "export" });
    } catch (err: any) {
      const { toast } = await import("sonner");
      toast.error(err?.message || "Export failed", { id: "export" });
    } finally {
      setIsGeneratingReport(false);
    }
  };

  const handleEmailSharing = async (
    _selectedSections: string[],
    format: "pdf" | "docx",
    _emails: string[],
    _message: string,
    companyLogo?: string,
    companyLogoName?: string,
  ) => {
    await handleReportGeneration(_selectedSections, format, companyLogo, companyLogoName);
  };

  // Mount ALL sections that have data — they stay in DOM for instant switching
  const mountedSectionKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const [key, entry] of Object.entries(allSections)) {
      if (entry?.section?.data) keys.add(key);
    }
    return keys;
  }, [allSections]);

  return (
    <div className="h-screen flex flex-col">
      <TopBar
        projectName={projectName}
        projectType={projectType as 'solar' | 'bess' | 'datacenter'}
        projectComponents={projectComponents}
        locationName={locationName}
        onBack={onBack}
        onDownload={handleDownloadClick}
        onKMLExport={handleKMLExportClick}
        onProjectNameChange={onProjectNameChange || (() => {})}
        isSaving={isSavingProjectName}
        isGenerating={isGeneratingReport}
      />
      <div className="flex-1 flex overflow-hidden">
        <Sidebar
          sections={sectionsWithData}
          selectedSection={activeSection}
          onSectionChange={onSectionChange}
        />
        <main className="flex-1 flex overflow-hidden bg-background">
          {/* Left side - Details Panel */}
          <div ref={detailsPanelRef} className="w-[40%] overflow-y-auto">
            <div className="relative">
              <div className="flex items-center justify-between border-b sticky top-0 bg-background z-10">
                <div className="flex items-center gap-2 p-3 min-w-0">
                  <span className="font-semibold capitalize text-lg truncate">
                    {getSectionTitle()}
                  </span>
                  {showBetaBadge && (
                    <Badge
                      variant="outline"
                      className="shrink-0 text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0 h-5 border-primary/50 text-primary"
                    >
                      Beta
                    </Badge>
                  )}
                </div>
              </div>

              {/* Show shimmer only for the ACTIVE section when data hasn't arrived yet */}
              <ChunkedSectionDetails
                activeSection={activeSection}
                data={activeData}
                screenshotUrl={activeScreenshotUrl}
                screenshots={activeScreenshots}
                isLoading={isActiveLoading}
                error={null}
                projectType={projectType}
                projectComponents={projectComponents}
                locationName={locationName}
                auxiliaryData={auxiliaryData}
                mountedSectionKeys={mountedSectionKeys}
                allSections={allSectionsWithOverrides}
                sectionIdMap={sectionIdMap}
                activeSectionKey={activeSectionKey}
              />
            </div>
          </div>

          <Separator orientation="vertical" />

          {/* Right side - Map View */}
          <div className="w-[60%] overflow-hidden">{mapComponent}</div>
        </main>
      </div>

      <DownloadModal
        isOpen={isDownloadModalOpen}
        onClose={() => setIsDownloadModalOpen(false)}
        onDownload={handleReportGeneration}
        onShareEmail={handleEmailSharing}
        sections={sectionsWithData}
        reportSections={reportSections as Record<string, any>}
        isGenerating={isGeneratingReport}
      />

      <KMLExportModal
        isOpen={isKMLExportModalOpen}
        onClose={() => setIsKMLExportModalOpen(false)}
        sections={Object.fromEntries(
          Object.entries(allSections).map(([k, v]) => [k, v.section]),
        ) as Record<string, any>}
        projectName={projectName}
        aoiFeatures={aoiFeatures || []}
        projectType={projectType as "solar" | "bess" | "datacenter"}
        isLoadingSections={isLoadingAll}
        loadedCount={loadedCount}
        totalCount={totalCount}
      />
    </div>
  );
}

export const ChunkedReportView: React.FC<ChunkedReportViewProps> = (props) => {
  return (
    <TabProvider>
      <ChunkedReportViewInner {...props} />
    </TabProvider>
  );
};
