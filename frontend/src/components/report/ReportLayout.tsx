import React, {
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useState,
} from "react";
import { TopBar } from "./components/TopBar";
import { Sidebar, ReportSection } from "./components/Sidebar";
import { ReportSectionDetails } from "./components/ReportSectionDetails";
import { MapComponent, MapComponentRef } from "./components/Map";
import { Separator } from "../ui/separator";
import { useReportStore } from "../../stores/reportStore";
import { useFullReport } from "./utils/useFullReport";
import { captureMapScreenshot, ZoneScreenshotResult } from "./utils/mapScreenshotManager";
import { captureVerifiedBessMapScreenshot } from "./utils/bessMapScreenshot";
import { clearElectricalMapLayers } from "./utils/electricalMapLayerCleanup";
import { createSectionExecutionPlan } from "./utils/sectionProcessor";
import { mapLayerManager, fitMapToAOI } from "./utils/mapLayerManager";
import { useSectionLayers, addWindTurbinesInBuffer, cancelWindTurbinesInBuffer } from "./utils/useSectionLayers";
import { TabProvider, useTabContext } from "./contexts/TabContext";
import { HurricaneData, PVSystemData } from "./types/reportSectionTypes";
import { DownloadModal } from "./utils/downloadModal";
import {
  generateReport,
  downloadReport,
  ReportGenerationRequest,
} from "./utils/reportGenerator";
import { ScreenshotCaptureOverlay } from "./components/ScreenshotCaptureOverlay";
import { KMLExportModal } from "./utils/kmlExportModal";
import { idbClearProject, idbCleanupExpiredScreenshots, idbLoadAllScreenshots } from "./utils/idbScreenshotCache";
import * as turf from "@turf/turf";
import { oneMileAoiBufferCollection } from "./utils/reportBufferUtils";
import {
  BESS_DISTRIBUTION_FILL_OPACITY,
  BESS_DISTRIBUTION_LINE_COLOR,
  BESS_DISTRIBUTION_TAB_ID,
  allBessDistributionFeatures,
  isBessDistributionReportTabId,
  isJoinedBessLineSet,
} from "./utils/bessDistributionUtils";
import { limitBessFeaturesForDisplay } from "./utils/bessDistributionDisplayLimit";
import { limitFeaturesForDisplay } from "./utils/electricalDistributionDisplayLimit";
import mapboxgl from "mapbox-gl";
import { analyticsService } from "@/services/analytics";
import { auth } from "@/lib/firebase";
import { useUser } from "@/contexts/UserContext";
import { hasProjectType, type ProjectType } from "@/constants/projectTypes";
import { ReportPaymentModal } from "@/components/ReportPaymentModal";
import { CreditTopUpModal } from "@/components/CreditTopUpModal";
import {
  getHurricaneStormIds,
  ensureHurricaneTracksLayer,
} from "./utils/hurricaneMapUtils";
import { energyCommunityFillColor } from "./utils/energyCommunityMapUtils";

// Hide parcel overlay only for these environmental tabs
const HIDE_OVERLAY_TABS = new Set<string>([
  "federal-wetlands",
  "state-wetlands",
  "fema",
  // Soil panes
  "soil-analysis",
  "corrosivity",
  "ph",
  "hydric",
  "hydrologic_group",
  "kfactor",
  "flooding",
  "water_table",
  "bedrock_depth",
  "farmland_classification",
]);

const shouldShowParcelOverlayForTab = (tabId?: string) =>
  !HIDE_OVERLAY_TABS.has((tabId ?? "").toLowerCase());

// Sections to exclude from screenshot capture (add section or tab ids here)
// These sections don't have map layers or are data/chart only tabs
const EXCLUDED_SS_CAPTURE: string[] = [
  "site_access",
  "meteorology_assessment",
  "system-design-equipment",
  "solar_resource",
  "energy_yield_analysis",
  "electricity-price",       // Chart/table only - no map layers
  "interconnection",         // Chart/table only - no map layers
];
const isScreenshotExcluded = (id?: string) =>
  !!id && EXCLUDED_SS_CAPTURE.includes(id);

/** Pre-loaded report from async job (GET /reports/jobs/{id}/report). When provided, skips useFullReport stream. */
export interface ReportJson {
  sections: Record<string, any>;
  screenshots?: Record<string, string | string[]>;
  project_id?: string;
  project_type?: string;
}

interface ReportLayoutProps {
  projectNo: string;
  projectName: string;
  projectType: "solar" | "bess" | "datacenter";
  /** Hybrid projects: the other technologies (see constants/projectTypes). */
  projectComponents?: ProjectType[];
  locationName: string | { county: string; state_code: string };
  sections: ReportSection[];
  activeSection: string;
  onSectionChange: (sectionId: string) => void;
  onBack: () => void;
  onDownload: () => void;
  onProjectNameChange: (name: string) => void;
  isSavingProjectName?: boolean;
  isGenerating?: boolean;
  children?: React.ReactNode;
  paymentVerified?: boolean; // Disable API calls until payment is verified
  /** When provided, use this data instead of streaming from useFullReport */
  reportData?: ReportJson | null;
  /** When present, export uses async job (POST /reports/export) instead of sync generateReport */
  jobId?: string | null;
  /** True while manifest is loading (initial page load). */
  isJobReportLoading?: boolean;
  /** True while the active section chunk is being fetched. */
  isSectionLoading?: boolean;
  /** Error from job report fetch (shown in details panel). */
  reportJobError?: string | null;
  /** Section keys available in the manifest (used to show all sidebar items before data loads). */
  availableSections?: string[];
}

// Inner component that uses the tab context
function ReportLayoutInner({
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
  isGenerating,
  paymentVerified = true, // Default to true for backward compatibility
  reportData,
  jobId,
  isJobReportLoading = false,
  isSectionLoading = false,
  reportJobError = null,
  availableSections,
}: ReportLayoutProps) {
  const { currentTab } = useTabContext();
  const aoiFeatures = useReportStore((state) => state.reportData.aoiFeatures);
  const setReportMetadata = useReportStore((state) => state.setReportMetadata);
  const hydrateScreenshots = useReportStore((state) => state.hydrateScreenshots);
  const updateSectionScreenshot = useReportStore(
    (state) => state.updateSectionScreenshot
  );
  const updateServiceTerritoryColors = useReportStore(
    (state) => state.updateServiceTerritoryColors
  );
  const screenshots = useReportStore((state) => state.reportData.screenshots);
  const detailsPanelRef = useRef<HTMLDivElement>(null);

  // A hybrid project includes several technologies (see constants/projectTypes).
  const typeFields = useMemo(() => ({ projectType, projectComponents }), [projectType, projectComponents]);
  const includesBess = hasProjectType(typeFields, "bess");
  const includesSolar = hasProjectType(typeFields, "solar");

  // Clear technology-specific artifacts when the project no longer includes them
  useEffect(() => {
    try {
      useReportStore.setState((state) => {
        const nextSections = { ...(state.reportData.sections || {}) };
        const nextScreenshots = { ...(state.reportData.screenshots || {}) };
        let changed = false;

        if (!includesBess) {
          if (nextSections["battery_sizing"]) {
            delete nextSections["battery_sizing"];
            changed = true;
          }
          for (const key of [
            "battery_sizing",
            "distribution-bess",
            "distribution-bess-charging",
            "distribution-bess-discharging",
            "electrical-distribution-bess",
            "electrical-distribution-bess-charging",
            "electrical-distribution-bess-discharging",
          ]) {
            if (nextScreenshots[key]) {
              delete nextScreenshots[key];
              changed = true;
            }
          }
        }

        if (!includesSolar) {
          for (const key of ["distribution", "electrical-distribution"]) {
            if (nextScreenshots[key]) {
              delete nextScreenshots[key];
              changed = true;
            }
          }
        }

        if (!changed) return state;
        return {
          reportData: {
            ...state.reportData,
            sections: nextSections,
            screenshots: nextScreenshots,
          },
        };
      });
    } catch {}
  }, [includesBess, includesSolar]);

  /** Skip solar / BESS distribution screenshot tabs when that technology is not in the project. */
  const isDistributionTabExcludedForProject = useCallback(
    (tabId?: string | null) => {
      if (!tabId) return false;
      if (tabId === "distribution" || tabId === "electrical-distribution") {
        return !includesSolar;
      }
      if (
        tabId === "distribution-bess" ||
        tabId === "distribution-bess-charging" ||
        tabId === "distribution-bess-discharging" ||
        tabId === "electrical-distribution-bess" ||
        tabId === "electrical-distribution-bess-charging" ||
        tabId === "electrical-distribution-bess-discharging" ||
        isBessDistributionReportTabId(tabId)
      ) {
        return !includesBess;
      }
      return false;
    },
    [includesSolar, includesBess],
  );

  // Clear screenshots when AOI changes to prevent stale screenshots
  const prevAoiFeaturesRef = useRef<any[]>([]);
  useEffect(() => {
    if (reportData) {
      // Async-job preloaded report already has the correct screenshot set.
      // Do not clear screenshots during AOI sync on this path.
      prevAoiFeaturesRef.current = aoiFeatures;
      return;
    }
    // Check if AOI actually changed (not just initial load)
    const prevAoiFeatures = prevAoiFeaturesRef.current;
    const aoiChanged = 
      prevAoiFeatures.length > 0 && 
      JSON.stringify(prevAoiFeatures) !== JSON.stringify(aoiFeatures);
    
    if (aoiChanged && projectNo) {
      try {
        // Clear all screenshots from store
        const removeSectionScreenshot = useReportStore.getState().removeSectionScreenshot;
        const currentScreenshots = useReportStore.getState().reportData.screenshots;
        
        Object.keys(currentScreenshots).forEach((sectionId) => {
          removeSectionScreenshot(sectionId);
        });
        
        // Clear screenshots from IndexedDB for this project
        idbClearProject(projectNo);
        
        console.debug('[ReportLayout] Cleared screenshots due to AOI change', {
          prevAoiCount: prevAoiFeatures.length,
          newAoiCount: aoiFeatures.length,
          projectNo
        });
      } catch (error) {
        console.error('[ReportLayout] Error clearing screenshots on AOI change:', error);
      }
    }
    
    // Update ref for next comparison
    prevAoiFeaturesRef.current = aoiFeatures;
  }, [aoiFeatures, projectNo, reportData]);

  useEffect(() => {
    if (detailsPanelRef.current) {
      detailsPanelRef.current.scrollTop = 0;
    }
  }, [activeSection]);

  // Map reference for screenshot capture
  const mapRef = useRef<MapComponentRef>(null);
  // Add request tracking ref
  const requestIdRef = useRef<string | null>(null);
  // Debug logging refs to reduce noise
  const waitingLogShownRef = useRef(false);
  const lastSkipKeyRef = useRef<string | null>(null);
  const lastRequestLoggedRef = useRef<string | null>(null);
  const firstStatusHandledRef = useRef(false);
  /** Ensures BESS Distribution Lines Map image is refreshed to match selected table/map features. */
  const bessMapImageRecapturedRef = useRef(false);

  // Phase tracking state for two-phase processing
  const [currentPhase, setCurrentPhase] = useState<
    "phase1" | "phase2" | "complete"
  >("phase1");
  const [phase1Complete, setPhase1Complete] = useState(false);
  const [phase2Processing, setPhase2Processing] = useState(false); // Flag to prevent parallel execution
  const [processingSections, setProcessingSections] = useState<Set<string>>(
    new Set()
  ); // Track sections being processed

  // Add queue-based processing for Phase 1
  const [phase1Queue, setPhase1Queue] = useState<string[]>([]);
  const [phase1Processing, setPhase1Processing] = useState(false);
  const [currentProcessingSection, setCurrentProcessingSection] = useState<
    string | null
  >(null);

  // Screenshot capture overlay state
  const [showScreenshotOverlay, setShowScreenshotOverlay] = useState(false);
  const [hasReceivedStatus, setHasReceivedStatus] = useState(false);
  const [phase2CurrentTab, setPhase2CurrentTab] = useState<string>("");
  
  // Cache loading state - prevents queue building until cache is checked
  const [cacheChecked, setCacheChecked] = useState(false);
  
  // Pre-computed feature collections for parallel processing
  const precomputedFeaturesRef = useRef<{
    sectionId: string;
    features: { type: "FeatureCollection"; features: any[] }[];
  } | null>(null);

  // Download modal state
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);
  const [isGeneratingReport, setIsGeneratingReport] = useState(false);

  // KML export modal state
  const [isKMLExportModalOpen, setIsKMLExportModalOpen] = useState(false);

  // Payment modal states
  const [showReportPaymentModal, setShowReportPaymentModal] = useState(false);
  const [showCreditTopUpModal, setShowCreditTopUpModal] = useState(false);
  const [currentCredits, setCurrentCredits] = useState(0);
  const { user } = useUser();
  const organizationId = user?.organizationId || '';

  // When reportData is pre-loaded (from async job), skip stream and screenshot capture
  useEffect(() => {
    if (reportData) {
      setCacheChecked(true);
      setCurrentPhase("complete");
      setPhase1Complete(true);
      setPhase2Processing(false);
      setShowScreenshotOverlay(false);
    }
  }, [reportData]);

  // Clear all project-scoped caches when project type changes
  // Skip clearing when reportData is pre-loaded (async job) - it has correct screenshots we must preserve
  const prevProjectTypeRef = useRef(projectType);
  useEffect(() => {
    if (prevProjectTypeRef.current !== projectType) {
      prevProjectTypeRef.current = projectType;
      if (!reportData) {
        try {
          idbClearProject(projectNo);
        } catch {}
        try {
          const bessKey = `epsa.${projectNo}.bessCache`;
          localStorage.removeItem(bessKey);
        } catch {}
        try {
          useReportStore.setState((state) => ({
            reportData: {
              ...state.reportData,
              sections: {},
              screenshots: {},
            },
          }));
        } catch {}
      }
        try {
          // Reset overlay/processing state
          setCurrentPhase("phase1");
          setPhase1Complete(false);
          setPhase2Processing(false);
          setProcessingSections(new Set());
          setShowScreenshotOverlay(false);
          setHasReceivedStatus(false);
          setPhase2CurrentTab("");
          setPhase1Queue([]);
          setPhase1Processing(false);
          setCurrentProcessingSection(null);
          bessMapImageRecapturedRef.current = false;
        } catch {}
    }
  }, [projectType, projectNo, reportData]);

  // Helper function to convert location data to string format for display
  const getLocationDisplayString = useMemo(() => {
    if (!locationName) {
      return "";
    }

    // Handle new dictionary format from backend
    if (typeof locationName === "object" && locationName !== null) {
      const county = locationName.county || "";
      const state = locationName.state_code || "";
      return county && state ? `${county} County, ${state}` : "";
    }

    // Return as-is for string format
    return locationName;
  }, [locationName]);

  // Prepare request for useFullReport hook with request tracking
  // When reportData is provided (from async job), skip streaming - use pre-loaded data
  const request = useMemo(() => {
    if (reportData) return undefined; // Skip useFullReport when we have pre-loaded data
    // Job URL: report content comes only from GET /reports/jobs/:id/report (not the stream).
    // Also applies while that request is loading or after failure — never double-fetch via stream.
    if (jobId) return undefined;
    const readiness = {
      projectNoPresent: !!projectNo,
      paymentVerified: paymentVerified !== false, // Default to true for backward compatibility
    };
    const skipKey = `${readiness.projectNoPresent}-${readiness.paymentVerified}`;
    if (!readiness.projectNoPresent || !readiness.paymentVerified) {
      if (lastSkipKeyRef.current !== skipKey) {
        lastSkipKeyRef.current = skipKey;
        try {
          console.info("[ReportLayout] waiting for required inputs", {
            projectNoPresent: readiness.projectNoPresent,
            paymentVerified: readiness.paymentVerified,
          });
        } catch {}
      }
      waitingLogShownRef.current = true;
      return undefined;
    }

    // Generate a unique request ID
    const requestId = `${projectNo}-${Date.now()}`;

    // Only update if this is a new request
    if (requestId !== requestIdRef.current) {
      requestIdRef.current = requestId;
    }

    const req = {
      project_id: projectNo,
      request_id: requestId,
    } as const;
    // Reset waiting flag and log once per unique request id
    waitingLogShownRef.current = false;
    if (lastRequestLoggedRef.current !== req.request_id) {
      lastRequestLoggedRef.current = req.request_id;
      try {
        console.info("[ReportLayout] request built", {
          project_id: req.project_id,
          request_id: req.request_id,
        });
      } catch {}
    }
    return req;
  }, [projectNo, paymentVerified, reportData, jobId]);

  // Use the useFullReport hook to get section data (skipped when reportData is provided)
  // Request will be undefined if payment is not verified or reportData is pre-loaded
  const { reportSections: streamedSections, progress, error, isLoading } = useFullReport({
    request,
    onRequestStart: useCallback(() => {
      if (reportData) return;
      // Don't show overlay yet - wait for status to know if we're using cache
      setCurrentPhase("phase1");
      try {
        console.debug(
          "[ReportLayout] onRequestStart: stream request initiated"
        );
      } catch {}
    }, [reportData]),
    onRequestComplete: useCallback(() => {
      if (reportData) return;
      try {
        console.debug("[ReportLayout] onRequestComplete: stream finished");
      } catch {}
    }, [reportData]),
    onServerAccepted: useCallback(() => {
      if (reportData) return;
      // Server accepted the request - no need to show overlay here anymore
      try {
        console.debug(
          "[ReportLayout] onServerAccepted: server acknowledged request"
        );
      } catch {}
    }, [reportData]),
    onStatus: useCallback(async (status: { message?: string; cached?: boolean; completed: number; total: number }) => {
      if (reportData) return;
      try {
        // Only act once per request; the first status indicates cache state
        if (firstStatusHandledRef.current) return;
        firstStatusHandledRef.current = true;
        setHasReceivedStatus(true);

        const servedFromCache = status?.cached === true;
        if (servedFromCache) {
          // Reuse existing screenshots; do nothing so Phase 1/2 checks will skip recapture
          // Also load any cached screenshots from IndexedDB for fast-path
          const cachedScreenshots = await idbLoadAllScreenshots(projectNo);
          if (cachedScreenshots && Object.keys(cachedScreenshots).length > 0) {
            useReportStore.setState((state) => ({
              reportData: {
                ...state.reportData,
                screenshots: { ...cachedScreenshots, ...state.reportData.screenshots }
              }
            }));
            console.debug(`[ReportLayout] Cache fast-path: Loaded ${Object.keys(cachedScreenshots).length} cached screenshots`);
          }
          setCacheChecked(true); // Mark cache as checked
          setShowScreenshotOverlay(true); // Show overlay for cached run
        } else {
          // Check IndexedDB directly for cached screenshots before clearing
          // This handles the case where we're reloading the same project
          const cachedScreenshots = await idbLoadAllScreenshots(projectNo);
          const hasCachedScreenshots = cachedScreenshots && Object.keys(cachedScreenshots).length > 0;
          
          if (hasCachedScreenshots) {
            // We have cached screenshots from IndexedDB (reloading same project)
            // Preserve them and ensure they're in the store - they're still valid
            useReportStore.setState((state) => ({
              reportData: {
                ...state.reportData,
                screenshots: { ...cachedScreenshots, ...state.reportData.screenshots }
              }
            }));
            console.debug(`[ReportLayout] Cache fast-path: Loaded ${Object.keys(cachedScreenshots).length} cached screenshots from IndexedDB`);
            setCacheChecked(true); // Mark cache as checked
            setShowScreenshotOverlay(true); // Show overlay for reloaded project
          } else {
            // No cached screenshots - this is a fresh generation, clear everything
            idbClearProject(projectNo);
            useReportStore.setState((state) => ({
              reportData: {
                ...state.reportData,
                screenshots: {}
              }
            }));
            setCacheChecked(true); // Mark cache as checked (no cache available)
            setShowScreenshotOverlay(true); // Show overlay for fresh run
          }
        }
      } catch {
        // Even on error, mark cache as checked to allow queue to proceed
        setCacheChecked(true);
      }
    }, [projectNo, reportData])
  });

  // Use pre-loaded reportData when available, else streamed sections
  // Normalize: async job may store raw content; frontend expects { data, timing } per section
  const reportSections = useMemo((): Record<string, import("./utils/report").SectionData> => {
    if (reportData?.sections) {
      const raw = reportData.sections;
      const normalized: Record<string, import("./utils/report").SectionData> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v === "object" && "data" in v && "timing" in v) {
          normalized[k] = v as import("./utils/report").SectionData;
        } else if (v != null) {
          normalized[k] = { data: v as Record<string, unknown>, timing: { time_taken: 0, status: "completed" as const, priority: 0 } };
        }
      }
      return normalized;
    }
    return streamedSections;
  }, [reportData?.sections, streamedSections]);

  // Sync reportSections to Zustand store (and pre-loaded screenshots when from reportData)
  // Use useLayoutEffect so screenshots are in store before first paint when reportData is pre-loaded
  const setReportData = useReportStore((state) => state.setReportData);
  useLayoutEffect(() => {
    if (reportData) {
      setReportData({
        sections: reportSections,
        screenshots: reportData.screenshots ?? {},
      });
    } else if (Object.keys(streamedSections).length > 0) {
      setReportData({ sections: streamedSections });
    }
  }, [reportData, reportSections, streamedSections, setReportData]);

  // Convert hyphenated section ID to underscore format and get section data
  // Special mapping for sections that don't follow the hyphen-to-underscore pattern
  const sectionIdMap: Record<string, string> = {
    'nearby-water-body': 'waterbodies',
    'fiber-optics': 'fiber_optics',
    // BESS report API uses bess_* keys; UI nav id is technology-overview
    'technology-overview': 'bess_technology_overview',
  };
  const sectionKey = sectionIdMap[activeSection] || activeSection.replace(/-/g, "_");
  const currentSectionData = reportSections[sectionKey];

  // Only show sections that have data in this report.
  // When availableSections is provided (chunked loading), use it to determine
  // sidebar visibility without requiring data to be loaded first.
  const sectionsWithData = useMemo(() => {
    if (availableSections && availableSections.length > 0) {
      const available = new Set(availableSections);
      return sections.filter((s) => {
        if (s.id === 'technology-overview') {
          return available.has('bess_technology_overview') || available.has('bess_safety_requirements');
        }
        const dataKey = sectionIdMap[s.id] || s.id.replace(/-/g, "_");
        return available.has(dataKey);
      });
    }
    const hasData = Object.keys(reportSections).length > 0;
    if (!hasData) return sections;
    return sections.filter((s) => {
      if (s.id === 'technology-overview') {
        return (
          reportSections.bess_technology_overview != null ||
          reportSections.bess_safety_requirements != null
        );
      }
      const dataKey = sectionIdMap[s.id] || s.id.replace(/-/g, "_");
      return reportSections[dataKey] != null;
    });
  }, [sections, reportSections, availableSections]);

  // When report data is loaded, ensure active section is one that has data
  useEffect(() => {
    if (sectionsWithData.length === 0) return;
    const ids = new Set(sectionsWithData.map((s) => s.id));
    if (!ids.has(activeSection)) {
      onSectionChange(sectionsWithData[0].id);
    }
  }, [sectionsWithData, activeSection, onSectionChange]);

  // Use the section layers hook for real-time layer display
  // These functions are used by the hook internally to manage layers when sections change
  const {
    displaySectionLayers: _displaySectionLayers,
    displayTabLayers: _displayTabLayers,
    clearAllLayers: _clearAllLayers,
    restoreAOIColor: _restoreAOIColor,
  } = useSectionLayers({
    activeSection,
    currentTab,
    mapRef,
    aoiFeatures,
    reportSections,
    screenshots: screenshots as Record<string, string>,
  });

  // TODO: Add two-phase processing here

  // Create execution plan once based on section configs
  const executionPlan = useMemo(() => {
    return createSectionExecutionPlan();
  }, []);

  // Reset to Phase 1 when a new report starts
  useEffect(() => {
    if (Object.keys(reportSections).length === 0) {
      setCurrentPhase("phase1");
      setPhase1Complete(false);
      setPhase2Processing(false); // Reset processing flag for clean state
      setProcessingSections(new Set()); // Clear processing sections
      setShowScreenshotOverlay(false); // Hide overlay
      setHasReceivedStatus(false); // Reset status tracking
      setPhase2CurrentTab(""); // Clear current tab
      // Clear Phase 1 queue state
      setPhase1Queue([]);
      setPhase1Processing(false);
      setCurrentProcessingSection(null);
      firstStatusHandledRef.current = false;
      setCacheChecked(false); // Reset cache check state for new report
    }
  }, [reportSections]);

  // Effect to detect Phase 1 completion
  useEffect(() => {
    if (currentPhase !== "phase1") return;

    // Check if all Phase 1 sections have data and screenshots
    const allPhase1SectionsReady = executionPlan.simpleAndChartSections.every(
      (section) => {
        // Battery Sizing applies only to projects that include BESS
        if (!includesBess && section.id === "battery_sizing") {
          return true; // treat as ready/ignored for non-BESS
        }
        // Excluded sections are considered ready
        if (
          isScreenshotExcluded(section.id) ||
          isScreenshotExcluded(section.tabId)
        ) {
          return true;
        }
        const sectionData = reportSections[section.id];

        // Skip sections that have errors
        if (sectionData?.error) {
          console.log(
            `⚠️ Skipping ${section.id} due to error: ${sectionData.error}`
          );
          return true; // Consider error sections as "ready" to avoid blocking
        }

        const hasData = sectionData?.data;
        // For sections with layers: need both data and screenshot
        // For sections without layers: need data and either screenshot OR no layers required
        const hasScreenshot = section.layerGroups
          ? screenshots[section.id] // Sections with layers MUST have screenshots
          : screenshots[section.id] || true; // Sections without layers don't need screenshots

        const isReady = hasData && hasScreenshot;
        return isReady;
      }
    );

    // Only transition to Phase 2 if we have substantial data (at least 5 sections)
    // AND queue is empty AND no section is currently processing
    const dataCount = Object.keys(reportSections).length;
    if (
      allPhase1SectionsReady &&
      !phase1Complete &&
      dataCount >= 5 &&
      phase1Queue.length === 0 &&
      !phase1Processing
    ) {
      console.info('[ReportLayout] Phase 1 Complete - transitioning to Phase 2');
      setPhase1Complete(true);
      setCurrentPhase("phase2");
    }
  }, [
    reportSections,
    screenshots,
    executionPlan.simpleAndChartSections,
    currentPhase,
    phase1Complete,
    phase1Queue,
    phase1Processing,
  ]);

  // Show overlay when screenshot capture starts
  useEffect(() => {
    const hasPhase1Sections = executionPlan.simpleAndChartSections.length > 0;
    const hasPhase2Sections = executionPlan.tabbedScreenshotSections.length > 0;

    // Only show overlay after we've received status and know cache state
    if ((hasPhase1Sections || hasPhase2Sections) && hasReceivedStatus) {
      setShowScreenshotOverlay(true);
    }
  }, [
    executionPlan.simpleAndChartSections.length,
    executionPlan.tabbedScreenshotSections.length,
    reportSections,
    hasReceivedStatus,
  ]);

  // Helper function to check if a section has an error

  // Helper function to get section error message

  // Soil color helper function (copied from ReportViewer.tsx)
  function getSoilColor(feature: any, tabId: string) {
    switch (tabId) {
      case "corrosivity":
        const corrosivity =
          feature.properties.corsteel_rating ||
          feature.properties.corrosivity ||
          "N/A";
        switch (corrosivity.toLowerCase()) {
          case "high":
            return "#FF0000"; // Red
          case "moderate":
            return "#FFFF00"; // Yellow
          case "low":
            return "#00FF00"; // Green
          default:
            return "#cccccc";
        }

      case "ph":
        const pH = feature.properties.ph1to1h2o_r || feature.properties.ph;
        if (pH === undefined || pH === null || isNaN(parseFloat(pH)))
          return "#FFFFFF"; // Not rated or not available
        if (pH < 3.5) return "#FF0000"; // Ultra acid - vibrant red
        if (pH < 4.5) return "#FF8000"; // Extremely acid - vibrant orange
        if (pH < 5.1) return "#FFA500"; // Very strongly acid - pure orange
        if (pH < 5.6) return "#FFD700"; // Strongly acid - golden yellow
        if (pH < 6.1) return "#FFFF00"; // Moderately acid - pure yellow
        if (pH < 6.6) return "#ADFF2F"; // Slightly acid - green yellow
        if (pH < 7.4) return "#00FF00"; // Neutral - pure green
        if (pH < 7.9) return "#00FFFF"; // Slightly alkaline - pure cyan
        if (pH < 8.5) return "#0080FF"; // Moderately alkaline - bright blue
        if (pH < 9.1) return "#0000FF"; // Strongly alkaline - pure blue
        if (pH >= 9.1) return "#8000FF"; // Very strongly alkaline - vibrant purple
        return "#FFFFFF";

      case "hydric":
        const hydricValue = feature.properties.hydric_value;
        if (
          hydricValue === undefined ||
          hydricValue === null ||
          isNaN(parseFloat(hydricValue))
        )
          return "#FFFFFF"; // Not rated or not available
        const hydricPercent = parseFloat(hydricValue);
        if (hydricPercent === 100) return "#FF0000"; // 100% - pure red
        if (hydricPercent >= 66) return "#FFA500"; // 66-99% - pure orange
        if (hydricPercent >= 33) return "#FFFF00"; // 33-65% - pure yellow
        if (hydricPercent >= 1) return "#00FF00"; // 1-32% - pure green
        if (hydricPercent === 0) return "#00FFFF"; // 0% - pure cyan
        return "#FFFFFF"; // Not rated or not available

      case "kfactor":
        const kFactor =
          feature.properties.kwfact || feature.properties.k_factor;
        if (
          kFactor === undefined ||
          kFactor === null ||
          isNaN(parseFloat(kFactor))
        )
          return "#FFFFFF"; // Not rated or not available
        const kValue = parseFloat(kFactor);
        if (kValue === 0.02) return "#FF0000"; // Pure red
        if (kValue === 0.05) return "#FF4000"; // Bright red-orange
        if (kValue === 0.1) return "#FF8000"; // Bright orange
        if (kValue === 0.15) return "#FFA500"; // Pure orange
        if (kValue === 0.17) return "#FFD700"; // Golden yellow
        if (kValue === 0.2) return "#FFFF00"; // Pure yellow
        if (kValue === 0.24) return "#80FF00"; // Bright yellow-green
        if (kValue === 0.28) return "#00FF00"; // Pure green
        if (kValue === 0.32) return "#00FFB0"; // Bright turquoise
        if (kValue === 0.37) return "#00FFFF"; // Pure cyan
        if (kValue === 0.43) return "#0080FF"; // Bright blue
        if (kValue === 0.49) return "#0000FF"; // Pure blue
        if (kValue === 0.55) return "#4000FF"; // Bright violet
        if (kValue === 0.64) return "#8000FF"; // Bright purple
        return "#FFFFFF";

      case "flooding":
        const floodClass =
          feature.properties.flood_class || feature.properties.flooding;
        if (!floodClass) return "#FFFFFF"; // Not rated or not available
        switch (floodClass.toLowerCase()) {
          case "none":
            return "#FF0000"; // More vibrant red
          case "very rare":
            return "#FFA500"; // More vibrant orange
          case "rare":
            return "#FFFF00"; // More vibrant yellow
          case "occasional":
            return "#00FF00"; // More vibrant green
          case "common":
            return "#00FFFF"; // More vibrant cyan
          case "frequent":
            return "#0000FF"; // More vibrant blue
          case "very frequent":
            return "#8000FF"; // More vibrant purple
          default:
            return "#FFFFFF"; // Not rated or not available
        }

      case "hydrologic_group": {
        const raw =
          feature.properties.hydgrpdcd ||
          feature.properties.HYDGRPDCD ||
          feature.properties.hydgrp;
        if (!raw) return "#ededed";
        let code = String(raw).trim().toUpperCase();
        if (!code) return "#ededed";
        code = code.replace("-", "/");
        const colorByGroup: Record<string, string> = {
          "A": "#f3adf3",
          "A/D": "#afd4af",
          "B": "#afafe9",
          "B/D": "#bfaaaa",
          "C": "#afdede",
          "C/D": "#c9c9ad",
          "D": "#fdaaaa",
        };
        return colorByGroup[code] || "#ededed";
      }

      case "water_table": {
        const raw = feature.properties.wtdepannmin;
        if (raw === null || raw === undefined || raw === "") return "#ededed";
        let val: number | null = null;
        if (typeof raw === "string" && raw.trim().startsWith(">")) {
          val = 201;
        } else {
          const n = parseFloat(String(raw));
          val = isNaN(n) ? null : n;
        }
        if (val === null) return "#ededed";
        if (val >= 0 && val < 25) return "#fc7e7f";
        if (val >= 25 && val < 50) return "#fcd77e";
        if (val >= 50 && val < 100) return "#f4fdae";
        if (val >= 100 && val < 150) return "#c3f9eb";
        if (val >= 150 && val < 200) return "#adcbff";
        return "#807ffe";
      }

      case "bedrock_depth": {
        const raw = feature.properties.brockdepmin;
        if (raw === null || raw === undefined || raw === "") return "#ededed";
        let val: number | null = null;
        if (typeof raw === "string" && raw.trim().startsWith(">")) {
          val = 201;
        } else {
          const n = parseFloat(String(raw));
          val = isNaN(n) ? null : n;
        }
        if (val === null) return "#ededed";
        if (val >= 0 && val < 25) return "#fc7e7f";
        if (val >= 25 && val < 50) return "#fcd77e";
        if (val >= 50 && val < 100) return "#f4fdae";
        if (val >= 100 && val < 150) return "#c3f9eb";
        if (val >= 150 && val < 200) return "#adcbff";
        return "#807ffe";
      }

      case "farmland_classification": {
        const rawVal = String(feature.properties.farmlndcl || "").trim();
        if (!rawVal) return "#ededed";
        const colorByClass: Record<string, string> = {
          "All areas are prime farmland": "#98e598",
          "Farmland of local importance": "#a2c0d9",
          "Farmland of local importance, if irrigated": "#ffb280",
          "Farmland of statewide importance": "#80ffff",
          "Farmland of statewide importance, if drained": "#99b2ff",
          "Farmland of statewide importance, if drained and either protected from flooding or not frequently flooded during the growing season": "#d5ff82",
          "Farmland of statewide importance, if irrigated": "#ffcc80",
          "Farmland of statewide importance, if irrigated and drained": "#80bf80",
          "Farmland of statewide importance, if irrigated and either protected from flooding or not frequently flooded during the growing season": "#bf8080",
          "Farmland of statewide importance, if irrigated and reclaimed of excess salts and sodium": "#b2b2cc",
          "Farmland of statewide importance, if irrigated and the product of I (soil erodibility) x C (climate factor) does not exceed 60": "#ffcce5",
          "Farmland of statewide importance, if protected from flooding or not frequently flooded during the growing season": "#ff80ff",
          "Farmland of statewide importance, if warm enough": "#ccb280",
          "Farmland of statewide importance, if warm enough, and either drained or either protected from flooding or not frequently flooded during the growing season": "#80c3bb",
          "Farmland of unique importance": "#80dfff",
          "Not prime farmland": "#ff8080",
          "Prime farmland if drained": "#80fccc",
          "Prime farmland if drained and either protected from flooding or not frequently flooded during the growing season": "#ffeb80",
          "Prime farmland if irrigated": "#ffff80",
          "Prime farmland if irrigated and drained": "#d29494",
          "Prime farmland if irrigated and either protected from flooding or not frequently flooded during the growing season": "#dbd9b8",
          "Prime farmland if irrigated and reclaimed of excess salts and sodium": "#80c5c5",
          "Prime farmland if irrigated and the product of I (soil erodibility) x C (climate factor) does not exceed 60": "#8fd8d4",
          "Prime farmland if protected from flooding or not frequently flooded during the growing season": "#bfff80",
          "Prime farmland if subsoiled, completely removing the root inhibiting soil layer": "#ffecdc",
          "NULL": "#ededed"
        };
        return colorByClass[rawVal] || "#ededed";
      }

      default: // soil-analysis
        return "#FFA500";
    }
  }

  // Build simple HTML for hover tooltip showing feature properties
  function buildHoverHTML(properties: Record<string, any>): string {
    if (!properties) return "<div>No data</div>";
    const isEmpty = (v: any) => v === null || v === undefined || v === "";
    // Exclude styling and helper props
    const excludeKeys = new Set([
      "selected",
      "visible",
      "fillColor",
      "fillOpacity",
      "strokeColor",
      "strokeWidth",
      "strokeOpacity",
      "color",
      "isBuffer",
      "bounds",
    ]);
    const rows = Object.entries(properties)
      .filter(([key]) => !excludeKeys.has(key))
      .map(([key, value]) => {
        const safeKey = String(key).replace(/_/g, " ");
        const safeVal = isEmpty(value) ? "-" : String(value);
        return `<div><strong>${safeKey}:</strong> ${safeVal}</div>`;
      })
      .join("");
    return `<div>${rows || "No attributes"}</div>`;
  }

  // Attach hover tooltip to a specific layer; returns cleanup fn
  function attachHoverTooltip(
    mapInstance: mapboxgl.Map,
    layerId: string
  ): () => void {
    const popup = new mapboxgl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: "custom-popup",
    });
    const onMove = (e: any) => {
      const feature = e.features && e.features[0];
      if (!feature || !feature.properties) {
        popup.remove();
        return;
      }
      mapInstance.getCanvas().style.cursor = "pointer";
      popup
        .setLngLat(e.lngLat)
        .setHTML(buildHoverHTML(feature.properties))
        .addTo(mapInstance);
    };
    const onEnter = () => {
      mapInstance.getCanvas().style.cursor = "pointer";
    };
    const onLeave = () => {
      popup.remove();
      mapInstance.getCanvas().style.cursor = "";
    };
    mapInstance.on("mouseenter", layerId, onEnter);
    mapInstance.on("mousemove", layerId, onMove);
    mapInstance.on("mouseleave", layerId, onLeave);
    return () => {
      try {
        mapInstance.off("mouseenter", layerId, onEnter);
      } catch {}
      try {
        mapInstance.off("mousemove", layerId, onMove);
      } catch {}
      try {
        mapInstance.off("mouseleave", layerId, onLeave);
      } catch {}
      try {
        popup.remove();
      } catch {}
    };
  }

  // Hurricane tracks helper function
  function addHurricaneTracks(
    mapInstance: mapboxgl.Map,
    hurricaneData: HurricaneData
  ) {
    if (!getHurricaneStormIds(hurricaneData?.storms).length) {
      console.warn("[hurricanes] No storm IDs found in section data; track layer skipped");
      return;
    }
    ensureHurricaneTracksLayer(mapInstance, hurricaneData?.storms);
  }

  // Effect to handle Phase 1: Simple and Chart sections (queue-based sequential processing)
  useEffect(() => {
    const mapInstance = mapRef.current?.getMapInstance();
    if (!mapInstance) {
      return;
    }
    if (!aoiFeatures?.length) {
      return;
    }
    if (currentPhase !== "phase1") {
      return;
    }
    // Wait for cache to be checked before building queue (cache fast-path)
    if (!cacheChecked) {
      return;
    }

    // Build queue of sections that need screenshots
    const sectionsNeedingScreenshots =
      executionPlan.simpleAndChartSections.filter((section) => {
        // Battery Sizing applies only to projects that include BESS
        if (!includesBess && section.id === "battery_sizing") return false;
        // Skip if cached screenshot already exists for this section id
        if (screenshots[section.id]) return false;
        // Skip if excluded from screenshot capture by id or tabId
        if (
          isScreenshotExcluded(section.id) ||
          isScreenshotExcluded(section.tabId)
        )
          return false;
        // Skip if screenshot already exists
        if (screenshots[section.id]) return false;

        // Skip if section is already being processed
        if (processingSections.has(section.id)) return false;

        const sectionData = reportSections[section.id];

        // Skip sections with errors
        if (sectionData?.error) {
          console.log(
            `⚠️ Skipping screenshot capture for ${section.id} due to error: ${sectionData.error}`
          );
          return false;
        }

        // Skip if no data available
        if (!sectionData?.data) return false;

        return true;
      });

    // Update queue with sections that need processing
    if (sectionsNeedingScreenshots.length > 0) {
      setPhase1Queue((prev) => {
        const newQueue = [...prev];
        sectionsNeedingScreenshots.forEach((section) => {
          if (!newQueue.includes(section.id)) {
            newQueue.push(section.id);
          }
        });
        return newQueue;
      });
    }
  }, [
    currentPhase,
    mapRef,
    aoiFeatures,
    executionPlan.simpleAndChartSections,
    reportSections,
    screenshots,
    processingSections,
    cacheChecked, // Wait for cache check before building queue
    includesBess,
  ]);

  // Effect to process Phase 1 queue sequentially
  useEffect(() => {
    const mapInstance = mapRef.current?.getMapInstance();
    if (
      !mapInstance ||
      !aoiFeatures?.length ||
      currentPhase !== "phase1" ||
      phase1Processing
    ) {
      return;
    }

    if (phase1Queue.length === 0) {
      return;
    }

    setPhase1Processing(true);
    const nextSectionId = phase1Queue[0];
    setCurrentProcessingSection(nextSectionId);

    const section = executionPlan.simpleAndChartSections.find(
      (s) => s.id === nextSectionId
    );
    if (!section) {
      // Remove invalid section from queue and continue
      setPhase1Queue((prev) => prev.slice(1));
      setPhase1Processing(false);
      setCurrentProcessingSection(null);
      return;
    }

    const sectionData = reportSections[section.id];
    if (!sectionData?.data) {
      // Remove section without data from queue and continue
      setPhase1Queue((prev) => prev.slice(1));
      setPhase1Processing(false);
      setCurrentProcessingSection(null);
      return;
    }

    // Mark section as being processed
    setProcessingSections((prev) => {
      const newSet = new Set(prev).add(section.id);
      return newSet;
    });

    // Helper to pre-compute next section's features in parallel
    const precomputeNextSection = () => {
      if (phase1Queue.length <= 1) return; // No next section
      
      const nextSectionId = phase1Queue[1];
      const nextSection = executionPlan.simpleAndChartSections.find(
        (s) => s.id === nextSectionId
      );
      if (!nextSection?.processData) return;
      
      const nextSectionData = reportSections[nextSection.id];
      if (!nextSectionData?.data) return;
      
      try {
        // Pre-compute features for the next section
        const features = nextSection.processData(nextSectionData.data, aoiFeatures);
        precomputedFeaturesRef.current = {
          sectionId: nextSectionId,
          features
        };
      } catch (e) {
        // Silent fail - we'll compute on demand if pre-computation fails
        precomputedFeaturesRef.current = null;
      }
    };

    const processSection = () => {
      // Battery Sizing applies only to projects that include BESS
      if (!includesBess && section.id === "battery_sizing") {
        completeSectionProcessing();
        return;
      }
      if (section.layerGroups && section.processData) {
        try {
          // Clear any existing layers
          mapLayerManager.clearLayers(mapInstance, section.layerGroups);

          // Check if we have pre-computed features for this section
          let featureCollections: { type: "FeatureCollection"; features: any[] }[];
          if (
            precomputedFeaturesRef.current?.sectionId === section.id &&
            precomputedFeaturesRef.current?.features
          ) {
            // Use pre-computed features
            featureCollections = precomputedFeaturesRef.current.features;
            precomputedFeaturesRef.current = null; // Clear after use
          } else {
            // Compute features on demand
            featureCollections = section.processData(
              sectionData.data,
              aoiFeatures
            );
          }
          
          mapLayerManager.addLayers(
            mapInstance,
            section.layerGroups,
            featureCollections
          );

          // Wait for layers to be loaded before capturing screenshot
          const checkLayersLoaded = () => {
            const allLayersLoaded = section.layerGroups?.every((group: any) =>
              group.layers.every(
                (layer: any) =>
                  mapInstance.getLayer(layer.id) &&
                  mapInstance.isSourceLoaded(group.sourceId)
              )
            );

            if (allLayersLoaded) {
              // Wait for map to be idle (fully rendered) before capturing screenshot
              mapInstance.once("idle", () => {
                // Special handling for hurricane section
                if (section.id === "hurricanes") {
                  const bounds =
                    featureCollections[0]?.features?.[0]?.properties?.bounds;
                  if (bounds) {
                    mapInstance.fitBounds(
                      [
                        [bounds[0], bounds[1]],
                        [bounds[2], bounds[3]],
                      ],
                      {
                        padding: { top: 200, bottom: 200, left: 100, right: 100 },
                        animate: false,
                      }
                    );
                  } else if (aoiFeatures?.length) {
                    const aoiCentroid = turf.centroid(
                      turf.featureCollection(aoiFeatures)
                    );
                    const bufferFeature = turf.buffer(aoiCentroid, 30 * 1.852, {
                      units: "kilometers",
                      steps: 64,
                    });
                    if (bufferFeature) {
                      const bbox = turf.bbox(bufferFeature);
                      mapInstance.fitBounds(
                        [
                          [bbox[0], bbox[1]],
                          [bbox[2], bbox[3]],
                        ],
                        {
                          padding: { top: 200, bottom: 200, left: 100, right: 100 },
                          animate: false,
                        }
                      );
                    }
                  }

                  const stormIds = getHurricaneStormIds(
                    (sectionData.data as HurricaneData)?.storms
                  );
                  const captureHurricaneScreenshot = () => {
                    try {
                      console.info("[ReportLayout] SSCapture triggered", {
                        phase: "phase1",
                        sectionId: section.id,
                        tabId: section.tabId,
                        stormCount: stormIds.length,
                      });
                    } catch {}
                    precomputeNextSection();
                    captureMapScreenshot(
                      { current: mapInstance },
                      aoiFeatures,
                      section.tabId,
                      false,
                      undefined,
                      (screenshotDataUrl) => {
                        if (
                          typeof screenshotDataUrl === "object" &&
                          "success" in screenshotDataUrl
                        ) {
                          const result = screenshotDataUrl as ZoneScreenshotResult;
                          if (!result.success) {
                            console.log(
                              `Screenshot not available for ${section.id}: ${result.message}`
                            );
                            updateSectionScreenshot(
                              section.id,
                              `NO_DATA:${result.message || "Data not available"}`
                            );
                          } else if (result.data) {
                            updateSectionScreenshot(section.id, result.data);
                          }
                        } else {
                          updateSectionScreenshot(
                            section.id,
                            screenshotDataUrl as string | string[]
                          );
                        }
                        if (section.layerGroups) {
                          mapLayerManager.clearLayers(
                            mapInstance,
                            section.layerGroups
                          );
                        }
                        if (mapInstance.getLayer("hurricane-tracks")) {
                          mapInstance.removeLayer("hurricane-tracks");
                        }
                        if (mapInstance.getSource("noaa-hurricanes")) {
                          mapInstance.removeSource("noaa-hurricanes");
                        }
                        fitMapToAOI(mapInstance, aoiFeatures);
                        completeSectionProcessing();
                      }
                    );
                  };

                  if (stormIds.length) {
                    addHurricaneTracks(
                      mapInstance,
                      sectionData.data as HurricaneData
                    );
                    const checkSourceLoaded = () => {
                      const source = mapInstance.getSource(
                        "noaa-hurricanes"
                      ) as mapboxgl.VectorTileSource;
                      if (source && mapInstance.isSourceLoaded("noaa-hurricanes")) {
                        captureHurricaneScreenshot();
                      } else {
                        setTimeout(checkSourceLoaded, 50);
                      }
                    };
                    mapInstance.once("sourcedata", checkSourceLoaded);
                    checkSourceLoaded();
                  } else {
                    console.warn(
                      "[hurricanes] No storm IDs in section data; capturing buffer-only screenshot"
                    );
                    captureHurricaneScreenshot();
                  }
                } else {
                  // For non-hurricane sections, standard processing
                  try {
                    console.info("[ReportLayout] SSCapture triggered", {
                      phase: "phase1",
                      sectionId: section.id,
                      tabId: section.tabId,
                      label: section.id === "battery_sizing" ? "Battery Sizing" : undefined
                    });
                  } catch {}
                  // Start pre-computing next section while capturing
                  precomputeNextSection();
                  captureMapScreenshot(
                    { current: mapInstance },
                    aoiFeatures,
                    section.tabId,
                    false,
                    undefined,
                    (screenshotDataUrl) => {
                      // Handle ZoneScreenshotResult (no data available case)
                      if (typeof screenshotDataUrl === 'object' && 'success' in screenshotDataUrl) {
                        const result = screenshotDataUrl as ZoneScreenshotResult;
                        if (!result.success) {
                          console.log(`Screenshot not available for ${section.id}: ${result.message}`);
                          updateSectionScreenshot(section.id, `NO_DATA:${result.message || 'Data not available'}`);
                        } else if (result.data) {
                          updateSectionScreenshot(section.id, result.data);
                        }
                      } else {
                        updateSectionScreenshot(section.id, screenshotDataUrl as string | string[]);
                      }
                      // Clear layers after screenshot
                      if (section.layerGroups) {
                        mapLayerManager.clearLayers(
                          mapInstance,
                          section.layerGroups
                        );
                      }
                      // Complete processing and move to next section
                      completeSectionProcessing();
                    },
                    undefined, //no environmentalData
                    false // turn off parcel overlay
                  );
                }
              });
            } else {
              // Use shorter interval for faster layer detection
              setTimeout(checkLayersLoaded, 50);
            }
          };

          // Start checking for layer loading
          checkLayersLoaded();
        } catch (error) {
          console.error(
            `❌ Error processing Phase 1 section ${section.id}:`,
            error
          );
          completeSectionProcessing();
        }
      } else {
        // For sections without layers, just capture current view
        try {
          console.info("[ReportLayout] SSCapture triggered", {
            phase: "phase1",
            sectionId: section.id,
            tabId: section.tabId,
          });
        } catch {}
        // Start pre-computing next section while capturing
        precomputeNextSection();
        captureMapScreenshot(
          { current: mapInstance },
          aoiFeatures,
          section.tabId,
          false,
          undefined,
          (screenshotDataUrl) => {
            // Handle ZoneScreenshotResult (no data available case)
            if (typeof screenshotDataUrl === 'object' && 'success' in screenshotDataUrl) {
              const result = screenshotDataUrl as ZoneScreenshotResult;
              if (!result.success) {
                console.log(`Screenshot not available for ${section.id}: ${result.message}`);
                updateSectionScreenshot(section.id, `NO_DATA:${result.message || 'Data not available'}`);
              } else if (result.data) {
                updateSectionScreenshot(section.id, result.data);
              }
            } else {
              updateSectionScreenshot(section.id, screenshotDataUrl as string | string[]);
            }
            // Complete processing and move to next section
            completeSectionProcessing();
          },
          undefined, // environmentalData (none)
          false // disable parcel overlay
        );
      }
    };

    const completeSectionProcessing = () => {
      // Remove section from processing set
      setProcessingSections((prev) => {
        const newSet = new Set(prev);
        newSet.delete(section.id);
        return newSet;
      });

      // Remove from queue and continue with next section
      setPhase1Queue((prev) => prev.slice(1));
      setPhase1Processing(false);
      setCurrentProcessingSection(null);
    };

    // Start processing the section
    processSection();
  }, [
    phase1Queue,
    currentPhase,
    mapRef,
    aoiFeatures,
    executionPlan.simpleAndChartSections,
    reportSections,
    updateSectionScreenshot,
    processingSections,
    phase1Processing,
  ]);

  // Effect to handle Phase 2: Tabbed screenshot sections (sequential processing)
  useEffect(() => {
    const mapInstance = mapRef.current?.getMapInstance();

    // Prevent parallel execution - only run if Phase 2 is starting and not already processing
    if (
      !mapInstance ||
      !aoiFeatures?.length ||
      currentPhase !== "phase2" ||
      phase2Processing
    )
      return;

    setPhase2Processing(true); // Set flag to prevent re-runs
    
    // Start timing Phase 2
    console.time('[ReportLayout] Phase 2 Total Time');

    // Process each electrical tab sequentially with proper layer management
    const processNextTab = async (tabIndex: number) => {
      if (tabIndex >= executionPlan.tabbedScreenshotSections.length) {
        console.timeEnd('[ReportLayout] Phase 2 Total Time');
        setCurrentPhase("complete");
        setPhase2Processing(false); // Reset flag when complete
        // Keep overlay visible for a moment to show completion, then auto-hide
        setTimeout(() => {
          setShowScreenshotOverlay(false);
        }, 2000);
        return;
      }

      const tabSection = executionPlan.tabbedScreenshotSections[tabIndex];

      // Skip this tab entirely if excluded (or solar/BESS distribution not in project type)
      if (
        isScreenshotExcluded(tabSection.id) ||
        isScreenshotExcluded(tabSection.tabConfig?.id) ||
        isDistributionTabExcludedForProject(tabSection.tabConfig?.id) ||
        isDistributionTabExcludedForProject(tabSection.id)
      ) {
        setTimeout(() => processNextTab(tabIndex + 1), 0);
        return;
      }

      // If we already have a cached screenshot for this tab, skip processing
      const screenshotKey = tabSection.tabConfig?.id || tabSection.id;
      if (screenshots[screenshotKey]) {
        setTimeout(() => processNextTab(tabIndex + 1), 0);
        return;
      }

      setPhase2CurrentTab(tabSection.tabConfig?.id || tabSection.id);

      try {
        const mapInstance = mapRef.current?.getMapInstance();
        if (!mapInstance) return;

        // Clear ALL electrical infrastructure layers before processing each tab
        const electricalLayers = [
          "service-territories-fill",
          "service-territories-outline",
          "service-territories-labels",
          "infra-distribution-1mi-line",
          "infra-distribution-1mi-points",
          "infra-distribution-1mi-fill",
          "infra-distribution-1mi-line-labels",
          "infra-distribution-1mi-point-labels",
          "infra-distribution-1mi-polygon-labels",
          "distribution-circle-1mi-line",
          // Legacy BESS ids + category-suffixed ids (charging / discharging)
          "infra-bess-distribution-1mi-line",
          "infra-bess-distribution-1mi-fill",
          "infra-bess-distribution-1mi-outline",
          "bess-distribution-circle-1mi-line",
          "infra-bess-distribution-1mi-charging-line",
          "infra-bess-distribution-1mi-charging-fill",
          "infra-bess-distribution-1mi-discharging-line",
          "infra-bess-distribution-1mi-discharging-fill",
          "bess-distribution-circle-1mi-charging-line",
          "bess-distribution-circle-1mi-discharging-line",
          "infra-transmission-5mi-line",
          "infra-transmission-5mi-labels",
          "transmission-circle-5mi-line",
          "infra-substations-5mi-fill",
          "infra-substations-5mi-outline",
          "infra-substations-5mi-labels",
          "substations-circle-5mi-line",
          "substations-buffer",
        ];
        const electricalSources = [
          "service-territories-source",
          "infra-distribution-1mi",
          "distribution-circle-1mi",
          // Legacy BESS ids + category-suffixed ids (charging / discharging)
          "infra-bess-distribution-1mi",
          "bess-distribution-circle-1mi",
          "infra-bess-distribution-1mi-charging",
          "infra-bess-distribution-1mi-discharging",
          "bess-distribution-circle-1mi-charging",
          "bess-distribution-circle-1mi-discharging",
          "infra-transmission-5mi",
          "transmission-circle-5mi",
          "infra-substations-5mi",
          "substations-circle-5mi",
          "substations-buffer-source",
        ];

        // Remove all electrical layers
        electricalLayers.forEach((layerId) => {
          if (mapInstance.getLayer(layerId)) {
            mapInstance.removeLayer(layerId);
          }
        });

        // Remove all electrical sources
        electricalSources.forEach((sourceId) => {
          if (mapInstance.getSource(sourceId)) {
            mapInstance.removeSource(sourceId);
          }
        });

        // Clear all environmental due diligence layers and sources
        const environmentalLayers = [
          "federal-wetlands-fill",
          "land-cover-fill",
          "state-wetlands-fill",
          "fema-fill",
          "te-species-buffer",
          "te-species-fill",
          "te-species-outline",
          "archaeological-buffer",
          "archaeological-fill",
          "archaeological-outline",
          "archaeological-points",
          "conservation-buffer",
          "conservation-fill",
          "conservation-outline",
          "conservation-points",
          "soil-fill",
          "soil-outline",
          "soil-labels",
          "financial-incentives-fill",
          "financial-incentives-outline",
        ];
        const environmentalSources = [
          "federal-wetlands-source",
          "land-cover-source",
          "state-wetlands-source",
          "fema-source",
          "te-species-source",
          "archaeological-source",
          "conservation-source",
          "soil-source",
          "financial-incentives-source",
        ];

        // Remove all environmental layers
        environmentalLayers.forEach((layerId) => {
          if (mapInstance.getLayer(layerId)) {
            mapInstance.removeLayer(layerId);
          }
        });

        // Remove all environmental sources
        environmentalSources.forEach((sourceId) => {
          if (mapInstance.getSource(sourceId)) {
            mapInstance.removeSource(sourceId);
          }
        });

        // Clear all infrastructure layers (power plants, datacenters, gas pipelines)
        cancelWindTurbinesInBuffer(mapInstance);
        const infrastructureLayers = [
          "power-plants-circles",
          "power-plants-labels",
          "power-plants-circle-line",
          "wind-turbines-in-buffer",
          "existing-datacenters-circles",
          "existing-datacenters-labels",
          "existing-datacenters-circle-line",
          "gas-pipelines-lines",
          "gas-pipelines-labels",
          "gas-pipelines-circle-line",
          // Water bodies
          "waterbodies-fill",
          "waterbodies-outline",
          "waterbodies-labels",
          "waterbodies-circle-line",
          // Fiber optics
          "fiber-optics-circles",
          "fiber-optics-lines",
          "fiber-optics-fill",
          "fiber-optics-outline",
          "fiber-optics-labels",
        ];
        const infrastructureSources = [
          "power-plants-source",
          "power-plants-circle",
          "wind-turbines-in-buffer",
          "existing-datacenters-source",
          "existing-datacenters-circle",
          "gas-pipelines-source",
          "gas-pipelines-circle",
          // Water bodies
          "waterbodies-source",
          "waterbodies-circle",
          // Fiber optics
          "fiber-optics-source",
        ];

        // Remove all infrastructure layers
        infrastructureLayers.forEach((layerId) => {
          if (mapInstance.getLayer(layerId)) {
            mapInstance.removeLayer(layerId);
          }
        });

        // Remove all infrastructure sources
        infrastructureSources.forEach((sourceId) => {
          if (mapInstance.getSource(sourceId)) {
            mapInstance.removeSource(sourceId);
          }
        });

        // Clear all FAA obstacles, power plants, and FCC layers and sources
        const otherLayers = [
          "faa-obstacles-circles",
          "faa-obstacles-labels",
          "faa-obstacles-circle-line",
          "power-plants-circles",
          "power-plants-labels",
          "power-plants-circle-line",
          "wind-turbines-in-buffer",
          "fcc-tv-stations-circles",
          "fcc-tv-stations-labels",
          "fcc-tv-stations-circle-line",
          "fcc-fm-stations-circles",
          "fcc-fm-stations-labels",
          "fcc-am-stations-circles",
          "fcc-am-stations-labels",
          "fcc-asr-towers-circles",
          "fcc-asr-towers-labels",
        ];
        const otherSources = [
          "faa-obstacles-source",
          "faa-obstacles-circle",
          "power-plants-source",
          "power-plants-circle",
          "wind-turbines-in-buffer",
          "fcc-tv-stations-source",
          "fcc-tv-stations-circle",
          "fcc-fm-stations-source",
          "fcc-am-stations-source",
          "fcc-asr-towers-source",
        ];

        // Remove all other layers
        otherLayers.forEach((layerId) => {
          if (mapInstance.getLayer(layerId)) {
            mapInstance.removeLayer(layerId);
          }
        });

        // Remove all other sources
        otherSources.forEach((sourceId) => {
          if (mapInstance.getSource(sourceId)) {
            mapInstance.removeSource(sourceId);
          }
        });

        // Collect hover cleanup callbacks for this tab
        const hoverCleanups: Array<() => void> = [];

        // Get electrical infrastructure data
        const electricalData = reportSections["electrical"];
        const electricalInfraData = electricalData?.data as any;

        // get Environmental Due Diligence
        const environmentalData = reportSections["environmental_due_diligence"]
          ?.data as any;

        // get Soil Survey data
        const soilData = reportSections["soil_survey"]?.data as any;

        // get Power Plants data
        const powerPlantsData = reportSections["power_plants"]?.data as any;

        // get Existing Datacenters data
        const existingDatacentersData = reportSections["existing_datacenters"]?.data as any;

        // get Gas Pipelines data
        const gasPipelinesData = reportSections["gas_pipelines"]?.data as any;
        const waterbodiesData = reportSections["waterbodies"]?.data as any;

        // get Fiber Optics data
        const fiberOpticsData = reportSections["fiber_optics"]?.data as any;

        // get FCC data
        const fccData = reportSections["fcc"]?.data as any;

        // get FAA Obstacles data
        const faaObstaclesData = reportSections["aviation_communication_compliance"]?.data as any;

        // get Protected Species Analysis data
        const protectedSpeciesData = reportSections["protected_species_analysis"]?.data as any;

        // Check for section errors before processing
        if (electricalData?.error) {
          console.log(
            `⚠️ Electrical infrastructure section has error: ${electricalData.error}`
          );
        }
        if (reportSections["environmental_due_diligence"]?.error) {
          console.log(
            `⚠️ Environmental due diligence section has error: ${reportSections["environmental_due_diligence"].error}`
          );
        }
        if (reportSections["soil_survey"]?.error) {
          console.log(
            `⚠️ Soil survey section has error: ${reportSections["soil_survey"].error}`
          );
        }

        // Process specific tab and add its layers
        let features: any[] = [];
        let useBuffer = false;
        let bufferMiles = 0;

        if (tabSection.tabConfig?.id === "service-territory") {
          if (
            electricalInfraData?.service_territories?.features &&
            !electricalData?.error
          ) {
            features = electricalInfraData.service_territories.features;

            // Calculate area for each territory and sort by area (largest first, smallest last)
            // This ensures smaller territories render on top of larger ones
            const featuresWithArea = features
              .map((feature) => {
                const geom = turf.area(feature.geometry);
                return {
                  ...feature,
                  calculatedArea: geom,
                };
              })
              .sort((a, b) => b.calculatedArea - a.calculatedArea); // Largest first

            // Assign simple red, green, blue colors for up to 3 territories
            const territoryNames = [
              ...new Set(
                featuresWithArea.map(
                  (f) => f.properties?.service_territory_name || "Unknown"
                )
              ),
            ];
            const simpleColors = ["#FF0000", "#00FF00", "#0000FF"]; // Red, Green, Blue

            const territoryColors: { [key: string]: string } = {};
            territoryNames.forEach((name, index) => {
              territoryColors[name] = simpleColors[index % simpleColors.length];
            });

            // Add enhanced features with color assignments for legend (sorted by area)
            const enhancedFeatures = featuresWithArea.map((feature) => ({
              ...feature,
              properties: {
                ...feature.properties,
                assignedColor:
                  territoryColors[
                    feature.properties?.service_territory_name || "Unknown"
                  ] || "#CCCCCC",
              },
            }));

            // Store territory color mapping for legend
            updateServiceTerritoryColors(territoryColors);

            // Add service territories source with area-sorted features
            mapInstance.addSource("service-territories-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: enhancedFeatures },
            });

            // Add service territories layers with dynamic color coding
            let colorExpression: any;

            if (territoryNames.length === 0) {
              // No territories - use simple fallback color
              colorExpression = "#CCCCCC";
            } else if (territoryNames.length === 1) {
              // Single territory - use simple color
              colorExpression = territoryColors[territoryNames[0]] || "#CCCCCC";
            } else {
              // Multiple territories - build case expression
              colorExpression = ["case"];
              territoryNames.forEach((territoryName) => {
                colorExpression.push(
                  ["==", ["get", "service_territory_name"], territoryName],
                  territoryColors[territoryName]
                );
              });
              colorExpression.push("#CCCCCC"); // Default fallback color
            }

            mapInstance.addLayer({
              id: "service-territories-fill",
              type: "fill",
              source: "service-territories-source",
              paint: {
                "fill-color": colorExpression as any,
                "fill-opacity": 0.4, // Reduced opacity for better overlap visibility
              },
            });

            mapInstance.addLayer({
              id: "service-territories-outline",
              type: "line",
              source: "service-territories-source",
              paint: {
                "line-color": ["get", "assignedColor"], // Use territory color for outline
                "line-width": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  3, // At zoom 8, width 3px
                  12,
                  4, // At zoom 12, width 4px
                  16,
                  6, // At zoom 16, width 6px
                ],
                "line-opacity": 1.0, // Full opacity for clear boundaries
              },
            });

            // Add territory name labels
            mapInstance.addLayer({
              id: "service-territories-labels",
              type: "symbol",
              source: "service-territories-source",
              layout: {
                "text-field": ["get", "service_territory_name"],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  11,
                  12,
                  14,
                  16,
                  18,
                ],
                "text-anchor": "center",
                "text-justify": "center",
                "text-allow-overlap": false, // Allow overlap for better visibility
                "text-ignore-placement": false,
                "symbol-placement": "point",
                "text-max-width": 12, // Wrap long territory names
              },
              paint: {
                "text-color": "#000000", // Black text for better readability
                "text-halo-color": "#FFFFFF", // White halo for strong contrast
                "text-halo-width": 3, // Larger halo for better visibility
                "text-halo-blur": 1,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "distribution") {
          // Distribution lines: show when data is available (1-mile search radius)
          if (
            electricalInfraData?.distribution_1mi &&
            !electricalData?.error
          ) {
            const { displayFeatures: distMapFeatures } = limitFeaturesForDisplay(
              electricalInfraData.distribution_1mi.features || [],
            );
            features = distMapFeatures;
            useBuffer = true;
            bufferMiles = 1; // 1-mile buffer for distribution lines

            // Add source for distribution data
            mapInstance.addSource("infra-distribution-1mi", {
              type: "geojson",
              data: { type: "FeatureCollection", features: distMapFeatures },
            });

            // Line layer (≤ 1 mi) - color by hosting capacity
            mapInstance.addLayer({
              id: "infra-distribution-1mi-line",
              type: "line",
              source: "infra-distribution-1mi",
              filter: [
                "in",
                ["geometry-type"],
                ["literal", ["LineString", "MultiLineString"]],
              ],
              paint: {
                "line-color": [
                  "case",
                  [">", ["coalesce", ["get", "hosting_capacity_kw"], 0], 0],
                  "#00FF00", // Green for capacity > 0
                  "#FF0000", // Red for no capacity
                ],
                "line-width": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  5,
                  2,
                  10,
                  3,
                  15,
                  4,
                ],
                "line-opacity": 1,
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, "infra-distribution-1mi-line")
            );

            // Point layer (≤ 1 mi) - color by hosting capacity
            mapInstance.addLayer({
              id: "infra-distribution-1mi-points",
              type: "circle",
              source: "infra-distribution-1mi",
              filter: ["==", "$type", "Point"],
              paint: {
                "circle-radius": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  5,
                  4,
                  10,
                  6,
                  15,
                  8,
                ],
                "circle-stroke-color": "#000000",
                "circle-stroke-width": 1,
                "circle-color": [
                  "case",
                  [">", ["coalesce", ["get", "hosting_capacity_kw"], 0], 0],
                  "#00FF00", // Green for capacity > 0
                  "#FF0000", // Red for no capacity
                ],
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, "infra-distribution-1mi-points")
            );

            // Polygon fill layer (≤ 1 mi) - color by hosting capacity
            mapInstance.addLayer({
              id: "infra-distribution-1mi-fill",
              type: "fill",
              source: "infra-distribution-1mi",
              filter: ["==", "$type", "Polygon"],
              paint: {
                "fill-color": [
                  "case",
                  [">", ["coalesce", ["get", "hosting_capacity_kw"], 0], 0],
                  "#00FF00", // Green for capacity > 0
                  "#FF0000", // Red for no capacity
                ],
                "fill-opacity": 0.5,
                "fill-outline-color": "#000000",
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, "infra-distribution-1mi-fill")
            );

            // Add distribution labels for lines
            mapInstance.addLayer({
              id: "infra-distribution-1mi-line-labels",
              type: "symbol",
              source: "infra-distribution-1mi",
              filter: ["==", "$type", "LineString"],
              layout: {
                "text-field": [
                  "coalesce",
                  ["to-string", ["get", "feeder_id"]],
                  ["get", "feeder_name"],
                  "",
                ],
                "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  9,
                  12,
                  11,
                  16,
                  13,
                ],
                "text-anchor": "center",
                "text-offset": [0, 0],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
                "text-optional": true,
                "symbol-placement": "line",
                "text-rotation-alignment": "map",
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });

            // Add distribution labels for points
            mapInstance.addLayer({
              id: "infra-distribution-1mi-point-labels",
              type: "symbol",
              source: "infra-distribution-1mi",
              filter: ["==", "$type", "Point"],
              layout: {
                "text-field": [
                  "coalesce",
                  ["to-string", ["get", "feeder_id"]],
                  ["get", "feeder_name"],
                  "",
                ],
                "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  9,
                  12,
                  11,
                  16,
                  13,
                ],
                "text-anchor": "top",
                "text-offset": [0, 1.5],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
                "text-optional": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });

            // Add distribution labels for polygons
            mapInstance.addLayer({
              id: "infra-distribution-1mi-polygon-labels",
              type: "symbol",
              source: "infra-distribution-1mi",
              filter: ["==", "$type", "Polygon"],
              layout: {
                "text-field": [
                  "coalesce",
                  ["to-string", ["get", "feeder_id"]],
                  ["get", "feeder_name"],
                  "",
                ],
                "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  9,
                  12,
                  11,
                  16,
                  13,
                ],
                "text-anchor": "center",
                "text-offset": [0, 0],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
                "text-optional": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });

            mapInstance.addSource("distribution-circle-1mi", {
              type: "geojson",
              data: oneMileAoiBufferCollection(aoiFeatures),
            });

            mapInstance.addLayer({
              id: "distribution-circle-1mi-line",
              type: "line",
              source: "distribution-circle-1mi",
              paint: {
                // Match screenshot / legend: gold dashed 1-mi AOI buffer (#FFD700)
                "line-color": "#FFD700",
                "line-width": 2.5,
                "line-opacity": 0.8,
                "line-dasharray": [5, 5],
              },
            });
          }
        } else if (isBessDistributionReportTabId(tabSection.tabConfig?.id)) {
          const lineColor = BESS_DISTRIBUTION_LINE_COLOR;
          if (
            electricalInfraData?.bess_distribution_1mi &&
            !electricalData?.error
          ) {
            const allFeatures = allBessDistributionFeatures(
              electricalInfraData.bess_distribution_1mi
            );
            const bessMapFeatures = isJoinedBessLineSet(allFeatures)
              ? allFeatures
              : limitBessFeaturesForDisplay(allFeatures).displayFeatures;
            features = bessMapFeatures;
            useBuffer = true;
            bufferMiles = 1;

            const sourceId = "infra-bess-distribution-1mi";
            const filteredFc: GeoJSON.FeatureCollection = {
              type: "FeatureCollection",
              features: bessMapFeatures,
            };

            for (const layerSuffix of ["-line", "-fill", "-outline"] as const) {
              const layerId = `${sourceId}${layerSuffix}`;
              if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
            }
            for (const legacy of ["charging", "discharging"] as const) {
              for (const layerSuffix of ["-line", "-fill"] as const) {
                const layerId = `infra-bess-distribution-1mi-${legacy}${layerSuffix}`;
                if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
              }
              if (mapInstance.getSource(`infra-bess-distribution-1mi-${legacy}`)) {
                mapInstance.removeSource(`infra-bess-distribution-1mi-${legacy}`);
              }
            }
            if (mapInstance.getSource(sourceId)) mapInstance.removeSource(sourceId);

            mapInstance.addSource(sourceId, {
              type: "geojson",
              data: filteredFc,
            });

            // Heavier paint for Phase-2 still image so purple BESS stays visible after compression.
            mapInstance.addLayer({
              id: `${sourceId}-line`,
              type: "line",
              source: sourceId,
              filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]],
              paint: {
                "line-color": lineColor,
                "line-width": 4.5,
                "line-opacity": 1,
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, `${sourceId}-line`)
            );

            mapInstance.addLayer({
              id: `${sourceId}-fill`,
              type: "fill",
              source: sourceId,
              filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
              paint: {
                "fill-color": lineColor,
                "fill-opacity": 0.55,
              },
            });
            mapInstance.addLayer({
              id: `${sourceId}-outline`,
              type: "line",
              source: sourceId,
              filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
              paint: {
                "line-color": lineColor,
                "line-width": 2,
                "line-opacity": 0.9,
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, `${sourceId}-fill`)
            );

            const circleSourceId = "bess-distribution-circle-1mi";
            const circleLayerId = `${circleSourceId}-line`;
            if (mapInstance.getLayer(circleLayerId)) mapInstance.removeLayer(circleLayerId);
            for (const legacy of ["charging", "discharging"] as const) {
              const legacyCircle = `bess-distribution-circle-1mi-${legacy}-line`;
              if (mapInstance.getLayer(legacyCircle)) mapInstance.removeLayer(legacyCircle);
              if (mapInstance.getSource(`bess-distribution-circle-1mi-${legacy}`)) {
                mapInstance.removeSource(`bess-distribution-circle-1mi-${legacy}`);
              }
            }
            if (mapInstance.getSource(circleSourceId)) mapInstance.removeSource(circleSourceId);
            mapInstance.addSource(circleSourceId, {
              type: "geojson",
              data: oneMileAoiBufferCollection(aoiFeatures),
            });
            mapInstance.addLayer({
              id: circleLayerId,
              type: "line",
              source: circleSourceId,
              paint: {
                // Match screenshot / legend: gold dashed 1-mi AOI buffer (#FFD700)
                "line-color": "#FFD700",
                "line-width": 2.5,
                "line-opacity": 0.8,
                "line-dasharray": [5, 5],
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "transmission") {
          // Always use 5-mile radius for transmission lines (both project types)
          let allTransmissionData: any[] = [];

          if (
            electricalInfraData?.transmission_5mi?.features &&
            !electricalData?.error
          ) {
            allTransmissionData = electricalInfraData.transmission_5mi.features;
          }

          if (allTransmissionData.length > 0) {
            features = allTransmissionData;
            useBuffer = true;
            bufferMiles = 5; // 5-mile buffer for transmission lines

            mapInstance.addSource("infra-transmission-5mi", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Transmission lines layer - simplified single color
            mapInstance.addLayer({
              id: "infra-transmission-5mi-line",
              type: "line",
              source: "infra-transmission-5mi",
              paint: {
                "line-color": "#00FF00", // Single crimson color for all transmission lines
                "line-width": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  5,
                  2,
                  10,
                  3,
                  15,
                  4,
                ],
                "line-opacity": 1,
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, "infra-transmission-5mi-line")
            );

            // Add transmission line labels with owner_voltage format
            mapInstance.addLayer({
              id: "infra-transmission-5mi-labels",
              type: "symbol",
              source: "infra-transmission-5mi",
              layout: {
                "text-field": [
                  "concat",
                  [
                    "coalesce",
                    ["get", "owner"],
                    ["get", "owner_name"],
                    "Unknown",
                  ],
                  "_",
                  ["coalesce", ["get", "voltage"], ["get", "volt_class"], "0"],
                  "kV",
                ],
                "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  9,
                  12,
                  11,
                  16,
                  13,
                ],
                "text-anchor": "center",
                "text-offset": [0, 0],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
                "text-optional": true,
                "symbol-placement": "line",
                "text-rotation-alignment": "map",
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });

            // Add 5-mile buffer circle
            const aoiFC: GeoJSON.FeatureCollection = {
              type: "FeatureCollection",
              features: aoiFeatures,
            };
            const centerPt = turf.centerOfMass(aoiFC).geometry;
            const circle5 = turf.circle(centerPt, 5, {
              steps: 64,
              units: "miles",
            });

            mapInstance.addSource("transmission-circle-5mi", {
              type: "geojson",
              data: { type: "FeatureCollection", features: [circle5] },
            });

            mapInstance.addLayer({
              id: "transmission-circle-5mi-line",
              type: "line",
              source: "transmission-circle-5mi",
              paint: {
                // Match screenshot / legend: gold dashed 5-mi buffer (#FFD700)
                "line-color": "#FFD700",
                "line-width": 2.5,
                "line-opacity": 0.8,
                "line-dasharray": [5, 5],
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "substations") {
          if (
            electricalInfraData?.substations_5mi?.features &&
            !electricalData?.error
          ) {
            features = electricalInfraData.substations_5mi.features;
            useBuffer = true;
            bufferMiles = 5; // 5-mile buffer for substations

            // Create buffer from AOI centroid
            const aoiCentroid = turf.centroid(
              turf.featureCollection(aoiFeatures)
            );
            const bufferFeature = turf.buffer(aoiCentroid, bufferMiles, {
              units: "miles",
            });
            if (bufferFeature) {
              // Add buffer-only source
              fitMapToAOI(mapInstance, [bufferFeature]);
              mapInstance.addSource("substations-buffer-source", {
                type: "geojson",
                data: {
                  type: "FeatureCollection",
                  features: [
                    {
                      ...bufferFeature,
                      properties: {
                        ...bufferFeature.properties,
                        isBuffer: true,
                      },
                    },
                  ],
                },
              });

              // Add buffer layer only
              // Match screenshot / legend: gold dashed 5-mi buffer (#FFD700)
              mapInstance.addLayer({
                id: "substations-buffer",
                type: "line",
                source: "substations-buffer-source",
                paint: {
                  "line-color": "#FFD700",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            mapInstance.addSource("infra-substations-5mi", {
              type: "geojson",
              data: {
                type: "FeatureCollection",
                features: electricalInfraData.substations_5mi.features,
              },
            });

            // Substations are polygons - use fill + outline layers
            mapInstance.addLayer({
              id: "infra-substations-5mi-fill",
              type: "fill",
              source: "infra-substations-5mi",
              paint: {
                "fill-color": "#FFD700",
                "fill-opacity": 0.6,
                "fill-outline-color": "#000000",
              },
            });
            mapInstance.addLayer({
              id: "infra-substations-5mi-outline",
              type: "line",
              source: "infra-substations-5mi",
              paint: {
                "line-color": "#000000",
                "line-width": 1.5,
                "line-opacity": 0.9,
              },
            });
            hoverCleanups.push(
              attachHoverTooltip(mapInstance, "infra-substations-5mi-fill")
            );

            // Add substation name labels
            mapInstance.addLayer({
              id: "infra-substations-5mi-labels",
              type: "symbol",
              source: "infra-substations-5mi",
              layout: {
                "text-field": [
                  "coalesce",
                  ["get", "name"],
                  ["get", "sub_name"],
                  "Unnamed",
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
              "text-anchor": "center",
              "text-offset": [0, 0],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "power-plants") {
          // Power Plants within search radius around AOI
          const plantFeatures = powerPlantsData?.powerplants?.features || [];
          const turbineFeatures = powerPlantsData?.wind_turbines?.features || [];
          if (
            (plantFeatures.length > 0 || turbineFeatures.length > 0) &&
            !reportSections["power_plants"]?.error
          ) {
            features = plantFeatures;
            useBuffer = true;
            bufferMiles = powerPlantsData?.search_radius_miles || 0;

            // Search ring is a circle around the site center.
            if (bufferMiles > 0) {
              const aoiFC = { type: "FeatureCollection", features: aoiFeatures };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, { steps: 64, units: "miles" });
              mapInstance.addSource("power-plants-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "power-plants-circle-line",
                type: "line",
                source: "power-plants-circle",
                paint: {
                  "line-color": "#FF0000",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            // Add power plants source
            mapInstance.addSource("power-plants-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Circle markers for plants
            mapInstance.addLayer({
              id: "power-plants-circles",
              type: "circle",
              source: "power-plants-source",
              filter: ["==", ["geometry-type"], "Point"],
              paint: {
                "circle-radius": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  5,
                  5,
                  10,
                  7,
                  15,
                  9,
                ],
                "circle-color": "#1E90FF",
                "circle-opacity": 0.9,
                "circle-stroke-color": "#000000",
                "circle-stroke-width": 1.5,
              },
            });

            // Labels: Name and Capacity (MW)
            mapInstance.addLayer({
              id: "power-plants-labels",
              type: "symbol",
              source: "power-plants-source",
              filter: ["==", ["geometry-type"], "Point"],
              layout: {
                "text-field": [
                  "concat",
                  ["coalesce", ["get", "name"], "Unnamed"],
                  " — ",
                  ["coalesce", ["get", "capacity_mw"], "0"],
                  " MW",
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
                "text-anchor": "top",
                "text-offset": [0, 1.2],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });

            addWindTurbinesInBuffer(mapInstance, turbineFeatures);
          }
        } else if (tabSection.tabConfig?.id === "existing-datacenters") {
          // Existing Datacenters within search radius around AOI
          const datacenterFeatures = existingDatacentersData?.datacenters?.features || [];
          if (
            datacenterFeatures.length > 0 &&
            !reportSections["existing_datacenters"]?.error
          ) {
            features = datacenterFeatures;
            useBuffer = true;
            bufferMiles = existingDatacentersData?.search_radius_miles || 0;

            // Add buffer circle around AOI centroid using search radius
            if (bufferMiles > 0) {
              const aoiFC: GeoJSON.FeatureCollection = {
                type: "FeatureCollection",
                features: aoiFeatures,
              };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, {
                steps: 64,
                units: "miles",
              });
              mapInstance.addSource("existing-datacenters-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "existing-datacenters-circle-line",
                type: "line",
                source: "existing-datacenters-circle",
                paint: {
                  "line-color": "#9B59B6",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            // Add existing datacenters source
            mapInstance.addSource("existing-datacenters-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Circle markers for datacenters
            mapInstance.addLayer({
              id: "existing-datacenters-circles",
              type: "circle",
              source: "existing-datacenters-source",
              filter: ["==", ["geometry-type"], "Point"],
              paint: {
                "circle-radius": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  5,
                  5,
                  10,
                  7,
                  15,
                  9,
                ],
                "circle-color": "#9B59B6",
                "circle-opacity": 0.9,
                "circle-stroke-color": "#000000",
                "circle-stroke-width": 1.5,
              },
            });

            // Labels: Name and Company
            mapInstance.addLayer({
              id: "existing-datacenters-labels",
              type: "symbol",
              source: "existing-datacenters-source",
              filter: ["==", ["geometry-type"], "Point"],
              layout: {
                "text-field": [
                  "concat",
                  ["coalesce", ["get", "name"], "Unnamed"],
                  " — ",
                  ["coalesce", ["get", "companyname"], ""],
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
                "text-anchor": "top",
                "text-offset": [0, 1.2],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "gas-pipelines") {
          // Gas Pipelines within search radius around AOI
          const pipelineFeatures = gasPipelinesData?.pipelines?.features || [];
          if (
            pipelineFeatures.length > 0 &&
            !reportSections["gas_pipelines"]?.error
          ) {
            features = pipelineFeatures;
            useBuffer = true;
            bufferMiles = gasPipelinesData?.search_radius_miles || 0;

            // Add buffer circle around AOI centroid using search radius
            if (bufferMiles > 0) {
              const aoiFC: GeoJSON.FeatureCollection = {
                type: "FeatureCollection",
                features: aoiFeatures,
              };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, {
                steps: 64,
                units: "miles",
              });
              mapInstance.addSource("gas-pipelines-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "gas-pipelines-circle-line",
                type: "line",
                source: "gas-pipelines-circle",
                paint: {
                  "line-color": "#FF0000",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            // Add gas pipelines source
            mapInstance.addSource("gas-pipelines-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Pipeline lines layer - color by typepipe (Interstate vs Intrastate)
            mapInstance.addLayer({
              id: "gas-pipelines-lines",
              type: "line",
              source: "gas-pipelines-source",
              filter: ["==", ["geometry-type"], "LineString"],
              paint: {
                "line-color": [
                  "case",
                  ["==", ["get", "typepipe"], "Interstate"], "#1E3A8A", // Dark blue for Interstate
                  ["==", ["get", "typepipe"], "Intrastate"], "#3B82F6", // Lighter blue for Intrastate
                  ["==", ["downcase", ["get", "typepipe"]], "interstate"], "#1E3A8A", // Handle lowercase
                  ["==", ["downcase", ["get", "typepipe"]], "intrastate"], "#3B82F6", // Handle lowercase
                  "#808080" // Default gray if typepipe is null or unknown
                ],
                "line-width": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  2,
                  12,
                  3,
                  16,
                  4,
                ],
                "line-opacity": 0.9,
              },
            });

            // Pipeline labels
            mapInstance.addLayer({
              id: "gas-pipelines-labels",
              type: "symbol",
              source: "gas-pipelines-source",
              filter: ["==", ["geometry-type"], "LineString"],
              layout: {
                "text-field": [
                  "concat",
                  ["coalesce", ["get", "operator"], "Unknown"],
                  " — ",
                  ["coalesce", ["get", "typepipe"], ""],
                  "",
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
                "text-anchor": "center",
                "text-offset": [0, 0],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
                "text-optional": true,
                "symbol-placement": "line",
                "text-rotation-alignment": "map",
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "nearby-water-body") {
          // Water Bodies within search radius around AOI
          const waterbodyFeatures = waterbodiesData?.waterbodies?.features || [];
          if (
            waterbodyFeatures.length > 0 &&
            !reportSections["waterbodies"]?.error
          ) {
            features = waterbodyFeatures;
            useBuffer = true;
            bufferMiles = waterbodiesData?.search_radius_miles || 0;

            // Add buffer circle around AOI centroid using search radius
            if (bufferMiles > 0) {
              const aoiFC: GeoJSON.FeatureCollection = {
                type: "FeatureCollection",
                features: aoiFeatures,
              };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, {
                steps: 64,
                units: "miles",
              });
              mapInstance.addSource("waterbodies-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "waterbodies-circle-line",
                type: "line",
                source: "waterbodies-circle",
                paint: {
                  "line-color": "#0066CC",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            // Add water bodies source
            mapInstance.addSource("waterbodies-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Water bodies fill layer
            mapInstance.addLayer({
              id: "waterbodies-fill",
              type: "fill",
              source: "waterbodies-source",
              filter: ["==", ["geometry-type"], "Polygon"],
              paint: {
                "fill-color": "#0066CC",
                "fill-opacity": 0.6,
              },
            });

            // Water bodies outline
            mapInstance.addLayer({
              id: "waterbodies-outline",
              type: "line",
              source: "waterbodies-source",
              filter: ["==", ["geometry-type"], "Polygon"],
              paint: {
                "line-color": "#004499",
                "line-width": 2,
                "line-opacity": 0.9,
              },
            });

            // Water bodies labels
            mapInstance.addLayer({
              id: "waterbodies-labels",
              type: "symbol",
              source: "waterbodies-source",
              filter: ["==", ["geometry-type"], "Polygon"],
              layout: {
                "text-field": [
                  "coalesce",
                  ["get", "featuretypelabel"],
                  ["get", "id3dhp"],
                  "Water Body",
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
                "text-anchor": "center",
                "text-allow-overlap": false,
                "text-ignore-placement": false,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "fiber-optics") {
          // Fiber Optics that intersect with AOI boundary
          const fiberFeatures = fiberOpticsData?.fiber_optics?.features || [];
          if (
            fiberFeatures.length > 0 &&
            !reportSections["fiber_optics"]?.error
          ) {
            features = fiberFeatures;
            useBuffer = false; // No buffer - only show intersecting features

            // Fit map to AOI
            fitMapToAOI(mapInstance, aoiFeatures);

            // Add fiber optics source
            mapInstance.addSource("fiber-optics-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Handle different geometry types - Point, LineString, or Polygon
            // Check if we have any Point geometries
            const hasPoints = features.some((f: any) => f.geometry?.type === "Point");
            const hasLines = features.some((f: any) => f.geometry?.type === "LineString" || f.geometry?.type === "MultiLineString");
            const hasPolygons = features.some((f: any) => f.geometry?.type === "Polygon" || f.geometry?.type === "MultiPolygon");

            // Circle markers for Point geometries
            if (hasPoints) {
              mapInstance.addLayer({
                id: "fiber-optics-circles",
                type: "circle",
                source: "fiber-optics-source",
                filter: ["==", ["geometry-type"], "Point"],
                paint: {
                  "circle-radius": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    5,
                    5,
                    10,
                    7,
                    15,
                    9,
                  ],
                  "circle-color": "#0066CC",
                  "circle-opacity": 0.9,
                  "circle-stroke-color": "#000000",
                  "circle-stroke-width": 1.5,
                },
              });
              hoverCleanups.push(
                attachHoverTooltip(mapInstance, "fiber-optics-circles")
              );
            }

            // Line layer for LineString geometries
            if (hasLines) {
              mapInstance.addLayer({
                id: "fiber-optics-lines",
                type: "line",
                source: "fiber-optics-source",
                filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]],
                paint: {
                  "line-color": "#0066CC",
                  "line-width": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    5,
                    2,
                    10,
                    3,
                    15,
                    4,
                  ],
                  "line-opacity": 0.9,
                },
              });
              hoverCleanups.push(
                attachHoverTooltip(mapInstance, "fiber-optics-lines")
              );
            }

            // Fill layer for Polygon geometries
            if (hasPolygons) {
              mapInstance.addLayer({
                id: "fiber-optics-fill",
                type: "fill",
                source: "fiber-optics-source",
                filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
                paint: {
                  "fill-color": "#0066CC",
                  "fill-opacity": 0.5,
                },
              });
              mapInstance.addLayer({
                id: "fiber-optics-outline",
                type: "line",
                source: "fiber-optics-source",
                filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
                paint: {
                  "line-color": "#0066CC",
                  "line-width": 2,
                  "line-opacity": 0.9,
                },
              });
              hoverCleanups.push(
                attachHoverTooltip(mapInstance, "fiber-optics-fill")
              );
            }

            // Labels: Brand Name and Technology (for all geometry types)
            mapInstance.addLayer({
              id: "fiber-optics-labels",
              type: "symbol",
              source: "fiber-optics-source",
              layout: {
                "text-field": [
                  "concat",
                  ["coalesce", ["get", "brand_name"], ["get", "provider_id"], "Fiber Location"],
                  " — ",
                  ["coalesce", ["get", "technology"], ""],
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
                "text-anchor": "top",
                "text-offset": [0, 1.2],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "protected-species-analysis") {
          // Protected Species Analysis
          const speciesFeatures = protectedSpeciesData?.species || [];
          if (
            speciesFeatures.length > 0 &&
            !reportSections["protected_species_analysis"]?.error
          ) {
            // Filter features with geometry first
            const validSpeciesFeatures = speciesFeatures.filter((species: any) => species?.geometry);
            
            // Create consistent identifier for each feature (prefer common_name, fallback to scientific_name)
            // This ensures we use the same identifier for both color assignment and matching
            const featuresWithIdentifier = validSpeciesFeatures.map((species: any) => {
              let area = 0;
              if (species.geometry) {
                try {
                  area = turf.area(species.geometry);
                  
                } catch (error) {
                  area = 0;
                  console.error('Error calculating area for species:', species.properties?.common_name || species.properties?.scientific_name, error);
                }
              }
              const speciesIdentifier = species.properties?.common_name || 
                                      species.properties?.scientific_name || 
                                      'Unknown Species';
              return {
                  ...species,
                  speciesIdentifier: speciesIdentifier,
                  calculatedArea: area
                };
              }).sort((a: any, b: any) => b.calculatedArea - a.calculatedArea);
            
            // Extract unique species from the consistent identifier (sorted alphabetically for consistent color assignment)
            const uniqueSpecies: any[] = [...new Set(
              featuresWithIdentifier.map((f: any) => f.speciesIdentifier)
            )].sort();
            
            // Define color palette for species (extended palette for many species)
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
            
            // Prepare features with assigned colors and consistent identifier
            features = featuresWithIdentifier.map((species: any) => {
              const assignedColor = speciesColorMap[species.speciesIdentifier] || '#CCCCCC';
              
              return {
                type: "Feature",
                geometry: species.geometry || null,
                properties: {
                  ...species.properties,
                  fillColor: assignedColor,
                  strokeColor: assignedColor,
                  assignedColor: assignedColor,
                  // CRITICAL: Add the consistent identifier used for matching
                  speciesIdentifier: species.speciesIdentifier
                },
              };
            });

           // Only proceed if we have valid features after filtering
            if (features.length > 0) {
              useBuffer = true;
              bufferMiles = 25.0; // Default buffer from backend API (request.buffer_miles default)
            }
            // Clear existing protected species layers before adding new ones
            const existingLayers = [
              "protected-species-analysis-fill",
              "protected-species-analysis-outline",
              "protected-species-analysis-labels",
              "protected-species-analysis-buffer"
            ];
            existingLayers.forEach(layerId => {
              if (mapInstance.getLayer(layerId)) {
                mapInstance.removeLayer(layerId);
              }
            });

            // Clear existing sources if they exist
            if (mapInstance.getSource("protected-species-analysis-source")) {
              mapInstance.removeSource("protected-species-analysis-source");
            }
            if (mapInstance.getSource("protected-species-analysis-circle")) {
              mapInstance.removeSource("protected-species-analysis-circle");
            }

            // Add buffer circle around AOI centroid using 25-mile radius
            if (bufferMiles > 0) {
              const aoiFC: GeoJSON.FeatureCollection = {
                type: "FeatureCollection",
                features: aoiFeatures,
              };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, {
                steps: 64,
                units: "miles",
              });
              mapInstance.addSource("protected-species-analysis-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "protected-species-analysis-buffer",
                type: "line",
                source: "protected-species-analysis-circle",
                paint: {
                  "line-color": "#FF0000",
                  "line-width": 4,
                  "line-dasharray": [2, 2],
                  "line-opacity": 0.8,
                },
              });
            }
            
            // Add species source (always add new since we cleared it above)
            mapInstance.addSource("protected-species-analysis-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });
            
            // Build color expression for dynamic species coloring
            // Use the consistent speciesIdentifier property for matching (like electrical uses service_territory_name)
            let colorExpression: any;
            
            if (uniqueSpecies.length === 0) {
              // No species - use simple fallback color
              colorExpression = "#CCCCCC";
            } else if (uniqueSpecies.length === 1) {
              // Single species - use simple color
              colorExpression = speciesColorMap[uniqueSpecies[0]] || "#CCCCCC";
            } else {
              // Multiple species - build case expression matching by speciesIdentifier
              colorExpression = ["case"];
              uniqueSpecies.forEach((speciesName) => {
                colorExpression.push(
                  ["==", ["get", "speciesIdentifier"], speciesName],
                  speciesColorMap[speciesName]
                );
              });
              colorExpression.push("#CCCCCC"); // Default fallback color
            }
            
            // Add species fill layer with dynamic color coding
            if (!mapInstance.getLayer("protected-species-analysis-fill")) {
              mapInstance.addLayer({
                id: "protected-species-analysis-fill",
                type: "fill",
                source: "protected-species-analysis-source",
                paint: {
                  "fill-color": colorExpression as any,
                  "fill-opacity": 0.6,
                },
              });
            } else {
              // Update existing layer paint property
              mapInstance.setPaintProperty("protected-species-analysis-fill", "fill-color", colorExpression);
            }
            
            // Add species outline layer with dynamic color coding
            if (!mapInstance.getLayer("protected-species-analysis-outline")) {
              mapInstance.addLayer({
                id: "protected-species-analysis-outline",
                type: "line",
                source: "protected-species-analysis-source",
                paint: {
                  "line-color": ["get", "assignedColor"],
                  "line-width": 2,
                },
              });
            } else {
              // Update existing layer paint property
              mapInstance.setPaintProperty("protected-species-analysis-outline", "line-color", ["get", "assignedColor"]);
            }
            
            // Add species labels layer (optional - showing common name)
            if (!mapInstance.getLayer("protected-species-analysis-labels")) {
              mapInstance.addLayer({
                id: "protected-species-analysis-labels",
                type: "symbol",
                source: "protected-species-analysis-source",
                layout: {
                  "text-field": [
                    "coalesce",
                    ["get", "common_name"],
                    ["get", "scientific_name"],
                    "Unknown Species"
                  ],
                  "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                  "text-size": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8,
                    10,
                    12,
                    12,
                    16,
                    14,
                  ],
                  "text-anchor": "center",
                  "text-offset": [0, 0],
                  "text-allow-overlap": false,
                  "text-ignore-placement": false,
                  "text-optional": true,
                },
                paint: {
                  "text-color": "#000000",
                  "text-halo-color": "#FFFFFF",
                  "text-halo-width": 2,
                },
              });
            }
          }
         } else if (tabSection.tabConfig?.id === "fcc" || tabSection.id === "aviation_communication_compliance-fcc") {
          // FCC Stations (TV, FM, AM, ASR) within search radius around AOI
          const tvFeatures = fccData?.tv_stations?.features || [];
          const fmFeatures = fccData?.fm_stations?.features || [];
          const amFeatures = fccData?.am_stations?.features || [];
          const asrFeatures = fccData?.asr_towers?.features || [];
          const allFeatures = [...tvFeatures, ...fmFeatures, ...amFeatures, ...asrFeatures];
          
          if (
            allFeatures.length > 0 &&
            !reportSections["fcc"]?.error
          ) {
            features = allFeatures;
            useBuffer = true;
            bufferMiles = fccData?.search_radius_miles || 0;

            // Add buffer circle around AOI centroid using search radius
            if (bufferMiles > 0) {
              const aoiFC: GeoJSON.FeatureCollection = {
                type: "FeatureCollection",
                features: aoiFeatures,
              };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, {
                steps: 64,
                units: "miles",
              });
              mapInstance.addSource("fcc-tv-stations-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "fcc-tv-stations-circle-line",
                type: "line",
                source: "fcc-tv-stations-circle",
                paint: {
                  "line-color": "#FF0000",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            // Add FCC layers (TV, FM, AM, ASR stations)
            // TV Stations
            if (tvFeatures.length > 0) {
              mapInstance.addSource("fcc-tv-stations-source", {
                type: "geojson",
                data: { type: "FeatureCollection", features: tvFeatures },
              });
              mapInstance.addLayer({
                id: "fcc-tv-stations-circles",
                type: "circle",
                source: "fcc-tv-stations-source",
                filter: ["==", ["geometry-type"], "Point"],
                paint: {
                  "circle-radius": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 5, 12, 7, 16, 9,
                  ],
                  "circle-color": "#9B59B6",
                  "circle-opacity": 0.9,
                  "circle-stroke-color": "#000000",
                  "circle-stroke-width": 1.5,
                },
              });
              mapInstance.addLayer({
                id: "fcc-tv-stations-labels",
                type: "symbol",
                source: "fcc-tv-stations-source",
                filter: ["==", ["geometry-type"], "Point"],
                layout: {
                  "text-field": [
                    "concat",
                    ["coalesce", ["get", "name"], "Unnamed"],
                    " — ",
                    ["coalesce", ["get", "call_sign"], ""],
                    " Ch.",
                    ["coalesce", ["to-string", ["get", "channel_number"]], ""],
                  ],
                  "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                  "text-size": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 10, 12, 12, 16, 14,
                  ],
                  "text-anchor": "top",
                  "text-offset": [0, 1.2],
                  "text-allow-overlap": false,
                  "text-ignore-placement": false,
                },
                paint: {
                  "text-color": "#000000",
                  "text-halo-color": "#FFFFFF",
                  "text-halo-width": 2,
                },
              });
            }

            // FM Stations
            if (fmFeatures.length > 0) {
              mapInstance.addSource("fcc-fm-stations-source", {
                type: "geojson",
                data: { type: "FeatureCollection", features: fmFeatures },
              });
              mapInstance.addLayer({
                id: "fcc-fm-stations-circles",
                type: "circle",
                source: "fcc-fm-stations-source",
                filter: ["==", ["geometry-type"], "Point"],
                paint: {
                  "circle-radius": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 5, 12, 7, 16, 9,
                  ],
                  "circle-color": "#42F5B3",
                  "circle-opacity": 0.9,
                  "circle-stroke-color": "#000000",
                  "circle-stroke-width": 1.5,
                },
              });
              mapInstance.addLayer({
                id: "fcc-fm-stations-labels",
                type: "symbol",
                source: "fcc-fm-stations-source",
                filter: ["==", ["geometry-type"], "Point"],
                layout: {
                  "text-field": [
                    "concat",
                    ["coalesce", ["get", "name"], "Unnamed"],
                    " — ",
                    ["coalesce", ["get", "call_sign"], ""],
                    " ",
                    ["coalesce", ["to-string", ["get", "frequency_mhz"]], ""],
                    " MHz",
                  ],
                  "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                  "text-size": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 10, 12, 12, 16, 14,
                  ],
                  "text-anchor": "top",
                  "text-offset": [0, 1.2],
                  "text-allow-overlap": false,
                  "text-ignore-placement": false,
                },
                paint: {
                  "text-color": "#000000",
                  "text-halo-color": "#FFFFFF",
                  "text-halo-width": 2,
                },
              });
            }

            // AM Stations
            if (amFeatures.length > 0) {
              mapInstance.addSource("fcc-am-stations-source", {
                type: "geojson",
                data: { type: "FeatureCollection", features: amFeatures },
              });
              mapInstance.addLayer({
                id: "fcc-am-stations-circles",
                type: "circle",
                source: "fcc-am-stations-source",
                filter: ["==", ["geometry-type"], "Point"],
                paint: {
                  "circle-radius": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 5, 12, 7, 16, 9,
                  ],
                  "circle-color": "#FFA500",
                  "circle-opacity": 0.9,
                  "circle-stroke-color": "#000000",
                  "circle-stroke-width": 1.5,
                },
              });
              mapInstance.addLayer({
                id: "fcc-am-stations-labels",
                type: "symbol",
                source: "fcc-am-stations-source",
                filter: ["==", ["geometry-type"], "Point"],
                layout: {
                  "text-field": [
                    "concat",
                    ["coalesce", ["get", "name"], "Unnamed"],
                    " — ",
                    ["coalesce", ["get", "call_sign"], ""],
                    " ",
                    ["coalesce", ["to-string", ["get", "frequency_khz"]], ""],
                    " kHz",
                  ],
                  "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                  "text-size": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 10, 12, 12, 16, 14,
                  ],
                  "text-anchor": "top",
                  "text-offset": [0, 1.2],
                  "text-allow-overlap": false,
                  "text-ignore-placement": false,
                },
                paint: {
                  "text-color": "#000000",
                  "text-halo-color": "#FFFFFF",
                  "text-halo-width": 2,
                },
              });
            }

            // ASR Towers
            if (asrFeatures.length > 0) {
              mapInstance.addSource("fcc-asr-towers-source", {
                type: "geojson",
                data: { type: "FeatureCollection", features: asrFeatures },
              });
              mapInstance.addLayer({
                id: "fcc-asr-towers-circles",
                type: "circle",
                source: "fcc-asr-towers-source",
                filter: ["==", ["geometry-type"], "Point"],
                paint: {
                  "circle-radius": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 5, 12, 7, 16, 9,
                  ],
                  "circle-color": "#FF1493",
                  "circle-opacity": 0.9,
                  "circle-stroke-color": "#000000",
                  "circle-stroke-width": 1.5,
                },
              });
              mapInstance.addLayer({
                id: "fcc-asr-towers-labels",
                type: "symbol",
                source: "fcc-asr-towers-source",
                filter: ["==", ["geometry-type"], "Point"],
                layout: {
                  "text-field": [
                    "concat",
                    ["coalesce", ["get", "asr_id"], "ASR Tower"],
                    " — ",
                    ["coalesce", ["get", "registration_number"], ""],
                    " ",
                    ["coalesce", ["to-string", ["get", "overall_height_agl_m"]], ""],
                    " m AGL",
                  ],
                  "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                  "text-size": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    8, 10, 12, 12, 16, 14,
                  ],
                  "text-anchor": "top",
                  "text-offset": [0, 1.2],
                  "text-allow-overlap": false,
                  "text-ignore-placement": false,
                },
                paint: {
                  "text-color": "#000000",
                  "text-halo-color": "#FFFFFF",
                  "text-halo-width": 2,
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "aviation-communication-compliance") {
          // FAA Obstacles within search radius around AOI
          const obstacleFeatures = faaObstaclesData?.obstacles?.features || [];
          if (
            obstacleFeatures.length > 0 &&
            !reportSections["aviation_communication_compliance"]?.error
          ) {
            features = obstacleFeatures;
            useBuffer = true;
            bufferMiles = faaObstaclesData?.search_radius_miles || 0;

            // Add buffer circle around AOI centroid using search radius
            if (bufferMiles > 0) {
              const aoiFC: GeoJSON.FeatureCollection = {
                type: "FeatureCollection",
                features: aoiFeatures,
              };
              const centerPt = turf.centerOfMass(aoiFC).geometry;
              const circle = turf.circle(centerPt, bufferMiles, {
                steps: 64,
                units: "miles",
              });
              mapInstance.addSource("faa-obstacles-circle", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [circle] },
              });
              mapInstance.addLayer({
                id: "faa-obstacles-circle-line",
                type: "line",
                source: "faa-obstacles-circle",
                paint: {
                  "line-color": "#FF0000",
                  "line-width": 2.5,
                  "line-opacity": 0.8,
                  "line-dasharray": [5, 5],
                },
              });
            }

            // Add FAA obstacles source
            mapInstance.addSource("faa-obstacles-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Circle markers for obstacles
            mapInstance.addLayer({
              id: "faa-obstacles-circles",
              type: "circle",
              source: "faa-obstacles-source",
              filter: ["==", ["geometry-type"], "Point"],
              paint: {
                "circle-radius": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  5,
                  5,
                  10,
                  7,
                  15,
                  9,
                ],
                "circle-color": "#FF6B6B",
                "circle-opacity": 0.9,
                "circle-stroke-color": "#000000",
                "circle-stroke-width": 1.5,
              },
            });

            // Labels: Name and Height
            mapInstance.addLayer({
              id: "faa-obstacles-labels",
              type: "symbol",
              source: "faa-obstacles-source",
              filter: ["==", ["geometry-type"], "Point"],
              layout: {
                "text-field": [
                  "concat",
                  ["coalesce", ["get", "name"], ["coalesce", ["get", "study_number"], "Obstacle"]],
                  " — ",
                  ["coalesce", ["get", "agl_height_ft"], "0"],
                  " ft AGL",
                ],
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-size": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  10,
                  12,
                  12,
                  16,
                  14,
                ],
                "text-anchor": "top",
                "text-offset": [0, 1.2],
                "text-allow-overlap": false,
                "text-ignore-placement": false,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "low-income") {
          // Get financial incentives data (split payload: lowIncome + energyCommunity)
          const financialData = reportSections["financial_incentives"]
            ?.data as any;

          if (
            financialData?.lowIncome?.features &&
            !reportSections["financial_incentives"]?.error
          ) {
            // Filter for low-income community layers
            const lowIncomeLayers = [
              "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County",
              "Additional Selection Criteria  Geographic Option 1  CEJST Energy",
              "Category_1_Eligibility_from_20240901_through",
            ];

            const lowIncomeFeatures = financialData.lowIncome.features.filter(
              (feature: any) =>
                lowIncomeLayers.includes(feature.properties?.layer_name)
            );

            if (lowIncomeFeatures.length > 0) {
              features = lowIncomeFeatures;

              // Color mapping for low-income layers
              const lowIncomeColorMap: Record<string, string> = {
                "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County":
                  "#814b94", // deep lavender
                "Additional Selection Criteria  Geographic Option 1  CEJST Energy":
                  "#d3c3dd", // light lavender
                Category_1_Eligibility_from_20240901_through: "#84b69a", // sage green
              };

              // Process features with color assignments
              const processedFeatures = features.map((feature: any) => ({
                ...feature,
                properties: {
                  ...feature.properties,
                  fillColor:
                    lowIncomeColorMap[feature.properties.layer_name] ||
                    "#CCCCCC",
                  fillOpacity: 0.7,
                  strokeColor: "#000000",
                  strokeWidth: 1,
                },
              }));

              mapInstance.addSource("financial-incentives-source", {
                type: "geojson",
                data: {
                  type: "FeatureCollection",
                  features: processedFeatures,
                },
              });

              mapInstance.addLayer({
                id: "financial-incentives-fill",
                type: "fill",
                source: "financial-incentives-source",
                paint: {
                  "fill-color": ["get", "fillColor"],
                  "fill-opacity": ["get", "fillOpacity"],
                },
              });

              mapInstance.addLayer({
                id: "financial-incentives-outline",
                type: "line",
                source: "financial-incentives-source",
                paint: {
                  "line-color": ["get", "strokeColor"],
                  "line-width": ["get", "strokeWidth"],
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "energy-community") {
          // Get split financial incentives data
          const fiSection = reportSections["financial_incentives"];
          const fiData = fiSection?.data as any;
          if (fiData && !fiSection?.error) {
            const ecFeatures = (fiData.energyCommunity?.features ||
              []) as any[];
            if (ecFeatures.length > 0) {
              const processed = ecFeatures.map((f: any) => ({
                ...f,
                properties: {
                  ...f.properties,
                  fillColor: energyCommunityFillColor(
                    f.properties?.symbology || f.properties?.status,
                    f.properties?.fillColor,
                  ),
                  // Ensure adequate visibility
                  fillOpacity: Math.max(f.properties?.fillOpacity ?? 0.7, 0.6),
                  strokeColor: f.properties?.strokeColor || "#000000",
                  strokeWidth: f.properties?.strokeWidth ?? 1,
                },
              }));

              mapInstance.addSource("financial-incentives-source", {
                type: "geojson",
                data: { type: "FeatureCollection", features: processed },
              });

              // Expose to bounds-fitting/screenshot path
              features = processed;

              mapInstance.addLayer({
                id: "financial-incentives-fill",
                type: "fill",
                source: "financial-incentives-source",
                paint: {
                  "fill-color": ["get", "fillColor"],
                  "fill-opacity": ["get", "fillOpacity"],
                },
              });

              mapInstance.addLayer({
                id: "financial-incentives-outline",
                type: "line",
                source: "financial-incentives-source",
                paint: {
                  "line-color": ["get", "strokeColor"],
                  "line-width": ["get", "strokeWidth"],
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "opportunity-zones") {
          // Get split financial incentives data
          const fiSection = reportSections["financial_incentives"];
          const fiData = fiSection?.data as any;
          if (fiData && !fiSection?.error) {
            const ozFeatures = (fiData.opportunityZones?.features ||
              []) as any[];
            if (ozFeatures.length > 0) {
              // Process opportunity zones features with styling
              const processed = ozFeatures.map((f: any) => ({
                ...f,
                properties: {
                  ...f.properties,
                  fillColor: f.properties?.fillColor || "#6DE1D2",
                  fillOpacity: Math.max(f.properties?.fillOpacity ?? 0.6, 0.6),
                  strokeColor: f.properties?.strokeColor || "#000000",
                  strokeWidth: f.properties?.strokeWidth ?? 2,
                },
              }));

              mapInstance.addSource("financial-incentives-source", {
                type: "geojson",
                data: { type: "FeatureCollection", features: processed },
              });

              // Expose to bounds-fitting/screenshot path
              features = processed;

              mapInstance.addLayer({
                id: "financial-incentives-fill",
                type: "fill",
                source: "financial-incentives-source",
                paint: {
                  "fill-color": ["get", "fillColor"],
                  "fill-opacity": ["get", "fillOpacity"],
                },
              });

              mapInstance.addLayer({
                id: "financial-incentives-outline",
                type: "line",
                source: "financial-incentives-source",
                paint: {
                  "line-color": ["get", "strokeColor"],
                  "line-width": ["get", "strokeWidth"],
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "federal-wetlands") {
          fitMapToAOI(mapInstance, aoiFeatures);
          if (
            environmentalData?.federal_wetlands_analysis?.features?.length >
              0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            features = environmentalData.federal_wetlands_analysis.features;

            // Add federal wetlands source
            mapInstance.addSource("federal-wetlands-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Add federal wetlands layers with color coding
            mapInstance.addLayer({
              id: "federal-wetlands-fill",
              type: "fill",
              source: "federal-wetlands-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": 1,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "state-wetlands") {
          fitMapToAOI(mapInstance, aoiFeatures);
          if (
            environmentalData?.state_wetlands_analysis?.features?.length > 0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            features = environmentalData.state_wetlands_analysis.features;

            // Add state wetlands source
            mapInstance.addSource("state-wetlands-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Add state wetlands layers with color coding
            mapInstance.addLayer({
              id: "state-wetlands-fill",
              type: "fill",
              source: "state-wetlands-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": 1,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "land-cover") {
          fitMapToAOI(mapInstance, aoiFeatures);
          if (
            environmentalData?.land_cover_analysis?.features?.length > 0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            features = environmentalData.land_cover_analysis.features;
            mapInstance.addSource("land-cover-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });
            mapInstance.addLayer({
              id: "land-cover-fill",
              type: "fill",
              source: "land-cover-source",
              paint: {
                "fill-color": ["coalesce", ["get", "fillColor"], "#808080"],
                "fill-opacity": ["coalesce", ["get", "fillOpacity"], 0.85],
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "fema") {
          if (
            environmentalData?.fema_analysis?.features?.length > 0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            features = environmentalData.fema_analysis.features;

            // Add fema source
            mapInstance.addSource("fema-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Add fema layers with color coding
            mapInstance.addLayer({
              id: "fema-fill",
              type: "fill",
              source: "fema-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": 1,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "te-species") {
          useBuffer = true;
          bufferMiles = 5; // 5-mile buffer for te-species

          // Create buffer from AOI centroid
          const aoiCentroid = turf.centroid(
            turf.featureCollection(aoiFeatures)
          );
          const bufferFeature = turf.buffer(aoiCentroid, 5, { units: "miles" });

          if (
            environmentalData?.te_species_analysis?.critical_habitats.length >
              0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            // Features are available - show both features and buffer
            features = environmentalData.te_species_analysis.critical_habitats;

            const bufferedFeatures = features.map((feature) => {
              try {
                const buffered = turf.buffer(aoiCentroid, 5, {
                  units: "miles",
                });
                if (buffered) {
                  return {
                    ...buffered,
                    properties: {
                      ...buffered.properties,
                      isBuffer: true,
                    },
                  };
                }
                return feature;
              } catch (error) {
                console.error("Error creating buffer for feature:", error);
                return feature;
              }
            });

            // Combine original features with buffered features
            const allFeatures = [...features, ...bufferedFeatures];

            // Add te species source
            mapInstance.addSource("te-species-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: allFeatures },
            });

            // Add buffer layer first (so it appears behind the main features)
            mapInstance.addLayer({
              id: "te-species-buffer",
              type: "line",
              source: "te-species-source",
              filter: ["==", ["get", "isBuffer"], true],
              paint: {
                "line-color": "#FFD700", // Yellow color
                "line-width": 3,
                "line-dasharray": [2, 2], // Dotted pattern
                "line-opacity": 0.8,
              },
            });

            // Add te species layers with color coding
            mapInstance.addLayer({
              id: "te-species-fill",
              type: "fill",
              source: "te-species-source",
              filter: ["!=", ["get", "isBuffer"], true], // Only show non-buffer features
              paint: {
                "fill-color": "#FF4444", // Critical habitat red
                "fill-opacity": 0.6,
              },
            });

            mapInstance.addLayer({
              id: "te-species-outline",
              type: "line",
              source: "te-species-source",
              filter: ["!=", ["get", "isBuffer"], true], // Only show non-buffer features
              paint: { "line-color": "#AA0000", "line-width": 2 },
            });
          } else {
            // No features available - show only buffer

            if (bufferFeature) {
              // Add buffer-only source
              fitMapToAOI(mapInstance, [bufferFeature]);
              mapInstance.addSource("te-species-source", {
                type: "geojson",
                data: {
                  type: "FeatureCollection",
                  features: [
                    {
                      ...bufferFeature,
                      properties: {
                        ...bufferFeature.properties,
                        isBuffer: true,
                      },
                    },
                  ],
                },
              });

              // Add buffer layer only
              mapInstance.addLayer({
                id: "te-species-buffer",
                type: "line",
                source: "te-species-source",
                paint: {
                  "line-color": "#FFD700", // Yellow color
                  "line-width": 3,
                  "line-dasharray": [2, 2], // Dotted pattern
                  "line-opacity": 0.8,
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "archaeological") {
          useBuffer = true;
          bufferMiles = 2; // 2-mile buffer for archaeological

          // Create buffer from AOI centroid
          const aoiCentroid = turf.centroid(
            turf.featureCollection(aoiFeatures)
          );
          const bufferFeature = turf.buffer(aoiCentroid, 2, { units: "miles" });

          if (
            environmentalData?.archaeological_analysis?.site_features?.length >
              0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            // Features are available - show both features and buffer
            features = environmentalData.archaeological_analysis.site_features;

            const bufferedFeatures = features.map((feature) => {
              try {
                const buffered = turf.buffer(aoiCentroid, 2, {
                  units: "miles",
                });
                if (buffered) {
                  return {
                    ...buffered,
                    properties: {
                      ...buffered.properties,
                      isBuffer: true,
                    },
                  };
                }
                return feature;
              } catch (error) {
                console.error(
                  "Error creating buffer for archaeological feature:",
                  error
                );
                return feature;
              }
            });

            // Combine original features with buffered features
            const allFeatures = [...features, ...bufferedFeatures];

            // Add archaeological source
            mapInstance.addSource("archaeological-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: allFeatures },
            });

            // Add buffer layer first (so it appears behind the main features)
            mapInstance.addLayer({
              id: "archaeological-buffer",
              type: "line",
              source: "archaeological-source",
              filter: ["==", ["get", "isBuffer"], true],
              paint: {
                "line-color": "#FFD700", // Yellow color
                "line-width": 3,
                "line-dasharray": [2, 2], // Dotted pattern
                "line-opacity": 0.8,
              },
            });

            // Add fill layer for polygon features
            mapInstance.addLayer({
              id: "archaeological-fill",
              type: "fill",
              source: "archaeological-source",
              filter: [
                "all",
                ["==", ["geometry-type"], "Polygon"],
                ["!=", ["get", "isBuffer"], true],
              ],
              paint: {
                "fill-color": "#FF8C00",
                "fill-opacity": 0.6,
              },
            });

            // Add outline layer for polygon features
            mapInstance.addLayer({
              id: "archaeological-outline",
              type: "line",
              source: "archaeological-source",
              filter: [
                "all",
                ["==", ["geometry-type"], "Polygon"],
                ["!=", ["get", "isBuffer"], true],
              ],
              paint: {
                "line-color": "#FF8C00",
                "line-width": 2,
              },
            });

            // Add circle layer for point features
            mapInstance.addLayer({
              id: "archaeological-points",
              type: "circle",
              source: "archaeological-source",
              filter: [
                "all",
                ["==", ["geometry-type"], "Point"],
                ["!=", ["get", "isBuffer"], true],
              ],
              paint: {
                "circle-color": "#FF8C00",
                "circle-radius": 8,
                "circle-stroke-color": "#FF8C00",
                "circle-stroke-width": 2,
                "circle-opacity": 0.8,
                "circle-stroke-opacity": 1,
              },
            });
          } else {
            // No features available - show only buffer
            if (bufferFeature) {
              // Add buffer-only source
              fitMapToAOI(mapInstance, [bufferFeature]);
              mapInstance.addSource("archaeological-source", {
                type: "geojson",
                data: {
                  type: "FeatureCollection",
                  features: [
                    {
                      ...bufferFeature,
                      properties: {
                        ...bufferFeature.properties,
                        isBuffer: true,
                      },
                    },
                  ],
                },
              });

              // Add buffer layer only
              mapInstance.addLayer({
                id: "archaeological-buffer",
                type: "line",
                source: "archaeological-source",
                paint: {
                  "line-color": "#FFD700", // Yellow color
                  "line-width": 3,
                  "line-dasharray": [2, 2], // Dotted pattern
                  "line-opacity": 0.8,
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "conservation") {
          useBuffer = true;
          bufferMiles = 2; // 2-mile buffer for conservation

          // Create buffer from AOI centroid
          const aoiCentroid = turf.centroid(
            turf.featureCollection(aoiFeatures)
          );
          const bufferFeature = turf.buffer(aoiCentroid, 2, { units: "miles" });

          if (
            environmentalData?.conservation_analysis?.conservation_features
              ?.length > 0 &&
            !reportSections["environmental_due_diligence"]?.error
          ) {
            // Features are available - show both features and buffer
            features =
              environmentalData.conservation_analysis.conservation_features;

            const bufferedFeatures = features.map((feature) => {
              try {
                const buffered = turf.buffer(aoiCentroid, 2, {
                  units: "miles",
                });
                if (buffered) {
                  return {
                    ...buffered,
                    properties: {
                      ...buffered.properties,
                      isBuffer: true,
                    },
                  };
                }
                return feature;
              } catch (error) {
                console.error(
                  "Error creating buffer for conservation feature:",
                  error
                );
                return feature;
              }
            });

            // Combine original features with buffered features
            const allFeatures = [...features, ...bufferedFeatures];

            // Add conservation source and layers
            mapInstance.addSource("conservation-source", {
              type: "geojson",
              data: {
                type: "FeatureCollection",
                features: allFeatures,
              },
            });

            // Add buffer layer first (so it appears behind the main features)
            mapInstance.addLayer({
              id: "conservation-buffer",
              type: "line",
              source: "conservation-source",
              filter: ["==", ["get", "isBuffer"], true],
              paint: {
                "line-color": "#FFD700", // Yellow color
                "line-width": 3,
                "line-dasharray": [2, 2], // Dotted pattern
                "line-opacity": 0.8,
              },
            });

            // Add fill layer for polygon features
            mapInstance.addLayer({
              id: "conservation-fill",
              type: "fill",
              source: "conservation-source",
              filter: [
                "all",
                ["==", ["geometry-type"], "Polygon"],
                ["!=", ["get", "isBuffer"], true],
              ],
              paint: {
                "fill-color": "#4A90E2",
                "fill-opacity": 0.6,
              },
            });

            // Add outline layer for polygon features
            mapInstance.addLayer({
              id: "conservation-outline",
              type: "line",
              source: "conservation-source",
              filter: [
                "all",
                ["==", ["geometry-type"], "Polygon"],
                ["!=", ["get", "isBuffer"], true],
              ],
              paint: {
                "line-color": "#2E5BB8",
                "line-width": 2,
              },
            });

            // Add circle layer for point features
            mapInstance.addLayer({
              id: "conservation-points",
              type: "circle",
              source: "conservation-source",
              filter: [
                "all",
                ["==", ["geometry-type"], "Point"],
                ["!=", ["get", "isBuffer"], true],
              ],
              paint: {
                "circle-color": "#4A90E2",
                "circle-radius": 8,
                "circle-stroke-color": "#2E5BB8",
                "circle-stroke-width": 2,
                "circle-opacity": 0.8,
                "circle-stroke-opacity": 1,
              },
            });
          } else {
            // No features available - show only buffer
            if (bufferFeature) {
              // Add buffer-only source
              fitMapToAOI(mapInstance, [bufferFeature]);
              mapInstance.addSource("conservation-source", {
                type: "geojson",
                data: {
                  type: "FeatureCollection",
                  features: [
                    {
                      ...bufferFeature,
                      properties: {
                        ...bufferFeature.properties,
                        isBuffer: true,
                      },
                    },
                  ],
                },
              });

              // Add buffer layer only
              mapInstance.addLayer({
                id: "conservation-buffer",
                type: "line",
                source: "conservation-source",
                paint: {
                  "line-color": "#FFD700", // Yellow color
                  "line-width": 3,
                  "line-dasharray": [2, 2], // Dotted pattern
                  "line-opacity": 0.8,
                },
              });
            }
          }
        } else if (tabSection.tabConfig?.id === "soil-analysis") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;
            fitMapToAOI(mapInstance, aoiFeatures);

            // Add soil source
            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features },
            });

            // Add soil fill layer (no fill for soil analysis)
            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": "#FFA500",
                "fill-opacity": 0.0, // No fill for soil analysis
              },
            });

            // Add soil outline layer
            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": "#FFA500",
                "line-width": 2,
              },
            });

            // Add soil labels layer
            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "corrosivity") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            // Process features with corrosivity colors
            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "corrosivity"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            // Add soil labels layer
            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "ph") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            // Process features with pH colors
            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "ph"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            // Add soil labels layer
            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "hydric") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            // Process features with hydric colors
            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "hydric"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            // Add soil labels layer
            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "hydrologic_group") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            // Process features with Hydrologic Soil Group colors
            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "hydrologic_group"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            // Add soil labels layer
            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "kfactor") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            // Process features with K-factor colors
            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "kfactor"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "flooding") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            // Process features with flooding colors
            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "flooding"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            // Add soil labels layer
            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "water_table") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "water_table"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
        } else if (tabSection.tabConfig?.id === "bedrock_depth") {
          if (
            soilData?.geojson?.features &&
            !reportSections["soil_survey"]?.error
          ) {
            features = soilData.geojson.features;

            const processedFeatures = features.map((feature: any) => ({
              ...feature,
              properties: {
                ...feature.properties,
                fillColor: getSoilColor(feature, "bedrock_depth"),
                fillOpacity: 0.5,
                strokeColor: "#000000",
                strokeWidth: 1,
              },
            }));

            mapInstance.addSource("soil-source", {
              type: "geojson",
              data: { type: "FeatureCollection", features: processedFeatures },
            });

            mapInstance.addLayer({
              id: "soil-fill",
              type: "fill",
              source: "soil-source",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });

            mapInstance.addLayer({
              id: "soil-outline",
              type: "line",
              source: "soil-source",
              paint: {
                "line-color": ["get", "strokeColor"],
                "line-width": ["get", "strokeWidth"],
              },
            });

            mapInstance.addLayer({
              id: "soil-labels",
              type: "symbol",
              source: "soil-source",
              layout: {
                "text-field": ["get", "musym"],
                "text-size": 14,
                "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                "text-offset": [0, 0.6],
                "text-anchor": "top",
                "text-allow-overlap": true,
              },
              paint: {
                "text-color": "#000000",
                "text-halo-color": "#ffffff",
                "text-halo-width": 1.5,
              },
            });
          }
      } else if (tabSection.tabConfig?.id === "farmland_classification") {
        if (
          soilData?.geojson?.features &&
          !reportSections["soil_survey"]?.error
        ) {
          features = soilData.geojson.features;

          const processedFeatures = features.map((feature: any) => ({
            ...feature,
            properties: {
              ...feature.properties,
              fillColor: getSoilColor(feature, "farmland_classification"),
              fillOpacity: 0.5,
              strokeColor: "#000000",
              strokeWidth: 1,
            },
          }));

          mapInstance.addSource("soil-source", {
            type: "geojson",
            data: { type: "FeatureCollection", features: processedFeatures },
          });

          mapInstance.addLayer({
            id: "soil-fill",
            type: "fill",
            source: "soil-source",
            paint: {
              "fill-color": ["get", "fillColor"],
              "fill-opacity": ["get", "fillOpacity"],
            },
          });

          mapInstance.addLayer({
            id: "soil-outline",
            type: "line",
            source: "soil-source",
            paint: {
              "line-color": ["get", "strokeColor"],
              "line-width": ["get", "strokeWidth"],
            },
          });

          mapInstance.addLayer({
            id: "soil-labels",
            type: "symbol",
            source: "soil-source",
            layout: {
              "text-field": ["get", "musym"],
              "text-size": 14,
              "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
              "text-offset": [0, 0.6],
              "text-anchor": "top",
              "text-allow-overlap": true,
            },
            paint: {
              "text-color": "#000000",
              "text-halo-color": "#ffffff",
              "text-halo-width": 1.5,
            },
          });
        }
        }

        // Calculate bounds and fit map - prioritize buffer when useBuffer is true
        if (features.length > 0) {
          const bounds = new mapboxgl.LngLatBounds();

          if (useBuffer && bufferMiles > 0) {
            const bufferFeature = turf.buffer(
              turf.centroid(turf.featureCollection(aoiFeatures)),
              bufferMiles,
              { units: "miles" }
            );

            if (bufferFeature && bufferFeature.geometry) {
              // Extract coordinates from buffer polygon
              if (bufferFeature.geometry.type === "Polygon") {
                bufferFeature.geometry.coordinates[0].forEach(
                  (coord: number[]) => {
                    bounds.extend([coord[0], coord[1]]);
                  }
                );
              } else if (bufferFeature.geometry.type === "MultiPolygon") {
                bufferFeature.geometry.coordinates.forEach(
                  (polygon: number[][][]) => {
                    polygon[0].forEach((coord: number[]) =>
                      bounds.extend([coord[0], coord[1]])
                    );
                  }
                );
              }

              // Add some padding to the buffer bounds
              const sw = bounds.getSouthWest();
              const ne = bounds.getNorthEast();
              const paddingDegrees = 0.01; // Small padding
              bounds.extend([sw.lng - paddingDegrees, sw.lat - paddingDegrees]);
              bounds.extend([ne.lng + paddingDegrees, ne.lat + paddingDegrees]);
            }
          } else {
            // Add all feature coordinates to bounds
            features.forEach((feature) => {
              if (feature.geometry) {
                if (feature.geometry.type === "Point") {
                  bounds.extend(
                    feature.geometry.coordinates as [number, number]
                  );
                } else if (feature.geometry.type === "LineString") {
                  feature.geometry.coordinates.forEach((coord: number[]) =>
                    bounds.extend(coord as [number, number])
                  );
                } else if (feature.geometry.type === "MultiLineString") {
                  feature.geometry.coordinates.forEach((line: number[][]) => {
                    line.forEach((coord: number[]) =>
                      bounds.extend(coord as [number, number])
                    );
                  });
                } else if (feature.geometry.type === "Polygon") {
                  feature.geometry.coordinates[0].forEach((coord: number[]) =>
                    bounds.extend(coord as [number, number])
                  );
                } else if (feature.geometry.type === "MultiPolygon") {
                  feature.geometry.coordinates.forEach(
                    (polygon: number[][][]) => {
                      polygon[0].forEach((coord: number[]) =>
                        bounds.extend(coord as [number, number])
                      );
                    }
                  );
                }
              }
            });

            // Add AOI features to bounds as well
            aoiFeatures.forEach((feature) => {
              if (feature.geometry.type === "Polygon") {
                feature.geometry.coordinates[0].forEach((coord: number[]) => {
                  bounds.extend([coord[0], coord[1]]);
                });
              }
            });
          }

          // Fit map to bounds with padding
          // Ensure AOI stays fully in frame for wetlands (features can skew the fit)
          const currentTabId = tabSection.tabConfig?.id;
          if (
            currentTabId === "federal-wetlands" ||
            currentTabId === "state-wetlands" ||
            currentTabId === "fema"
          ) {
            try {
              const aoiBbox = turf.bbox(turf.featureCollection(aoiFeatures));
              // aoiBbox = [minLng, minLat, maxLng, maxLat]
              bounds.extend([aoiBbox[0], aoiBbox[1]]);
              bounds.extend([aoiBbox[2], aoiBbox[3]]);
            } catch (_) {
              // no-op if AOI invalid for any reason
            }
          }
          mapInstance.fitBounds(bounds, {
            padding: {
              top: 200,
              bottom: 200,
              left: 100,
              right: 100,
            },
            animate: false,
          });
        }

        // Wait for layers to actually load and render before capturing screenshot
        const waitForLayersToLoad = () => {
          let captured = false; // Flag to prevent double capture

          // For GeoJSON sources, data loads immediately, so just wait for map to finish rendering
          mapInstance.once("idle", () => {
            if (captured) return; // Prevent double execution
            captured = true;
            try {
              console.info("[ReportLayout] SSCapture triggered", {
                phase: "phase2",
                sectionId: tabSection.id,
                tabId: tabSection.tabConfig?.id || tabSection.tabId,
              });
            } catch {}
            // Pass species data for protected species analysis screenshots
            const speciesDataForScreenshot = tabSection.tabId === 'protected-species-analysis' 
              ? (protectedSpeciesData?.species || [])
              : undefined;
            
            captureMapScreenshot(
              { current: mapInstance },
              aoiFeatures,
              tabSection.tabId,
              false,
              undefined,
              (screenshotDataUrl) => {
                if (tabSection.tabConfig?.id) {
                  // Handle ZoneScreenshotResult (no data available case)
                  if (typeof screenshotDataUrl === 'object' && 'success' in screenshotDataUrl) {
                    const result = screenshotDataUrl as ZoneScreenshotResult;
                    if (!result.success) {
                      console.log(`Screenshot not available for ${tabSection.tabConfig.id}: ${result.message}`);
                      // Store the message as a placeholder
                      updateSectionScreenshot(tabSection.tabConfig.id, `NO_DATA:${result.message || 'Data not available'}`);
                    } else if (result.data) {
                      updateSectionScreenshot(tabSection.tabConfig.id, result.data);
                    }
                  } else {
                    updateSectionScreenshot(
                      tabSection.tabConfig.id,
                      screenshotDataUrl as string | string[]
                    );
                  }
                }

                // Clear all layers after screenshot capture
                cancelWindTurbinesInBuffer(mapInstance);
                hoverCleanups.forEach((fn) => {
                  try {
                    fn();
                  } catch {}
                });
                const allLayers = [
                  "service-territories-fill",
                  "service-territories-outline",
                  "service-territories-labels",
                  "infra-distribution-1mi-line",
                  "infra-distribution-1mi-points",
                  "infra-distribution-1mi-fill",
                  "infra-distribution-1mi-line-labels",
                  "infra-distribution-1mi-point-labels",
                  "infra-distribution-1mi-polygon-labels",
                  "distribution-circle-1mi-line",
                  "infra-transmission-5mi-line",
                  "infra-transmission-5mi-labels",
                  "transmission-circle-5mi-line",
                  "infra-substations-5mi-circle",
                  "infra-substations-5mi-labels",
                  "substations-circle-5mi-line",
                  "substations-buffer",
                  "power-plants-circles",
                  "power-plants-labels",
                  "power-plants-circle-line",
                  "wind-turbines-in-buffer",
                  "existing-datacenters-circles",
                  "existing-datacenters-labels",
                  "existing-datacenters-circle-line",
                  "gas-pipelines-lines",
                  "gas-pipelines-labels",
                  "gas-pipelines-circle-line",
                  "waterbodies-fill",
                  "waterbodies-outline",
                  "waterbodies-labels",
                  "waterbodies-circle-line",
                  "fiber-optics-circles",
                  "fiber-optics-lines",
                  "fiber-optics-fill",
                  "fiber-optics-outline",
                  "fiber-optics-labels",
                  "federal-wetlands-fill",
          "land-cover-fill",
                  "state-wetlands-fill",
                  "fema-fill",
                  "te-species-buffer",
                  "te-species-fill",
                  "te-species-outline",
                  "archaeological-buffer",
                  "archaeological-fill",
                  "archaeological-outline",
                  "archaeological-points",
                  "conservation-buffer",
                  "conservation-fill",
                  "conservation-outline",
                  "conservation-points",
                  "soil-fill",
                  "soil-outline",
                  "soil-labels",
                  "financial-incentives-fill",
                  "financial-incentives-outline",
                  "protected-species-analysis-buffer",
                  "protected-species-analysis-fill",
                  "protected-species-analysis-outline",
                  "protected-species-analysis-labels",
                ];
                const allSources = [
                  "service-territories-source",
                  "infra-distribution-1mi",
                  "distribution-circle-1mi",
                  "infra-transmission-5mi",
                  "transmission-circle-5mi",
                  "infra-substations-5mi",
                  "substations-circle-5mi",
                  "substations-buffer-source",
                  "power-plants-source",
                  "power-plants-circle",
                  "wind-turbines-in-buffer",
                  "existing-datacenters-source",
                  "existing-datacenters-circle",
                  "gas-pipelines-source",
                  "gas-pipelines-circle",
                  "waterbodies-source",
                  "waterbodies-circle",
                  "fiber-optics-source",
                  "federal-wetlands-source",
                  "land-cover-source",
                  "state-wetlands-source",
                  "fema-source",
                  "te-species-source",
                  "archaeological-source",
                  "conservation-source",
                  "soil-source",
                  "financial-incentives-source",
                  "protected-species-analysis-source",
                  "protected-species-analysis-circle",
                ];

                // Remove all layers
                allLayers.forEach((layerId) => {
                  if (mapInstance.getLayer(layerId)) {
                    mapInstance.removeLayer(layerId);
                  }
                });

                // Remove all sources
                allSources.forEach((sourceId) => {
                  if (mapInstance.getSource(sourceId)) {
                    mapInstance.removeSource(sourceId);
                  }
                });

                // Fit map back to AOI after clearing layers
                fitMapToAOI(mapInstance, aoiFeatures);

                // Process next tab after cleanup
                setTimeout(() => processNextTab(tabIndex + 1), 300);
              },
              environmentalData,
              /* showParcelOverlay */ shouldShowParcelOverlayForTab(
                tabSection.tabConfig?.id ?? tabSection.tabId
              ),
              undefined, // maxWaitMs
              speciesDataForScreenshot // speciesData
            );
          }); // 5 second delay for protected-species-analysis

          // Safety fallback in case idle event doesn't fire
          setTimeout(() => {
            if (captured) return; // Prevent double execution
            captured = true;
            try {
              console.info("[ReportLayout] SSCapture triggered", {
                phase: "phase2-fallback",
                sectionId: tabSection.id,
                tabId: tabSection.tabConfig?.id || tabSection.tabId,
              });
            } catch {}
            // Pass species data for protected species analysis screenshots
            const speciesDataForScreenshot2 = tabSection.tabId === 'protected-species-analysis' 
              ? (protectedSpeciesData?.species || [])
              : undefined;
            
            captureMapScreenshot(
              { current: mapInstance },
              aoiFeatures,
              tabSection.tabId,
              false,
              undefined,
              (screenshotDataUrl) => {
                if (tabSection.tabConfig?.id) {
                  // Handle ZoneScreenshotResult (no data available case)
                  if (typeof screenshotDataUrl === 'object' && 'success' in screenshotDataUrl) {
                    const result = screenshotDataUrl as ZoneScreenshotResult;
                    if (!result.success) {
                      console.log(`Screenshot not available for ${tabSection.tabConfig.id}: ${result.message}`);
                      // Store the message as a placeholder
                      updateSectionScreenshot(tabSection.tabConfig.id, `NO_DATA:${result.message || 'Data not available'}`);
                    } else if (result.data) {
                      updateSectionScreenshot(tabSection.tabConfig.id, result.data);
                    }
                  } else {
                    updateSectionScreenshot(
                      tabSection.tabConfig.id,
                      screenshotDataUrl as string | string[]
                    );
                  }
                }

                // Clear all layers after screenshot capture (fallback)
                cancelWindTurbinesInBuffer(mapInstance);
                hoverCleanups.forEach((fn) => {
                  try {
                    fn();
                  } catch {}
                });
                const allLayers = [
                  "service-territories-fill",
                  "service-territories-outline",
                  "service-territories-labels",
                  "infra-distribution-1mi-line",
                  "infra-distribution-1mi-points",
                  "infra-distribution-1mi-fill",
                  "infra-distribution-1mi-line-labels",
                  "infra-distribution-1mi-point-labels",
                  "infra-distribution-1mi-polygon-labels",
                  "distribution-circle-1mi-line",
                  "infra-transmission-5mi-line",
                  "infra-transmission-5mi-labels",
                  "transmission-circle-5mi-line",
                  "infra-substations-5mi-circle",
                  "infra-substations-5mi-labels",
                  "substations-circle-5mi-line",
                  "substations-buffer",
                  "power-plants-circles",
                  "power-plants-labels",
                  "power-plants-circle-line",
                  "wind-turbines-in-buffer",
                  "existing-datacenters-circles",
                  "existing-datacenters-labels",
                  "existing-datacenters-circle-line",
                  "gas-pipelines-lines",
                  "gas-pipelines-labels",
                  "gas-pipelines-circle-line",
                  "waterbodies-fill",
                  "waterbodies-outline",
                  "waterbodies-labels",
                  "waterbodies-circle-line",
                  "fiber-optics-circles",
                  "fiber-optics-lines",
                  "fiber-optics-fill",
                  "fiber-optics-outline",
                  "fiber-optics-labels",
                  "federal-wetlands-fill",
          "land-cover-fill",
                  "state-wetlands-fill",
                  "fema-fill",
                  "te-species-buffer",
                  "te-species-fill",
                  "te-species-outline",
                  "archaeological-buffer",
                  "archaeological-fill",
                  "archaeological-outline",
                  "archaeological-points",
                  "conservation-buffer",
                  "conservation-fill",
                  "conservation-outline",
                  "conservation-points",
                  "soil-fill",
                  "soil-outline",
                  "soil-labels",
                  "financial-incentives-fill",
                  "financial-incentives-outline",
                  "protected-species-analysis-buffer",
                  "protected-species-analysis-fill",
                  "protected-species-analysis-outline",
                  "protected-species-analysis-labels",
                ];
                const allSources = [
                  "service-territories-source",
                  "infra-distribution-1mi",
                  "distribution-circle-1mi",
                  "infra-transmission-5mi",
                  "transmission-circle-5mi",
                  "infra-substations-5mi",
                  "substations-circle-5mi",
                  "substations-buffer-source",
                  "power-plants-source",
                  "power-plants-circle",
                  "wind-turbines-in-buffer",
                  "existing-datacenters-source",
                  "existing-datacenters-circle",
                  "gas-pipelines-source",
                  "gas-pipelines-circle",
                  "waterbodies-source",
                  "waterbodies-circle",
                  "fiber-optics-source",
                  "federal-wetlands-source",
                  "land-cover-source",
                  "state-wetlands-source",
                  "fema-source",
                  "te-species-source",
                  "archaeological-source",
                  "conservation-source",
                  "soil-source",
                  "financial-incentives-source",
                  "protected-species-analysis-source",
                  "protected-species-analysis-circle",
                ];

                // Remove all layers
                allLayers.forEach((layerId) => {
                  if (mapInstance.getLayer(layerId)) {
                    mapInstance.removeLayer(layerId);
                  }
                });

                // Remove all sources
                allSources.forEach((sourceId) => {
                  if (mapInstance.getSource(sourceId)) {
                    mapInstance.removeSource(sourceId);
                  }
                });

                // Fit map back to AOI after clearing layers
                fitMapToAOI(mapInstance, aoiFeatures);

                setTimeout(() => processNextTab(tabIndex + 1), 300);
              },
              environmentalData,
              /* showParcelOverlay */ shouldShowParcelOverlayForTab(
                tabSection.tabConfig?.id ?? tabSection.tabId
              ),
              undefined, // maxWaitMs
              speciesDataForScreenshot2 // speciesData
            );
          }, 3000); // 3 second fallback
        };

        // Start waiting for layers to load
        waitForLayersToLoad();
      } catch (error) {
        console.error(
          `❌ Error processing tab layers for ${tabSection.id}:`,
          error
        );
        // Continue to next tab even if processing fails
        setTimeout(() => processNextTab(tabIndex + 1), 300);
      }
    };

    // Add error handling to reset flag if something goes wrong
    const handleProcessingError = () => {
      console.error("❌ Phase 2 processing error - resetting flag");
      setPhase2Processing(false);
    };

    try {
      // Start processing from the first tab
      processNextTab(0);
    } catch (error) {
      handleProcessingError();
    }
  }, [currentPhase, phase2Processing]); // Only depend on phase changes, not on screenshots or reportSections

  // Async job screenshots are often stale / empty for BESS while the interactive map
  // uses live category-limited features. Re-capture the BESS Distribution Lines Map
  // image once from those same selected features so the report image matches the map.
  useEffect(() => {
    if (!includesBess) return;
    if (currentPhase !== "complete") return;
    if (bessMapImageRecapturedRef.current) return;
    if (!aoiFeatures?.length) return;

    const electricalInfraData = (reportSections["electrical"]?.data ||
      (reportData as any)?.sections?.electrical?.data ||
      (reportData as any)?.sections?.electrical) as any;
    const bessFc = electricalInfraData?.bess_distribution_1mi;
    if (!bessFc) return;

    const allFeatures = allBessDistributionFeatures(bessFc).filter(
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

      const sourceId = "infra-bess-distribution-1mi";
      const lineColor = BESS_DISTRIBUTION_LINE_COLOR;
      const filteredFc: GeoJSON.FeatureCollection = {
        type: "FeatureCollection",
        features: displayFeatures,
      };

      try {
        clearElectricalMapLayers(mapInstance);
        for (const layerSuffix of ["-line", "-fill", "-outline"] as const) {
          const layerId = `${sourceId}${layerSuffix}`;
          if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
        }
        if (mapInstance.getSource(sourceId)) mapInstance.removeSource(sourceId);

        mapInstance.addSource(sourceId, { type: "geojson", data: filteredFc });
        mapInstance.addLayer({
          id: `${sourceId}-line`,
          type: "line",
          source: sourceId,
          filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]],
          paint: { "line-color": lineColor, "line-width": 4.5, "line-opacity": 1 },
        });
        mapInstance.addLayer({
          id: `${sourceId}-fill`,
          type: "fill",
          source: sourceId,
          filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
          paint: { "fill-color": lineColor, "fill-opacity": 0.55 },
        });
        mapInstance.addLayer({
          id: `${sourceId}-outline`,
          type: "line",
          source: sourceId,
          filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
          paint: { "line-color": lineColor, "line-width": 2, "line-opacity": 0.9 },
        });

        const circleSourceId = "bess-distribution-circle-1mi";
        const circleLayerId = `${circleSourceId}-line`;
        if (mapInstance.getLayer(circleLayerId)) mapInstance.removeLayer(circleLayerId);
        if (mapInstance.getSource(circleSourceId)) mapInstance.removeSource(circleSourceId);
        mapInstance.addSource(circleSourceId, {
          type: "geojson",
          data: oneMileAoiBufferCollection(aoiFeatures),
        });
        mapInstance.addLayer({
          id: circleLayerId,
          type: "line",
          source: circleSourceId,
          paint: {
            "line-color": "#FFD700",
            "line-width": 2.5,
            "line-opacity": 0.8,
            "line-dasharray": [5, 5],
          },
        });

        const bounds = new mapboxgl.LngLatBounds();
        const bufferFeature = turf.buffer(
          turf.centroid(turf.featureCollection(aoiFeatures as any)),
          1,
          { units: "miles" },
        );
        if (bufferFeature?.geometry?.type === "Polygon") {
          bufferFeature.geometry.coordinates[0].forEach((coord: number[]) => {
            bounds.extend([coord[0], coord[1]]);
          });
        }
        mapInstance.fitBounds(bounds, {
          padding: { top: 200, bottom: 200, left: 100, right: 100 },
          animate: false,
        });

        mapInstance.once("idle", () => {
          if (cancelled) return;
          void captureVerifiedBessMapScreenshot(mapInstance, aoiFeatures).then((dataUrl) => {
            if (cancelled) return;
            if (!dataUrl) {
              bessMapImageRecapturedRef.current = false;
              return;
            }
            captureFinished = true;
            updateSectionScreenshot(BESS_DISTRIBUTION_TAB_ID, dataUrl);
            console.info(
              "[ReportLayout] Recaptured BESS Distribution Lines Map from selected features",
              { featureCount: displayFeatures.length },
            );
          });
        });
      } catch (err) {
        console.error("[ReportLayout] Failed to recapture BESS map image", err);
        bessMapImageRecapturedRef.current = false;
      }
    };

    let captureFinished = false;
    runCapture(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (!captureFinished) {
        bessMapImageRecapturedRef.current = false;
      }
    };
  }, [
    includesBess,
    currentPhase,
    aoiFeatures,
    reportSections,
    reportData,
    updateSectionScreenshot,
  ]);

  // Track previous projectNo to detect actual project changes (not just prop updates)
  const prevProjectNoRef = useRef<string | null>(null);
  
  // Initialize report metadata when component mounts or props change
  useEffect(() => {
    const prevProjectNo = prevProjectNoRef.current;
    const storeProjectNo =
      useReportStore.getState().reportData.metadata.projectNo;

    // Detect project change both across prop updates and across separate mounts
    const isProjectChangeFromRef =
      prevProjectNo !== null && prevProjectNo !== projectNo;
    if (isProjectChangeFromRef || prevProjectNo === null) {
      bessMapImageRecapturedRef.current = false;
    }
    const isProjectChangeFromStore =
      prevProjectNo === null &&
      !!storeProjectNo &&
      storeProjectNo !== projectNo;

    const isProjectChange = isProjectChangeFromRef || isProjectChangeFromStore;
    prevProjectNoRef.current = projectNo;

    // When changing projects, clear any stale in-memory data so new
    // screenshots are captured for the newly selected project.
    // Skip clearing when reportData is pre-loaded (from async job) - it already has correct screenshots
    if (isProjectChange && !reportData) {
      useReportStore.setState((state) => ({
        reportData: {
          ...state.reportData,
          screenshots: {},
          sections: {},
        },
      }));
    }

    setReportMetadata({
      projectNo,
      projectName,
      projectType,
      locationName: getLocationDisplayString,
    });

    // Clear processing sections when report metadata changes
    setProcessingSections(new Set());

    // When reportData is pre-loaded (async job), ensure screenshots are in store (reinforce sync, guard against races)
    const preloadedScreenshots = reportData?.screenshots;
    if (preloadedScreenshots && Object.keys(preloadedScreenshots).length > 0) {
      setReportData({ screenshots: preloadedScreenshots });
    } else if (!reportData) {
      hydrateScreenshots();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectNo, projectName, projectType, reportData]); // reportData: skip hydrate when pre-loaded

  // Handle project name changes
  const handleProjectNameChange = (name: string) => {
    analyticsService.trackEvent("report_project_name_changed", {
      project_id: projectNo,
      old_name: projectName,
      new_name: name,
    });
    onProjectNameChange(name);
  };

  // Handle download button click - open modal instead of direct download
  const handleDownloadClick = () => {
    setIsDownloadModalOpen(true);
  };

  // Handle KML export button click
  const handleKMLExportClick = () => {
    setIsKMLExportModalOpen(true);
  };

  // Handle regenerate button click - clear cache and reload page
  const handleRegenerateClick = async () => {
    try {
      // Clear all cached screenshots for this project
      await idbClearProject(projectNo);
      
      // Also clear in-memory screenshots
      useReportStore.setState((state) => ({
        reportData: {
          ...state.reportData,
          screenshots: {}
        }
      }));

      // Clean up any expired screenshots from other projects
      const deletedCount = await idbCleanupExpiredScreenshots();
      console.log(`Cleaned up ${deletedCount} expired screenshots`);

      // Reload the page to force fresh data generation
      window.location.reload();
    } catch (error) {
      console.error('Error clearing cache:', error);
      // Still reload even if cache clear fails
      window.location.reload();
    }
  };

  const buildReportFilename = (format: "pdf" | "docx") => {
    const safeProjectName = (projectName || "project")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    const safeProjectType = (projectType || "report")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return `${safeProjectName}_${safeProjectType}_EPSA_report.${format}`;
  };

  // Handle report generation from modal
  const handleReportGeneration = async (
    selectedSections: string[],
    format: "pdf" | "docx",
    companyLogo?: string,
    companyLogoName?: string
  ) => {
    setIsDownloadModalOpen(false);
    setIsGeneratingReport(true);

    // Async export flow when jobId is present (report loaded from async job)
    if (jobId) {
      try {
        const { api } = await import("@/lib/api");
        const { toast } = await import("sonner");
        toast.loading(`Generating ${format.toUpperCase()}...`, { id: "export" });
        const { data } = await api.post("/reports/export", { job_id: jobId, format });
        const exportJobId = data?.export_job_id;
        if (!exportJobId) throw new Error("No export job ID");
        const url = `${(await import("@/lib/api")).API_BASE_URL}/reports/export/${exportJobId}/status/stream`;
        const { auth } = await import("@/lib/firebase");
        const token = await auth.currentUser?.getIdToken();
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
                const filename = buildReportFilename(format);
                const { data: dl } = await api.get<{ download_url: string }>(`/reports/jobs/${jobId}/download`, {
                  params: { format, filename },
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
      return;
    }

    try {
      // Get PV system data for project capacity
      const sections = useReportStore.getState().reportData.sections;
      const sectionData = sections["system_design_equipment"];
      const pvSystemData = sectionData?.data as PVSystemData;

      const request: ReportGenerationRequest = {
        projectNo,
        projectName,
        projectType,
        projectComponents,
        locationName: getLocationDisplayString,
        selectedSections,
        format,
        aoiFeatures: aoiFeatures || [],
        // Add store data
        sections: useReportStore.getState().reportData.sections,
        screenshots: useReportStore.getState().reportData.screenshots,
        // Add project capacity if available
        ...(pvSystemData && {
          projectCapacity: {
            mwp: pvSystemData.dc_capacity_mw,
            mwac: pvSystemData.ac_capacity_mw,
          },
        }),
        // Add company logo data if provided
        ...(companyLogo && { companyLogo }),
        ...(companyLogoName && { companyLogoName }),
      };

      // Track report generation funnel
      const userEmail = auth.currentUser?.email;
      if (userEmail) {
        analyticsService.trackReportGeneratedFunnel(
          projectNo,
          typeFields,
          userEmail,
          format,
          selectedSections.length
        );
      }

      const response = await generateReport(request);
      
      // Track report download funnel
      if (userEmail) {
        analyticsService.trackReportDownloadedFunnel(
          projectNo,
          typeFields,
          userEmail,
          format
        );
      }
      
      downloadReport(response.blob, buildReportFilename(format));
    } catch (error: any) {
      console.error("Error generating report:", error);
      
      // Check if payment is required
      if (error?.paymentRequired) {
        const paymentDetails = error?.paymentDetails;
        
        if (paymentDetails?.requires_credits) {
          // Show credit top-up modal for Premium/Enterprise users
          setCurrentCredits(paymentDetails?.credits_available || 0);
          setShowCreditTopUpModal(true);
        } else if (paymentDetails?.requires_payment) {
          // Show report payment modal for Basic plan users
          setShowReportPaymentModal(true);
        } else {
          // Generic payment required
          setShowReportPaymentModal(true);
        }
      }
    } finally {
      setIsGeneratingReport(false);
    }
  };

  // Handle email sharing from modal
  const handleEmailSharing = async (
    selectedSections: string[],
    format: "pdf" | "docx",
    emails: string[],
    message: string,
    companyLogo?: string,
    companyLogoName?: string
  ) => {
    setIsDownloadModalOpen(false);
    setIsGeneratingReport(true);

    try {
      // Get PV system data for project capacity
      const sections = useReportStore.getState().reportData.sections;
      const sectionData = sections["system_design_equipment"];
      const pvSystemData = sectionData?.data as PVSystemData;

      const request: ReportGenerationRequest = {
        projectNo,
        projectName,
        projectType,
        projectComponents,
        locationName: getLocationDisplayString,
        selectedSections,
        format,
        aoiFeatures: aoiFeatures || [],
        // Add store data
        sections: useReportStore.getState().reportData.sections,
        screenshots: useReportStore.getState().reportData.screenshots,
        // Add project capacity if available
        ...(pvSystemData && {
          projectCapacity: {
            mwp: pvSystemData.dc_capacity_mw,
            mwac: pvSystemData.ac_capacity_mw,
          },
        }),
        // Add email sharing data
        shareEmails: emails.length > 0 ? emails : undefined,
        shareMessage: message.trim() || undefined,
        // Add company logo data if provided in share flow
        ...(companyLogo && { companyLogo }),
        ...(companyLogoName && { companyLogoName }),
      };

      const response = await generateReport(request);

      // Show success message
      if (response.emails_sent) {
        // Track successful email sharing
        analyticsService.trackEvent("report_email_sharing_completed", {
          project_id: projectNo,
          project_type: projectType,
          section_count: selectedSections.length,
          recipient_count: emails.length,
          emails_sent: response.emails_sent,
        });
        console.log("Report generated and emails sent successfully");
      }

      // Also download the report for the user
      downloadReport(response.blob, buildReportFilename(format));
    } catch (error: any) {
      // Check if payment is required
      if (error?.paymentRequired) {
        const paymentDetails = error?.paymentDetails;
        
        if (paymentDetails?.requires_credits) {
          // Show credit top-up modal for Premium/Enterprise users
          setCurrentCredits(paymentDetails?.credits_available || 0);
          setShowCreditTopUpModal(true);
        } else if (paymentDetails?.requires_payment) {
          // Show report payment modal for Basic plan users
          setShowReportPaymentModal(true);
        } else {
          // Generic payment required
          setShowReportPaymentModal(true);
        }
        return; // Don't track as error if it's just payment required
      }
      
      // Track email sharing error
      analyticsService.trackError(
        "report_email_sharing_failed",
        error instanceof Error ? error.message : "Unknown error",
        {
          project_id: projectNo,
          project_type: projectType,
          section_count: selectedSections.length,
          recipient_count: emails.length,
        }
      );
      console.error("Error generating and sharing report:", error);
    } finally {
      setIsGeneratingReport(false);
    }
  };

  // Memoize the map component to prevent unnecessary re-renders
  const mapComponent = useMemo(
    () => <MapComponent ref={mapRef} projectId={projectNo} />,
    [projectNo]
  );

  // Calculate progress for overlay
  const phase1Progress = {
    completed: executionPlan.simpleAndChartSections.filter(
      (section) =>
        (includesBess || section.id !== "battery_sizing") &&
        !isScreenshotExcluded(section.id) &&
        !isScreenshotExcluded(section.tabId) &&
        screenshots[section.id]
    ).length,
    total: executionPlan.simpleAndChartSections.filter(
      (section) =>
        (includesBess || section.id !== "battery_sizing") &&
        !isScreenshotExcluded(section.id) &&
        !isScreenshotExcluded(section.tabId)
    ).length,
    processing: processingSections,
    queueLength: phase1Queue.length,
    currentSection: currentProcessingSection,
  };

  const phase2Progress = {
    completed: executionPlan.tabbedScreenshotSections.filter(
      (section) =>
        !isScreenshotExcluded(section.id) &&
        !isScreenshotExcluded(section.tabConfig?.id) &&
        !isDistributionTabExcludedForProject(section.tabConfig?.id) &&
        !isDistributionTabExcludedForProject(section.id) &&
        (screenshots[section.id] || screenshots[section.tabConfig?.id || ""])
    ).length,
    total: executionPlan.tabbedScreenshotSections.filter(
      (section) =>
        !isScreenshotExcluded(section.id) &&
        !isScreenshotExcluded(section.tabConfig?.id) &&
        !isDistributionTabExcludedForProject(section.tabConfig?.id) &&
        !isDistributionTabExcludedForProject(section.id)
    ).length,
    currentTab: phase2CurrentTab,
  };

  // Hide overlay if no screenshots are being captured, unless there's a global error
  const shouldShowOverlay =
    showScreenshotOverlay &&
    (phase1Progress.total > 0 || phase2Progress.total > 0 || !!error);

  // Handle overlay close
  const handleOverlayClose = () => {
    setShowScreenshotOverlay(false);
  };

  // Overlay retry and contact handlers (for global error)
  const handleOverlayRetry = () => {
    // Simple approach: reload to re-initiate the stream cleanly
    window.location.reload();
  };

  return (
    <div className="h-screen flex flex-col">
      <TopBar
        projectName={projectName}
        projectType={projectType}
        projectComponents={projectComponents}
        locationName={getLocationDisplayString}
        onBack={onBack}
        onDownload={handleDownloadClick}
        onKMLExport={handleKMLExportClick}
        onProjectNameChange={handleProjectNameChange}
        onRegenerate={handleRegenerateClick}
        isSaving={isSavingProjectName}
        isGenerating={isLoading || isGenerating || isGeneratingReport || isJobReportLoading}
        progress={progress}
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
            <ReportSectionDetails
              activeSection={activeSection}
              sectionData={currentSectionData}
              error={reportJobError || error}
              isLoading={isLoading || isJobReportLoading || isSectionLoading || (!!jobId && !currentSectionData)}
              sections={sectionsWithData}
              projectType={projectType}
              projectComponents={projectComponents}
            />
          </div>

          <Separator orientation="vertical" />

          {/* Right side - Map View */}
          <div className="w-[60%] overflow-hidden">{mapComponent}</div>
        </main>
      </div>

      {/* Download Modal */}
      <DownloadModal
        isOpen={isDownloadModalOpen}
        onClose={() => setIsDownloadModalOpen(false)}
        onDownload={handleReportGeneration}
        onShareEmail={handleEmailSharing}
        onRegenerate={handleRegenerateClick}
        sections={sectionsWithData}
        reportSections={reportSections}
        isGenerating={isGeneratingReport}
      />

      {/* KML Export Modal */}
      <KMLExportModal
        isOpen={isKMLExportModalOpen}
        onClose={() => setIsKMLExportModalOpen(false)}
        sections={reportSections}
        projectName={projectName}
        aoiFeatures={aoiFeatures}
        projectType={projectType}
      />

      {/* Payment Modals */}
      {organizationId && (
        <>
          <ReportPaymentModal
            open={showReportPaymentModal}
            onOpenChange={setShowReportPaymentModal}
            organizationId={organizationId}
            reportId={projectNo}
            projectName={projectName}
            onPaymentSuccess={() => {
              setShowReportPaymentModal(false);
              // Payment successful - user will be redirected to checkout success page
              // Report generation will be retried after payment verification
            }}
          />
          <CreditTopUpModal
            open={showCreditTopUpModal}
            onOpenChange={setShowCreditTopUpModal}
            organizationId={organizationId}
            currentCredits={currentCredits}
            onTopUpSuccess={() => {
              setShowCreditTopUpModal(false);
              // Top-up successful - user will be redirected to checkout success page
              // Report generation will be retried after payment verification
            }}
          />
        </>
      )}

      {/* Screenshot Capture Overlay */}
      <ScreenshotCaptureOverlay
        isVisible={shouldShowOverlay}
        currentPhase={currentPhase}
        phase1Progress={phase1Progress}
        phase2Progress={phase2Progress}
        errorMessage={error || null}
        onRetry={error ? handleOverlayRetry : undefined}
        onClose={handleOverlayClose}
      />
    </div>
  );
}

// Main export component that wraps with TabProvider
export function ReportLayout(props: ReportLayoutProps) {
  return (
    <TabProvider>
      <ReportLayoutInner {...props} />
    </TabProvider>
  );
}
