import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent } from '../ui/tabs';
import { Checkbox } from '../ui/checkbox';
import { Label } from '../ui/label';
import { X, ArrowLeft, ArrowRight, Check, Loader2, FileText, Download, Info, Clock, Lock, AlertTriangle, RotateCcw } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import React from 'react';
import { toast } from 'sonner';
import {
  removeAllConstraintLayers,
  removeLayersUsingSource,
  setConstraintMapLayersVisible,
} from './constraintMapTeardown';
import { analyticsService } from '@/services/analytics';
import { api } from '@/lib/api';
import { getAOIFeatures } from '@/utils/fileUploadHandler';
import { idbDeleteScreenshot, idbClearProject } from '../report/utils/idbScreenshotCache';
import { useReportStore } from '@/stores/reportStore';
import { ReportSectionSelectionModal } from '../report/ReportSectionSelectionModal';
import { ReportPaymentModal } from '@/components/ReportPaymentModal';
import { CreditTopUpModal } from '@/components/CreditTopUpModal';
import { MapEmbeddedCheckoutPanel, type EmbeddedPaymentMode } from '@/components/payments/MapEmbeddedCheckoutPanel';
import {
  useReportJobStatus,
  cancelReportJob,
  retryReportJob,
  isViewableStatus,
  REPORT_STAGE_LABELS,
} from '@/hooks/useReportJobStatus';
import { getStoredFcmFingerprint } from '@/lib/fcmRegistrationFingerprint';
import { syncFcmTokenWhenPermissionGranted } from '@/lib/pushNotifications';
import {
  isReportJobPushOriginForThisTab,
  registerReportJobPushOrigin,
  reassertReportJobPushOriginInServiceWorker,
  unregisterReportJobPushOrigin,
} from '@/lib/reportJobPushOrigin';
import { flashReportReadyTitleForOriginator } from '@/lib/reportReadyTabTitle';
import { useUser } from '@/contexts/UserContext';
import { AnimatePresence, motion } from 'framer-motion';
import { getFirestore, doc, getDoc } from 'firebase/firestore';
import * as turf from '@turf/turf';
import { ConstraintMapLegend, type ConstraintLegendItem } from './ConstraintMapLegend';
import { CONSTRAINT_MAP_LEGEND } from './constraintMapLegendItems';
import { kmzFilename } from '@/utils/kmzExport';
import { hasProjectType, type ProjectType } from '@/constants/projectTypes';
import { useGuardedAction } from '@/hooks/useGuardedAction';

declare global {
  interface Window {
    mapInstance: mapboxgl.Map;
  }
}

// Add interface for constraint data
interface ConstraintData {
  areasAcres: {
    boundary: number;
    boundarySetback: number;
    buildable: number;
    exclusion: number;
    floodlands: number;
    waterBodies?: number;
    buildings: number;
    roads: number;
    transmission?: number;
    drawnExclusion?: number;
    wetlands: number;
    localWetlands?: number;
    federalWetlands?: number;
    treeCanopy?: number;
  };
  generatedAt: string;
}

// Add interface for constraint selections
interface ConstraintSelections {
  localWetlands: boolean;
  federalWetlands: boolean;
  floodlands: boolean;
  waterBodies: boolean;
  buildings: boolean;
  roads: boolean;
  transmission: boolean;
  boundary: boolean;
  treeCanopy: boolean;
}

interface Step {
  id: string;
  label: string;
}

interface GeneratedReportPanelProps {
  projectId: string;
  projectType?: 'solar' | 'bess' | 'datacenter';
  /** Hybrid projects: the other technologies; their workflow steps run too. */
  projectComponents?: ProjectType[];
  projectName?: string;
  open: boolean;
  onClose: () => void;
  floodlandSetback: string;
  setFloodlandSetback: (v: string) => void;
  transmissionSetback: string;
  setTransmissionSetback: (v: string) => void;
  boundarySetback: string;
  setBoundarySetback: (v: string) => void;
  buildingSetback: string;
  setBuildingSetback: (v: string) => void;
  roadSetback: string;
  setRoadSetback: (v: string) => void;
  currentStep: string;
  setCurrentStep: (v: string) => void;
  loadingStep: string | null;
  handleNext: () => void;
  handleBack: () => void;
  steps: Step[];
}

// Debug configuration for large area processing
const DEBUG_CONFIG = {
  enableDebugLogging: import.meta.env.DEV, // Enable in development
  largeAreaThreshold: 50, // Number of features that constitutes a "large area"
  veryLargeAreaThreshold: 10000, // Number of result features that constitutes "very large"
  maxTimeoutMinutes: 10, // Maximum timeout in minutes
  progressTimeoutMinutes: 5, // Timeout if no progress for this many minutes
  memoryWarningThreshold: 5000, // Warn about memory usage at this many features
};

const debugLog = (message: string, data?: any) => {
  if (DEBUG_CONFIG.enableDebugLogging) {
    console.log(`[ConstraintMap Debug] ${message}`, data || '');
  }
};

// Centralized default configuration
const DEFAULT_CONSTRAINT_SELECTIONS: ConstraintSelections = {
  localWetlands: false,
  federalWetlands: true,
  floodlands: true,
  waterBodies: true,
  buildings: true,
  roads: true,
  transmission: true,
  boundary: true,
  treeCanopy: true,
};

const DEFAULT_SETBACKS = {
  federalWetlands: '50',
  localWetlands: '50',
  floodlands: '50',
  waterBodies: '50',
  treeCanopy: '10',
  buildings: '100',
  roads: '25',
  transmission: '100',
  boundary: '50',
};

const toFeet = (value: string | undefined, fallback: string): number => {
  const parsed = parseFloat(value || '');
  const fallbackParsed = parseFloat(fallback);
  return Number.isFinite(parsed) ? parsed : fallbackParsed;
};

// Local storage keys
const LS_KEYS = {
  selections: 'epsa.constraintSelections',
  setbacks: 'epsa.constraintSetbacks',
};

const BESS_LS = {
  selections: 'epsa.bessSelections',
  defaults: 'epsa.bessDefaults',
};

// Safe number/format helpers to avoid calling toFixed on undefined/null
const safeNumber = (value: number | null | undefined): number => {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

const safeFixed = (value: number | null | undefined, digits = 2): string => {
  return safeNumber(value).toFixed(digits);
};

const safePercentFixed = (
  numerator: number | null | undefined,
  denominator: number | null | undefined,
  digits = 2
): string => {
  const num = safeNumber(numerator);
  const den = safeNumber(denominator);
  if (den <= 0) return (0).toFixed(digits);
  return ((num / den) * 100).toFixed(digits);
};

const GeneratedReportPanel: React.FC<GeneratedReportPanelProps> = ({
  projectId,
  projectType = 'solar',
  projectComponents,
  projectName,
  open,
  onClose,
  floodlandSetback,
  setFloodlandSetback,
  transmissionSetback,
  setTransmissionSetback,
  boundarySetback,
  setBoundarySetback,
  buildingSetback,
  setBuildingSetback,
  roadSetback,
  setRoadSetback,
  currentStep,
  setCurrentStep,
  loadingStep,
  handleNext,
  handleBack,
  steps,
}) => {
  // A hybrid project includes several technologies (see constants/projectTypes).
  const typeFields = { projectType, projectComponents };
  const includesSolar = hasProjectType(typeFields, 'solar');
  const includesBess = hasProjectType(typeFields, 'bess');
  const includesDatacenter = hasProjectType(typeFields, 'datacenter');

  const [isGeneratingConstraints, setIsGeneratingConstraints] = React.useState(false);
  const [constraintData, setConstraintData] = React.useState<ConstraintData | null>(null);
  const [, setActiveConstraintTab] = React.useState('setbacks');
  const [aoiFeaturesChecksum, setAoiFeaturesChecksum] = React.useState<string>('');
  const [hasAOIFeatures, setHasAOIFeatures] = React.useState<boolean | null>(null); // null = loading, false = no AOI, true = has AOI
  const [generationProgress, setGenerationProgress] = React.useState<{
    progress: number;
    step: string;
    message: string;
  }>({ progress: 0, step: '', message: '' });
  
  // New state for constraint selections
  const [constraintSelections, setConstraintSelections] = React.useState<ConstraintSelections>(DEFAULT_CONSTRAINT_SELECTIONS);
  
  // New state for separate wetland setbacks
  const [localWetlandSetback, setLocalWetlandSetback] = React.useState(DEFAULT_SETBACKS.localWetlands);
  const [federalWetlandSetback, setFederalWetlandSetback] = React.useState(DEFAULT_SETBACKS.federalWetlands);
  const [waterBodySetback, setWaterBodySetback] = React.useState(DEFAULT_SETBACKS.waterBodies);
  const [treeCanopySetback, setTreeCanopySetback] = React.useState(DEFAULT_SETBACKS.treeCanopy);
  const [treeCanopyThreshold, setTreeCanopyThreshold] = React.useState<string>('20');
  
  // State for individual constraint processing
  const [constraintStatuses, setConstraintStatuses] = React.useState<{[key: string]: 'pending' | 'processing' | 'completed' | 'failed'}>({});
  const [completedConstraints, setCompletedConstraints] = React.useState<{[key: string]: any}>({});
  const [showStatusPanel, setShowStatusPanel] = React.useState(false);
  
  // State for energy yield data
  const [tentativeEnergyCapacity, setTentativeEnergyCapacity] = React.useState<any | null>(null);
  const [isCalculatingEnergyYield, setIsCalculatingEnergyYield] = React.useState(false);
  // State to control visibility of input panel
  const [showInputPanel, setShowInputPanel] = React.useState(true);
  const [showBessInputPanel, setShowBessInputPanel] = React.useState(true);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  
  // State for buildable area validation
  const [buildableAreaWarning, setBuildableAreaWarning] = React.useState<string | null>(null);
  const [isExportingKML, setIsExportingKML] = React.useState(false);
  const [showSectionModal, setShowSectionModal] = React.useState(false);
  const [reportJobs, setReportJobs] = React.useState<
    Array<{
      id: string;
      status: string;
      created_at: string | null;
      completed_at: string | null;
      has_pdf: boolean;
      has_docx: boolean;
      report_name: string | null;
      error_message?: string | null;
      can_retry?: boolean;
    }>
  >([]);
  const [reportJobsLoading, setReportJobsLoading] = React.useState(false);
  const [jobActionBusy, setJobActionBusy] = React.useState<string | null>(null);
  const [downloadingExport, setDownloadingExport] = React.useState<string | null>(null);
  const [pendingJobId, setPendingJobId] = React.useState<string | null>(null);
  const [isSubmittingJob, setIsSubmittingJob] = React.useState(false);
  const [lastRequestedSections, setLastRequestedSections] = React.useState<string[]>([]);
  const [lastRequestedReportName, setLastRequestedReportName] = React.useState('');
  const lastRequestedSectionsRef = React.useRef<string[]>([]);
  const lastRequestedReportNameRef = React.useRef('');
  React.useEffect(() => {
    lastRequestedSectionsRef.current = lastRequestedSections;
  }, [lastRequestedSections]);
  React.useEffect(() => {
    lastRequestedReportNameRef.current = lastRequestedReportName;
  }, [lastRequestedReportName]);
  const {
    status: jobStatus,
    error: jobStatusError,
    statusHint: jobStatusHint,
    staleAbandoned: jobStaleAbandoned,
    showLongWaitTip: jobShowLongWaitTip,
    preStreamHint: jobPreStreamHint,
  } = useReportJobStatus(pendingJobId);

  const reportJobBlocking =
    isSubmittingJob || (!!pendingJobId && !jobStaleAbandoned);

  React.useEffect(() => {
    reassertReportJobPushOriginInServiceWorker(pendingJobId);
  }, [pendingJobId]);

  const staleJobNoticeShownRef = React.useRef(false);
  const constraintStreamAbortRef = React.useRef<AbortController | null>(null);
  const constraintStreamClosedRef = React.useRef(false);

  React.useEffect(() => {
    return () => {
      constraintStreamClosedRef.current = true;
      constraintStreamAbortRef.current?.abort();
      constraintStreamAbortRef.current = null;
      setIsGeneratingConstraints(false);
      setShowStatusPanel(false);
    };
  }, []);

  React.useEffect(() => {
    if (!open) {
      constraintStreamAbortRef.current?.abort();
    } else {
      constraintStreamClosedRef.current = false;
    }
  }, [open]);
  React.useEffect(() => {
    if (!pendingJobId) {
      staleJobNoticeShownRef.current = false;
      return;
    }
    if (!jobStaleAbandoned || staleJobNoticeShownRef.current) return;
    staleJobNoticeShownRef.current = true;
    toast.info(
      'Live updates stopped: this report has been active over 3 hours and may have stalled. You can start a new report.'
    );
    unregisterReportJobPushOrigin(pendingJobId);
    setPendingJobId(null);
  }, [jobStaleAbandoned, pendingJobId]);
  const isPaymentRequired = React.useRef<boolean>(false);
  const [showReportPaymentModal, setShowReportPaymentModal] = React.useState(false);
  const [showCreditTopUpModal, setShowCreditTopUpModal] = React.useState(false);
  const [showEmbeddedCheckout, setShowEmbeddedCheckout] = React.useState(false);
  const [embeddedMode, setEmbeddedMode] = React.useState<EmbeddedPaymentMode>('report');
  const [embeddedCreditCount, setEmbeddedCreditCount] = React.useState<number>(0);
  const [currentCredits, setCurrentCredits] = React.useState(0);
  const [buildableGeojson, setBuildableGeojson] = React.useState<any | null>(null);
  const [isGeneratingBessLayout, setIsGeneratingBessLayout] = React.useState(false);
  // AOI boundary union for placement constraints
  const [aoiBoundaryUnion, setAoiBoundaryUnion] = React.useState<any | null>(null);
  const aoiBoundaryUnionRef = React.useRef<any | null>(null);
  React.useEffect(() => { aoiBoundaryUnionRef.current = aoiBoundaryUnion; }, [aoiBoundaryUnion]);
  // Live validity and toast gating
  const [isLayoutOutsideAOI, setIsLayoutOutsideAOI] = React.useState<boolean>(false);
  const outsideToastShownRef = React.useRef<boolean>(false);
  // Report store: allow clearing stale battery_sizing screenshot in-memory
  const removeSectionScreenshot = useReportStore((s) => s.removeSectionScreenshot);
  const [bessRows, setBessRows] = React.useState<string>('');
  const [bessCols, setBessCols] = React.useState<string>('');
  const [bessManufacturer, setBessManufacturer] = React.useState<string>('');
  const [bessModel, setBessModel] = React.useState<string>('');
  const [bessConfiguration, setBessConfiguration] = React.useState<string>('');
  const [manufacturerOptions, setManufacturerOptions] = React.useState<string[]>([]);
  const [modelOptions, setModelOptions] = React.useState<string[]>([]);
  const [configurationOptions, setConfigurationOptions] = React.useState<string[]>([]);
  const [batteryToRoadEdgeFt, setBatteryToRoadEdgeFt] = React.useState<string>('15');
  const [roadToFenceFt, setRoadToFenceFt] = React.useState<string>('10');
  const [internalRoadWidthFt, setInternalRoadWidthFt] = React.useState<string>('16');
  const [mainAccessRoadWidthFt, setMainAccessRoadWidthFt] = React.useState<string>('20');
  const [hasBessLayout, setHasBessLayout] = React.useState(false);
  const [energyRequirementMW, setEnergyRequirementMW] = React.useState<string>('');
  const [energyBufferPct, setEnergyBufferPct] = React.useState<string>('20');
  const [energyPerContainerMWh, setEnergyPerContainerMWh] = React.useState<number | null>(null);
  const [roundTripEfficiencyPct, setRoundTripEfficiencyPct] = React.useState<number | null>(null);
  const [unitWidthMm, setUnitWidthMm] = React.useState<number | null>(null);
  const [unitDepthMm, setUnitDepthMm] = React.useState<number | null>(null);
  const [unitHeightMm, setUnitHeightMm] = React.useState<number | null>(null);
  // New BESS layout options
  const [includeAuxiliaryEquipment, setIncludeAuxiliaryEquipment] = React.useState<boolean>(false);
  const [containerSideToSideFt, setContainerSideToSideFt] = React.useState<string>('10');
  const [containerRearToRearFt, setContainerRearToRearFt] = React.useState<string>('6');
  // User edit mode for moving/rotating the generated layout (UI-only toggle for now)
  const [isEditingLayout, setIsEditingLayout] = React.useState<boolean>(false);
  // Keep a local copy of the current layout for centroid/edits
  const [bessLayoutGeojson, setBessLayoutGeojson] = React.useState<any | null>(null);
  const [isDraggingLayout, setIsDraggingLayout] = React.useState<boolean>(false);
  const dragLastLngLatRef = React.useRef<{ lng: number; lat: number } | null>(null);
  const dragStartLayoutRef = React.useRef<any | null>(null);
  const dragAccumRef = React.useRef<{ dlon: number; dlat: number }>({ dlon: 0, dlat: 0 });
  // Rotation state
  const [isRotatingLayout, setIsRotatingLayout] = React.useState<boolean>(false);
  const rotateStartAngleRef = React.useRef<number>(0);
  const rotateBaseLayoutRef = React.useRef<any | null>(null);
  const pivotRef = React.useRef<[number, number] | null>(null);
  const rotateHandleAnchorRef = React.useRef<[number, number] | null>(null);
  // Live preview layout during interactions (avoid React re-render on each frame)
  const previewLayoutRef = React.useRef<any | null>(null);

  // Prevent duplicate concurrent datapull requests
  const isEquipFetchInFlightRef = React.useRef<boolean>(false);

  const fetchBessData = React.useCallback(async (filters: {
    manufacturer?: string;
    model_name?: string;
    configuration?: string;
    search?: string;
    limit_per_list?: number;
  }) => {
    // Coalesce concurrent triggers
    if (isEquipFetchInFlightRef.current) return;
    isEquipFetchInFlightRef.current = true;
    try {
      const baseUrl = import.meta.env.VITE_API_BASE_URL;
      const { auth } = await import('@/lib/firebase');
      const token = await auth.currentUser?.getIdToken();
      const response = await fetch(`${baseUrl}/bess/equipment/datapull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          ...filters,
          limit_per_list: 200,
        }),
      });
      if (!response.ok) {
        const txt = await response.text();
        throw new Error(`BESS equipment datapull failed: ${response.status} ${txt}`);
      }
      const data = await response.json();
      if (Array.isArray(data.manufacturers)) setManufacturerOptions(data.manufacturers);
      if (Array.isArray(data.models)) setModelOptions(data.models);
      if (Array.isArray(data.configurations)) setConfigurationOptions(data.configurations);
      if (data.spec && typeof data.spec.energy_per_bess_container_kwh === 'number') {
        setEnergyPerContainerMWh(data.spec.energy_per_bess_container_kwh / 1000);
      } else if (filters.configuration) {
        // If a configuration is chosen but spec is missing, clear to avoid stale value
        setEnergyPerContainerMWh(null);
      }
      if (data.spec && typeof data.spec.round_trip_efficiency_pct === 'number') {
        setRoundTripEfficiencyPct(data.spec.round_trip_efficiency_pct);
      } else if (filters.configuration) {
        setRoundTripEfficiencyPct(null);
      }
      if (data.spec && typeof data.spec.width_mm === 'number') {
        setUnitWidthMm(data.spec.width_mm);
      } else if (filters.configuration) {
        setUnitWidthMm(null);
      }
      if (data.spec && typeof data.spec.depth_mm === 'number') {
        setUnitDepthMm(data.spec.depth_mm);
      } else if (filters.configuration) {
        setUnitDepthMm(null);
      }
      if (data.spec && typeof data.spec.height_mm === 'number') {
        setUnitHeightMm(data.spec.height_mm);
      } else if (filters.configuration) {
        setUnitHeightMm(null);
      }
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error ? e.message : 'Failed to fetch BESS equipment data');
    } finally {
      isEquipFetchInFlightRef.current = false;
    }
  }, []);

  // Initial load: fetch manufacturers
  React.useEffect(() => {
    if (includesBess) {
      fetchBessData({});
    }
  }, [fetchBessData, includesBess]);

  // Load BESS selections/defaults from localStorage
  React.useEffect(() => {
    try {
      const rawSel = localStorage.getItem(BESS_LS.selections);
      if (rawSel) {
        const sel = JSON.parse(rawSel);
        if (sel) {
          if (typeof sel.bessManufacturer === 'string') setBessManufacturer(sel.bessManufacturer);
          if (typeof sel.bessModel === 'string') setBessModel(sel.bessModel);
          if (typeof sel.bessConfiguration === 'string') setBessConfiguration(sel.bessConfiguration);
          if (typeof sel.roadToFenceFt === 'string') setRoadToFenceFt(sel.roadToFenceFt);
          if (typeof sel.batteryToRoadEdgeFt === 'string') setBatteryToRoadEdgeFt(sel.batteryToRoadEdgeFt);
          if (typeof sel.internalRoadWidthFt === 'string') setInternalRoadWidthFt(sel.internalRoadWidthFt);
          if (typeof sel.mainAccessRoadWidthFt === 'string') setMainAccessRoadWidthFt(sel.mainAccessRoadWidthFt);
          if (typeof sel.bessRows === 'string') setBessRows(sel.bessRows);
          if (typeof sel.bessCols === 'string') setBessCols(sel.bessCols);
          if (typeof sel.energyRequirementMW === 'string') setEnergyRequirementMW(sel.energyRequirementMW);
          if (typeof sel.energyBufferPct === 'string') setEnergyBufferPct(sel.energyBufferPct);
          if (typeof sel.roundTripEfficiencyPct === 'number') setRoundTripEfficiencyPct(sel.roundTripEfficiencyPct);
          if (typeof sel.energyPerContainerMWh === 'number') setEnergyPerContainerMWh(sel.energyPerContainerMWh);
          if (typeof sel.includeAuxiliaryEquipment === 'boolean') setIncludeAuxiliaryEquipment(sel.includeAuxiliaryEquipment);
        }
      } else {
        const rawDef = localStorage.getItem(BESS_LS.defaults);
        if (rawDef) {
          const def = JSON.parse(rawDef);
          if (def) {
            if (typeof def.bessManufacturer === 'string') setBessManufacturer(def.bessManufacturer);
            if (typeof def.bessModel === 'string') setBessModel(def.bessModel);
            if (typeof def.bessConfiguration === 'string') setBessConfiguration(def.bessConfiguration);
            if (typeof def.roadToFenceFt === 'string') setRoadToFenceFt(def.roadToFenceFt);
            if (typeof def.batteryToRoadEdgeFt === 'string') setBatteryToRoadEdgeFt(def.batteryToRoadEdgeFt);
            if (typeof def.internalRoadWidthFt === 'string') setInternalRoadWidthFt(def.internalRoadWidthFt);
            if (typeof def.mainAccessRoadWidthFt === 'string') setMainAccessRoadWidthFt(def.mainAccessRoadWidthFt);
            // Default auxiliary equipment OFF unless explicitly saved in defaults
            if (typeof def.includeAuxiliaryEquipment === 'boolean') {
              setIncludeAuxiliaryEquipment(def.includeAuxiliaryEquipment);
            } else {
              setIncludeAuxiliaryEquipment(false);
            }
          }
        } else {
          // No selections or defaults present → keep auxiliary OFF by default
          setIncludeAuxiliaryEquipment(false);
        }
      }
    } catch {}
  }, []);

  // Persist BESS selections to localStorage when any changes
  React.useEffect(() => {
    const payload = {
      bessManufacturer,
      bessModel,
      bessConfiguration,
      roadToFenceFt,
      batteryToRoadEdgeFt,
      internalRoadWidthFt,
      mainAccessRoadWidthFt,
      bessRows,
      bessCols,
      energyRequirementMW,
      energyBufferPct,
      roundTripEfficiencyPct,
      energyPerContainerMWh,
      includeAuxiliaryEquipment,
    };
    try { localStorage.setItem(BESS_LS.selections, JSON.stringify(payload)); } catch {}
  }, [
    bessManufacturer,
    bessModel,
    bessConfiguration,
    roadToFenceFt,
    batteryToRoadEdgeFt,
    internalRoadWidthFt,
    mainAccessRoadWidthFt,
    bessRows,
    bessCols,
    energyRequirementMW,
    energyBufferPct,
    roundTripEfficiencyPct,
    energyPerContainerMWh,
    includeAuxiliaryEquipment,
  ]);

  const handleApplyBessDefaults = React.useCallback(() => {
    try {
      const raw = localStorage.getItem(BESS_LS.defaults);
      if (!raw) {
        toast.message('No default values found');
        return;
      }
      const def = JSON.parse(raw);
      if (!def || typeof def !== 'object') {
        toast.message('No default values found');
        return;
      }
      if (typeof def.bessManufacturer === 'string') setBessManufacturer(def.bessManufacturer);
      if (typeof def.bessModel === 'string') setBessModel(def.bessModel);
      if (typeof def.bessConfiguration === 'string') setBessConfiguration(def.bessConfiguration);
      if (typeof def.roadToFenceFt === 'string') setRoadToFenceFt(def.roadToFenceFt);
      if (typeof def.batteryToRoadEdgeFt === 'string') setBatteryToRoadEdgeFt(def.batteryToRoadEdgeFt);
      if (typeof def.internalRoadWidthFt === 'string') setInternalRoadWidthFt(def.internalRoadWidthFt);
      if (typeof def.mainAccessRoadWidthFt === 'string') setMainAccessRoadWidthFt(def.mainAccessRoadWidthFt);
      // When applying defaults, keep auxiliary OFF unless explicitly stored in defaults
      setIncludeAuxiliaryEquipment(typeof def.includeAuxiliaryEquipment === 'boolean' ? def.includeAuxiliaryEquipment : false);
      toast.success('Default values applied');
    } catch {
      toast.error('Failed to apply default values');
    }
  }, []);
  // (Removed) rehydration effects that duplicated datapull; step-entry ensure covers this path

  // Re-entering BESS step: ensure dependent lists/spec are hydrated even if selections didn't change
  React.useEffect(() => {
    if (!includesBess || currentStep !== 'bess-layout') return;
    // Ensure base list
    if (!manufacturerOptions.length) {
      fetchBessData({});
    }
    // Ensure models for selected manufacturer
    if (bessManufacturer && !modelOptions.length) {
      fetchBessData({ manufacturer: bessManufacturer });
    }
    // Ensure configurations for selected model
    if (bessManufacturer && bessModel && !configurationOptions.length) {
      fetchBessData({ manufacturer: bessManufacturer, model_name: bessModel });
    }
    // Ensure spec for selected configuration
    if (bessManufacturer && bessModel && bessConfiguration && (energyPerContainerMWh == null || unitWidthMm == null || roundTripEfficiencyPct == null)) {
      fetchBessData({ manufacturer: bessManufacturer, model_name: bessModel, configuration: bessConfiguration });
    }
  }, [
    currentStep,
    fetchBessData,
    manufacturerOptions.length,
    modelOptions.length,
    configurationOptions.length,
    bessManufacturer,
    bessModel,
    bessConfiguration,
    energyPerContainerMWh,
    unitWidthMm,
    roundTripEfficiencyPct,
  ]);
  const handleChangeManufacturer = React.useCallback((value: string) => {
    setBessManufacturer(value);
    // Reset dependents
    setBessModel('');
    setBessConfiguration('');
    setModelOptions([]);
    setConfigurationOptions([]);
    setEnergyPerContainerMWh(null);
    setRoundTripEfficiencyPct(null);
    setUnitWidthMm(null);
    setUnitDepthMm(null);
    setUnitHeightMm(null);
    // Fetch next-level data
    fetchBessData({ manufacturer: value });
  }, [fetchBessData]);

  const handleChangeModel = React.useCallback((value: string) => {
    setBessModel(value);
    // Reset dependent
    setBessConfiguration('');
    setConfigurationOptions([]);
    setEnergyPerContainerMWh(null);
    setRoundTripEfficiencyPct(null);
    setUnitWidthMm(null);
    setUnitDepthMm(null);
    setUnitHeightMm(null);
    // Fetch configurations for selected manufacturer+model
    const manufacturer = value ? bessManufacturer : '';
    fetchBessData({ manufacturer: manufacturer || bessManufacturer, model_name: value });
  }, [fetchBessData, bessManufacturer]);

  const handleChangeConfiguration = React.useCallback((value: string) => {
    setBessConfiguration(value);
    if (!bessManufacturer || !bessModel) {
      setEnergyPerContainerMWh(null);
      setRoundTripEfficiencyPct(null);
      setUnitWidthMm(null);
      setUnitDepthMm(null);
      setUnitHeightMm(null);
      return;
    }
    // Fetch spec for selected trio
    fetchBessData({ manufacturer: bessManufacturer, model_name: bessModel, configuration: value });
  }, [fetchBessData, bessManufacturer, bessModel]);

  const energyBackupMWh = React.useMemo<number | null>(() => {
    if (!bessConfiguration) return null;
    // Extract numeric hours from configuration string (e.g., "2H", "4 Hours", "3.5h")
    const match = String(bessConfiguration).match(/([\d.]+)/);
    const hours = match ? Number.parseFloat(match[1]) : NaN;
    const req = Number.parseFloat(energyRequirementMW || '');
    const buffer = Number.parseFloat(energyBufferPct || '0');
    const effPct = typeof roundTripEfficiencyPct === 'number' ? roundTripEfficiencyPct : 94;
    const effFraction = Math.max(0.0001, effPct / 100); // prevent divide-by-zero
    if (!Number.isFinite(hours) || !Number.isFinite(req) || !Number.isFinite(buffer) || !Number.isFinite(effFraction)) return null;
    const base = hours * req;
    const withEfficiency = base / Math.sqrt(effFraction);
    const finalValue = withEfficiency * (1 + (buffer / 100));
    return Math.round(finalValue * 100) / 100;
  }, [bessConfiguration, energyRequirementMW, energyBufferPct, roundTripEfficiencyPct]);

  const numContainers = React.useMemo<number | null>(() => {
    if (!energyBackupMWh || !energyPerContainerMWh || energyPerContainerMWh <= 0) return null;
    const units = Math.ceil(energyBackupMWh / energyPerContainerMWh);
    return Number.isFinite(units) ? units : null;
  }, [energyBackupMWh, energyPerContainerMWh]);

  React.useEffect(() => {
    if (!numContainers) {
      return;
    }
    const unitsNeeded = numContainers;
    if (!Number.isFinite(unitsNeeded) || unitsNeeded <= 0) {
      return;
    }
    const rows = Math.ceil(Math.sqrt(unitsNeeded));
    const cols = Math.ceil(unitsNeeded / rows);
    setBessRows(String(rows));
    setBessCols(String(cols));
  }, [numContainers]);
  
  const { user } = useUser();
 

  // Uncheck buildings when project type is datacenter
  React.useEffect(() => {
    if (includesDatacenter) {
      setConstraintSelections(prev => ({ ...prev, buildings: false }));
    }
  }, [includesDatacenter]);

  // ---- BESS persistence (cache by constraint map signature + bess params) ----
  const BESS_CACHE_KEY = React.useMemo(() => `epsa.${projectId}.bessCache`, [projectId]);

  const getConstraintSignature = React.useCallback(() => {
    const selections = constraintSelections;
    const setbacks = {
      localWetlandSetback,
      federalWetlandSetback,
      floodlandSetback,
      buildingSetback,
      roadSetback,
      transmissionSetback,
      boundarySetback,
      treeCanopySetback,
      treeCanopyThreshold,
    };
    const bessParams = {
      rows: Number.parseInt(bessRows || '0', 10) || 0,
      cols: Number.parseInt(bessCols || '0', 10) || 0,
      manufacturer: bessManufacturer,
      model: bessModel,
      smartStackConfig: bessConfiguration,
      bufferPercent: Number.parseFloat(energyBufferPct || '0') || 0,
      batteryToRoadEdgeFt: Number.parseFloat(batteryToRoadEdgeFt || '0') || 0,
      roadToFenceFt: Number.parseFloat(roadToFenceFt || '0') || 0,
      internalRoadWidthFt: Number.parseFloat(internalRoadWidthFt || '0') || 0,
      mainAccessRoadWidthFt: Number.parseFloat(mainAccessRoadWidthFt || '0') || 0,
    };
    return JSON.stringify({
      aoiChecksum: aoiFeaturesChecksum || '',
      selections,
      setbacks,
      bessParams,
    });
  }, [
    aoiFeaturesChecksum,
    constraintSelections,
    localWetlandSetback,
    federalWetlandSetback,
    floodlandSetback,
    buildingSetback,
    roadSetback,
    transmissionSetback,
    boundarySetback,
    treeCanopySetback,
    treeCanopyThreshold,
    bessRows,
    bessCols,
    bessManufacturer,
    bessModel,
    bessConfiguration,
    energyBufferPct,
    batteryToRoadEdgeFt,
    roadToFenceFt,
    internalRoadWidthFt,
    mainAccessRoadWidthFt,
  ]);

  const persistBessCache = React.useCallback((cache: {
    signature: string;
    point?: { lat: number; lng: number } | null;
    layout?: any | null;
    params?: any;
    auxiliary_equipment?: any;
    fire_code_compliance?: any;
  }) => {
    try {
      localStorage.setItem(BESS_CACHE_KEY, JSON.stringify(cache));
    } catch {}
  }, [BESS_CACHE_KEY]);

  // Hydrate BESS layout if current signature matches cached (only on BESS step)
  React.useEffect(() => {
    if (!open || !projectId || !aoiFeaturesChecksum || !constraintData || !window.mapInstance) return;
    if (currentStep !== 'bess-layout') return;
    try {
      const raw = localStorage.getItem(BESS_CACHE_KEY);
      if (!raw) return;
      const cached = JSON.parse(raw);
      const currentSig = getConstraintSignature();
      if (!cached || cached.signature !== currentSig) return;

      // Restore layout
      if (cached.layout && cached.layout.type === 'FeatureCollection') {
        const sourceId = 'bess-layout-source';
        const coresFill = 'bess-cores-fill';
        const coresOutline = 'bess-cores-outline';
        const roadsFill = 'bess-roads-fill';
        const fenceLine = 'bess-fence-line';
        // Include auxiliary equipment and labels in cleanup to avoid source removal errors
        const pcsFill = 'bess-pcs-fill';
        const pcsOutline = 'bess-pcs-outline';
        const transformerFill = 'bess-transformer-fill';
        const transformerOutline = 'bess-transformer-outline';
        const switchgearFill = 'bess-switchgear-fill';
        const switchgearOutline = 'bess-switchgear-outline';
        const controlBuildingFill = 'bess-control-building-fill';
        const controlBuildingOutline = 'bess-control-building-outline';
        const containmentFill = 'bess-containment-fill';
        const containmentOutline = 'bess-containment-outline';
        const labelsLayerId = 'bess-labels';
        [
          coresFill, coresOutline, roadsFill, fenceLine,
          pcsFill, pcsOutline, transformerFill, transformerOutline,
          switchgearFill, switchgearOutline, controlBuildingFill, controlBuildingOutline,
          containmentFill, containmentOutline, labelsLayerId
        ].forEach(id => {
          if (window.mapInstance.getLayer(id)) window.mapInstance.removeLayer(id);
        });
        if (window.mapInstance.getSource(sourceId)) window.mapInstance.removeSource(sourceId);
        window.mapInstance.addSource(sourceId, { type: 'geojson', data: cached.layout });
        setBessLayoutGeojson(cached.layout);
        window.mapInstance.addLayer({ id: coresFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'core'], paint: { 'fill-color': '#2563EB', 'fill-opacity': 0.4 } });
        window.mapInstance.addLayer({ id: coresOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'core'], paint: { 'line-color': '#1E40AF', 'line-width': 1.5 } });
        window.mapInstance.addLayer({ id: roadsFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'roads'], paint: { 'fill-color': '#9CA3AF', 'fill-opacity': 0.35 } });
        window.mapInstance.addLayer({ id: fenceLine, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'fence'], paint: { 'line-color': '#10B981', 'line-width': 2 } });
        setHasBessLayout(true);
        setShowBessInputPanel(false);

        // Also hydrate report store with cached params + derived values
        try {
          const p = (cached.params || {}) as any;
          const epcMwh = (typeof p.energy_per_container_mwh === 'number') ? p.energy_per_container_mwh : (energyPerContainerMWh ?? null);
          const effPct = (typeof p.round_trip_efficiency_pct === 'number') ? p.round_trip_efficiency_pct : (roundTripEfficiencyPct ?? null);
          // Nudge local component state if missing
          if (epcMwh != null && energyPerContainerMWh == null) setEnergyPerContainerMWh(epcMwh);
          if (effPct != null && roundTripEfficiencyPct == null) setRoundTripEfficiencyPct(effPct);
          if (p.energy_requirement_mw != null && !energyRequirementMW) setEnergyRequirementMW(String(p.energy_requirement_mw));
          if (p.energy_buffer_pct != null && !energyBufferPct) setEnergyBufferPct(String(p.energy_buffer_pct));
        } catch {}
      }
    } catch {}
  }, [open, projectId, aoiFeaturesChecksum, constraintData, currentStep, BESS_CACHE_KEY, getConstraintSignature]);

  // Ensure BESS layers/point are visible on BESS + Report steps, hidden otherwise
  React.useEffect(() => {
    if (!window.mapInstance) return;
    const pointLayerId = 'bess-connection-point-layer';
    const pointSourceId = 'bess-connection-point-source';
    const layoutSourceId = 'bess-layout-source';
    // Edit handles (move/rotate) layers/sources
    const handleSourceId = 'bess-layout-handle-source';
    const handleLayerId = 'bess-layout-handle-layer';
    const handleIconLayerId = 'bess-layout-handle-icon';
    const rotateHandleSourceId = 'bess-layout-rotate-handle-source';
    const rotateHandleBgLayerId = 'bess-layout-rotate-handle-bg-layer';
    const rotateHandleIconLayerId = 'bess-layout-rotate-handle-icon-layer';
    const layoutLayers = [
      'bess-cores-fill', 'bess-cores-outline', 'bess-roads-fill', 'bess-fence-line',
      'bess-pcs-fill', 'bess-pcs-outline',
      'bess-transformer-fill', 'bess-transformer-outline',
      'bess-switchgear-fill', 'bess-switchgear-outline',
      'bess-control-building-fill', 'bess-control-building-outline',
      'bess-containment-fill', 'bess-containment-outline',
      'bess-labels'
    ];

    if (currentStep !== 'bess-layout' && currentStep !== 'report') {
      // Turn off edit mode when leaving BESS step
      try { setIsEditingLayout(false); } catch {}
      // Re-enable map drag if it was disabled during edit
      try { (window.mapInstance as any).dragPan?.enable(); } catch {}
      try {
        if (window.mapInstance.getLayer(pointLayerId)) window.mapInstance.removeLayer(pointLayerId);
      } catch {}
      try {
        if (window.mapInstance.getSource(pointSourceId)) window.mapInstance.removeSource(pointSourceId);
      } catch {}
      layoutLayers.forEach(id => {
        try {
          if (window.mapInstance.getLayer(id)) window.mapInstance.removeLayer(id);
        } catch {}
      });
      try {
        if (window.mapInstance.getSource(layoutSourceId)) window.mapInstance.removeSource(layoutSourceId);
      } catch {}
      // Remove edit handle layers/sources
      try { if (window.mapInstance.getLayer(handleLayerId)) window.mapInstance.removeLayer(handleLayerId); } catch {}
      try { if (window.mapInstance.getLayer(handleIconLayerId)) window.mapInstance.removeLayer(handleIconLayerId); } catch {}
      try { if (window.mapInstance.getLayer('bess-layout-handle-label')) window.mapInstance.removeLayer('bess-layout-handle-label'); } catch {}
      try { if (window.mapInstance.getSource(handleSourceId)) window.mapInstance.removeSource(handleSourceId); } catch {}
      try { if (window.mapInstance.getLayer(rotateHandleIconLayerId)) window.mapInstance.removeLayer(rotateHandleIconLayerId); } catch {}
      try { if (window.mapInstance.getLayer(rotateHandleBgLayerId)) window.mapInstance.removeLayer(rotateHandleBgLayerId); } catch {}
      try { if (window.mapInstance.getLayer('bess-layout-rotate-handle-label')) window.mapInstance.removeLayer('bess-layout-rotate-handle-label'); } catch {}
      try { if (window.mapInstance.getSource(rotateHandleSourceId)) window.mapInstance.removeSource(rotateHandleSourceId); } catch {}
    }
  }, [currentStep]);



  const applyDefaultSetbacks = React.useCallback(() => {
    setConstraintSelections(DEFAULT_CONSTRAINT_SELECTIONS);
    setFederalWetlandSetback(DEFAULT_SETBACKS.federalWetlands);
    setLocalWetlandSetback(DEFAULT_SETBACKS.localWetlands);
    setFloodlandSetback(DEFAULT_SETBACKS.floodlands);
    setWaterBodySetback(DEFAULT_SETBACKS.waterBodies);
    setTreeCanopySetback(DEFAULT_SETBACKS.treeCanopy);
    setBuildingSetback(DEFAULT_SETBACKS.buildings);
    setRoadSetback(DEFAULT_SETBACKS.roads);
    setTransmissionSetback(DEFAULT_SETBACKS.transmission);
    setBoundarySetback(DEFAULT_SETBACKS.boundary);
  }, [
    setConstraintSelections,
    setBoundarySetback,
    setBuildingSetback,
    setFloodlandSetback,
    setLocalWetlandSetback,
    setRoadSetback,
    setTransmissionSetback,
  ]);

  // On mount, load from localStorage if available; otherwise initialize defaults
  React.useEffect(() => {
    try {
      const savedSelectionsRaw = localStorage.getItem(LS_KEYS.selections);
      if (savedSelectionsRaw) {
        const savedSelections = JSON.parse(savedSelectionsRaw);
        if (savedSelections && typeof savedSelections === 'object') {
          const restoredSelections = { ...savedSelections };
          delete restoredSelections.distributionSolar;
          delete restoredSelections.distributionBess;
          setConstraintSelections({ ...DEFAULT_CONSTRAINT_SELECTIONS, ...restoredSelections });
        }
      }
      const savedSetbacksRaw = localStorage.getItem(LS_KEYS.setbacks);
      if (savedSetbacksRaw) {
        const savedSetbacks = JSON.parse(savedSetbacksRaw);
        if (savedSetbacks && typeof savedSetbacks === 'object') {
          if (typeof savedSetbacks.federalWetlandSetback !== 'undefined') setFederalWetlandSetback(String(savedSetbacks.federalWetlandSetback));
          if (typeof savedSetbacks.localWetlandSetback !== 'undefined') setLocalWetlandSetback(String(savedSetbacks.localWetlandSetback));
          if (typeof savedSetbacks.waterBodySetback !== 'undefined') setWaterBodySetback(String(savedSetbacks.waterBodySetback));
          if (typeof savedSetbacks.treeCanopySetback !== 'undefined') setTreeCanopySetback(String(savedSetbacks.treeCanopySetback));
          if (typeof savedSetbacks.buildingSetback !== 'undefined') setBuildingSetback(String(savedSetbacks.buildingSetback));
          if (typeof savedSetbacks.roadSetback !== 'undefined') setRoadSetback(String(savedSetbacks.roadSetback));
          if (typeof savedSetbacks.transmissionSetback !== 'undefined') setTransmissionSetback(String(savedSetbacks.transmissionSetback));
          if (typeof savedSetbacks.boundarySetback !== 'undefined') setBoundarySetback(String(savedSetbacks.boundarySetback));
          if (typeof savedSetbacks.floodlandSetback !== 'undefined') setFloodlandSetback(String(savedSetbacks.floodlandSetback));
          if (typeof savedSetbacks.treeCanopyThreshold !== 'undefined') setTreeCanopyThreshold(String(savedSetbacks.treeCanopyThreshold));
        }
      }
      // If nothing saved, ensure defaults are present
      if (!localStorage.getItem(LS_KEYS.selections) && !localStorage.getItem(LS_KEYS.setbacks)) {
        applyDefaultSetbacks();
      }
    } catch (e) {
      console.warn('Failed to load constraint settings from localStorage:', e);
      applyDefaultSetbacks();
    }
  }, [applyDefaultSetbacks]);

  // Persist selections to localStorage when they change
  React.useEffect(() => {
    try {
      localStorage.setItem(LS_KEYS.selections, JSON.stringify(constraintSelections));
    } catch {}
  }, [constraintSelections]);

  // Build dynamic legend items - only show types that have visible features on the map
  // Colors must match what's actually rendered (see addConstraintLayerToMap and backend)
  const constraintLegendItems = React.useMemo((): ConstraintLegendItem[] => {
    const items: ConstraintLegendItem[] = [];
    const areas = constraintData?.areasAcres;
    if (!areas) return items;

    const hasArea = (acres: number | undefined) => (acres ?? 0) > 0;

    // Buildable area is always shown when constraint map exists
    items.push(CONSTRAINT_MAP_LEGEND.buildable);
    // Project boundary (AOI outline)
    if (constraintSelections.boundary) {
      items.push(CONSTRAINT_MAP_LEGEND.boundary);
    }
    // Exclusions (drawn exclusion zones)
    const hasExclusions = hasArea(areas.drawnExclusion) || hasArea(areas.exclusion);
    if (hasExclusions) {
      items.push(CONSTRAINT_MAP_LEGEND.exclusion);
    }
    // Only show constraint types that have actual features on the map (area > 0)
    if (constraintSelections.federalWetlands && hasArea(areas.federalWetlands)) {
      items.push(CONSTRAINT_MAP_LEGEND.federalWetlands);
    }
    if (constraintSelections.localWetlands && hasArea(areas.localWetlands)) {
      items.push(CONSTRAINT_MAP_LEGEND.localWetlands);
    }
    if (constraintSelections.floodlands && hasArea(areas.floodlands)) {
      items.push(CONSTRAINT_MAP_LEGEND.floodlands);
    }
    if (constraintSelections.waterBodies && hasArea(areas.waterBodies)) {
      items.push(CONSTRAINT_MAP_LEGEND.waterBodies);
    }
    if (constraintSelections.buildings && hasArea(areas.buildings)) {
      items.push(CONSTRAINT_MAP_LEGEND.buildings);
    }
    if (constraintSelections.roads && hasArea(areas.roads)) {
      items.push(CONSTRAINT_MAP_LEGEND.roads);
    }
    if (constraintSelections.transmission && hasArea(areas.transmission)) {
      items.push(CONSTRAINT_MAP_LEGEND.transmission);
    }
    if (constraintSelections.treeCanopy && hasArea(areas.treeCanopy)) {
      items.push(CONSTRAINT_MAP_LEGEND.treeCanopy);
    }
    return items;
  }, [constraintData, constraintSelections]);

  // Persist setbacks to localStorage when any changes
  React.useEffect(() => {
    const payload = {
      localWetlandSetback,
      federalWetlandSetback,
      waterBodySetback,
      treeCanopySetback,
      treeCanopyThreshold,
      buildingSetback,
      roadSetback,
      transmissionSetback,
      boundarySetback,
      floodlandSetback,
    };
    try {
      localStorage.setItem(LS_KEYS.setbacks, JSON.stringify(payload));
    } catch {}
  }, [
    localWetlandSetback,
    federalWetlandSetback,
    waterBodySetback,
    treeCanopySetback,
    treeCanopyThreshold,
    buildingSetback,
    roadSetback,
    transmissionSetback,
    boundarySetback,
    floodlandSetback,
  ]);

  // Function to calculate checksum for AOI features to detect changes
  const calculateAOIChecksum = (features: any[]) => {
    if (!features || features.length === 0) return '';
    
    // Create a simple checksum based on feature count, IDs, and geometry
    const checksumData = features.map(f => ({
      id: f.id,
      type: f.properties?.epsaFeatureType || 'aoi',
      geometryHash: JSON.stringify(f.geometry).slice(0, 100) // First 100 chars of geometry
    }));
    
    return JSON.stringify(checksumData);
  };

  // Function to validate buildable area percentage
  const validateBuildableArea = (constraintData: ConstraintData) => {
    const totalArea = safeNumber(constraintData.areasAcres?.boundary);
    const buildableArea = safeNumber(constraintData.areasAcres?.buildable);
    const buildablePercentage = totalArea > 0 ? (buildableArea / totalArea) * 100 : 0;
    
    if (buildablePercentage < 10) {
      setBuildableAreaWarning(
        `We recommend reviewing your selected constraints before proceeding.`
      );
      return false;
    } else {
      setBuildableAreaWarning(null);
      return true;
    }
  };

  // Helper function to calculate energy yield for buildable area
  const calculateEnergyYieldForBuildableArea = async (buildableAreaAcres: number, totalAreaAcres: number, projectId: string) => {
    try {
      // Get energy yield data using authenticated API client
      const response = await api.post('/geoprocessing/pv-system-design', {
        project_id: projectId,
      });
      const energyYieldData = response.data;
      
      return {
        mw_dc: energyYieldData.dc_capacity_mw,
        mw_ac: energyYieldData.ac_capacity_mw,
        buildableAreaAcres: buildableAreaAcres,
        totalAreaAcres: totalAreaAcres,
      };
    } catch (error) {
      console.error('Error calculating energy yield for buildable area:', error);
      return null;
    }
  };

  // Function to clear constraint map from UI and data
  const clearConstraintMap = () => {
    console.log('Clearing constraint map...');
    
    // Clear constraint data
    setConstraintData(null);
    setCompletedConstraints({});
    // Clear energy capacity when constraints are cleared
    setTentativeEnergyCapacity(null);
    setIsCalculatingEnergyYield(false);
    
    // Remove constraint layers from map. Covers the monolithic stack, the
    // per-type streaming sources and buildable's separate source in one pass.
    removeAllConstraintLayers(window.mapInstance);

    // Reset to setbacks tab
    setActiveConstraintTab('setbacks');
    
    // Show input panel again when clearing
    setShowInputPanel(true);
    
    console.log('Constraint map cleared successfully');
  };

  // The constraint overlay belongs to the Constraint Map step. Hide it when the
  // wizard moves on so the later steps are not drawn over, and show it again on
  // the way back. Visibility, not removal: the sources stay, so stepping back
  // costs nothing. Report screenshots build their own map, so they are not
  // affected by what is hidden here.
  // Closing the wizard hands the map back to the user, so the overlay returns
  // with it rather than staying hidden from whichever step was last open.
  React.useEffect(() => {
    setConstraintMapLayersVisible(
      window.mapInstance,
      !open || currentStep === 'constraint',
    );
  }, [open, currentStep, constraintData, completedConstraints]);

  // Simplified approach - only check Firebase when needed
  const checkAOIForUI = async () => {
    if (!projectId) return;
    
    try {
      console.log('Checking AOI for UI state...');
      const currentFeatures = await getAOIFeatures(projectId);
      
      // Update UI state for showing warnings
      const hasFeatures = currentFeatures && currentFeatures.length > 0;
      setHasAOIFeatures(hasFeatures);

      // Build AOI boundary union geometry (polygons only, excludes exclusions)
      try {
        if (hasFeatures) {
          const boundaryFeatures = currentFeatures.filter((f: any) => f?.properties?.epsaFeatureType !== 'exclusion');
          const polys: any[] = [];
          for (const f of boundaryFeatures) {
            const g = f?.geometry;
            if (!g) continue;
            const t = g.type;
            if (t === 'Polygon' || t === 'MultiPolygon') {
              polys.push({ type: 'Feature', geometry: g, properties: {} });
            }
          }
          if (polys.length > 0) {
            let unionGeom: any = polys[0];
            for (let i = 1; i < polys.length; i++) {
              try { unionGeom = turf.union(unionGeom as any, polys[i] as any) as any; } catch {}
            }
            setAoiBoundaryUnion(unionGeom);
          } else {
            setAoiBoundaryUnion(null);
          }
        } else {
          setAoiBoundaryUnion(null);
        }
      } catch (e) {
        console.warn('Failed to compute AOI union:', e);
        setAoiBoundaryUnion(null);
      }
      
      // Set initial checksum
      if (!aoiFeaturesChecksum) {
        const currentChecksum = calculateAOIChecksum(currentFeatures);
        setAoiFeaturesChecksum(currentChecksum);
      }
    } catch (error) {
      console.error('Error checking AOI for UI:', error);
      setHasAOIFeatures(false);
    }
  };

  // Simple initial check on component mount
  React.useEffect(() => {
    if (projectId && window.mapInstance && open) {
      // Just check once for UI state
      checkAOIForUI();
    }
  }, [projectId, open]);

  // Listen for AOI feature changes to clear constraint map when AOI is modified
  React.useEffect(() => {
    if (!open) return;

    const handleFeatureUpdate = () => {
      console.log('AOI feature update detected - clearing constraint map');
      // Clear constraint map since AOI changed
      clearConstraintMap();
      // Update UI state
      checkAOIForUI();
      // Show message to user
      toast.info('AOI has been modified. Please regenerate the constraint map.');
    };

    // Listen for custom events that might be fired when features change
    window.addEventListener('aoi-features-updated', handleFeatureUpdate);

    return () => {
      window.removeEventListener('aoi-features-updated', handleFeatureUpdate);
    };
  }, [open]);

  // Fetch user-provided capacity from project when projectId changes
  React.useEffect(() => {
    if (!projectId || !open) return;

    const fetchUserProvidedCapacity = async () => {
      try {
        const db = getFirestore();
        const projectRef = doc(db, 'projects', projectId);
        const projectDoc = await getDoc(projectRef);
        
        if (projectDoc.exists()) {
          const projectData = projectDoc.data();
          const pvSystemDesign = projectData?.pvSystemDesign;
          
          // Check if user has provided capacity values
          if (pvSystemDesign?.user_provided_capacity && 
              (pvSystemDesign.dc_capacity_mw !== undefined || pvSystemDesign.ac_capacity_mw !== undefined)) {
            // Use user-provided capacity values
            const userCapacity = {
              mw_dc: pvSystemDesign.dc_capacity_mw || 0,
              mw_ac: pvSystemDesign.ac_capacity_mw || 0,
              buildableAreaAcres: 0, // Not applicable for user-provided capacity
              totalAreaAcres: 0, // Not applicable for user-provided capacity
              user_provided: true
            };
            
            // Only set if we have at least DC capacity
            if (userCapacity.mw_dc > 0) {
              setTentativeEnergyCapacity(userCapacity);
            }
          }
        }
      } catch (error) {
        console.error('Error fetching user-provided capacity:', error);
      }
    };

    fetchUserProvidedCapacity();
  }, [projectId, open]);

  // Automatically calculate tentative energy capacity when constraints are generated
  React.useEffect(() => {
    if (!constraintData || !projectId) {
      setIsCalculatingEnergyYield(false);
      return;
    }

    // Skip energy yield calculation for datacenter projects without solar
    if (includesDatacenter && !includesSolar) {
      setIsCalculatingEnergyYield(false);
      setTentativeEnergyCapacity(null);
      return;
    }

    // Only calculate if we have valid buildable area
    const buildableArea = safeNumber(constraintData.areasAcres?.buildable);
    const totalArea = safeNumber(constraintData.areasAcres?.boundary);
    
    if (buildableArea > 0 && totalArea > 0) {
      // Auto-calculate energy yield when constraints are generated
      const calculateEnergyYield = async () => {
        // Check if user has provided capacity before calculating
        try {
          const db = getFirestore();
          const projectRef = doc(db, 'projects', projectId);
          const projectDoc = await getDoc(projectRef);
          
          if (projectDoc.exists()) {
            const projectData = projectDoc.data();
            const pvSystemDesign = projectData?.pvSystemDesign;
            
            // If user provided capacity, skip calculation
            if (pvSystemDesign?.user_provided_capacity && 
                (pvSystemDesign.dc_capacity_mw !== undefined || pvSystemDesign.ac_capacity_mw !== undefined)) {
              setIsCalculatingEnergyYield(false);
              return;
            }
          }
        } catch (error) {
          console.error('Error checking user-provided capacity:', error);
        }
        
        setIsCalculatingEnergyYield(true);
        try {
          const energyYieldData = await calculateEnergyYieldForBuildableArea(
            buildableArea,
            totalArea,
            projectId
          );
          
          if (energyYieldData) {
            setTentativeEnergyCapacity(energyYieldData);
            
            // Track energy yield auto-calculation event
            analyticsService.trackEvent('energy_yield_auto_calculation', {
              project_id: projectId,
              buildable_area: safeFixed(buildableArea, 2),
              total_area: safeFixed(totalArea, 2),
              mw_dc: safeFixed(energyYieldData.mw_dc, 2),
              mw_ac: safeFixed(energyYieldData.mw_ac, 2)
            });
          }
        } catch (error) {
          console.error('Error auto-calculating energy yield:', error);
          // Don't show toast for auto-calculation failures to avoid noise
        } finally {
          setIsCalculatingEnergyYield(false);
        }
      };

      calculateEnergyYield();
    } else {
      // Reset loading state if no valid buildable area
      setIsCalculatingEnergyYield(false);
    }
  }, [constraintData, projectId, includesDatacenter, includesSolar]);

  // Function to handle constraint selection changes
  const handleConstraintSelectionChange = (constraintType: keyof ConstraintSelections, checked: boolean) => {
    // Track constraint selection change
    analyticsService.trackEvent('constraint_selection_changed', {
      constraint_type: constraintType,
      selected: checked,
      project_id: projectId
    });
    
    setConstraintSelections(prev => ({
      ...prev,
      [constraintType]: checked
    }));
  };

  // Function to add individual constraint layer to map
  const addConstraintLayerToMap = (constraintType: string, geojson: any) => {
    if (!window.mapInstance || !geojson?.features?.length) return;

    const layerId = `constraint-${constraintType}-layer`;
    const sourceId = `constraint-${constraintType}-source`;

    // Remove existing layers and source if they exist. Buildable also has an
    // `-outline` layer on this source, which would otherwise block removeSource.
    removeLayersUsingSource(window.mapInstance, sourceId);
    if (window.mapInstance.getSource(sourceId)) {
      window.mapInstance.removeSource(sourceId);
    }

    // Add source
    window.mapInstance.addSource(sourceId, {
      type: 'geojson',
      data: geojson
    });

    // Add layer based on constraint type
    if (constraintType === 'buildable') {
      // Add fill layer for buildable areas
      window.mapInstance.addLayer({
        id: layerId,
        type: 'fill',
        source: sourceId,
        paint: {
          'fill-color': '#FF8C00',
          'fill-opacity': 0.5,
        },
        layout: {
          'visibility': 'visible'
        }
      });
      
      // Add outline
      window.mapInstance.addLayer({
        id: `${layerId}-outline`,
        type: 'line',
        source: sourceId,
        paint: {
          'line-color': '#FF8C00',
          'line-width': 2,
        },
      });
    } else if (constraintType === 'roads' || constraintType === 'transmission') {
      // Line layers
      window.mapInstance.addLayer({
        id: layerId,
        type: 'line',
        source: sourceId,
        paint: {
          'line-color': ['get', 'strokeColor'],
          'line-width': ['get', 'strokeWidth'],
          'line-opacity': ['get', 'strokeOpacity'],
        },
      });
    } else if (constraintType === 'federalWetlands' || constraintType === 'localWetlands') {
      // Wetland layers with complex color mapping
      window.mapInstance.addLayer({
        id: layerId,
        type: 'fill',
        source: sourceId,
        paint: {
          'fill-color': [
            'case',
            ['==', ['get', 'wetland_type'], 'Estuarine and Marine Deepwater'], '#007C88',
            ['==', ['get', 'wetland_type'], 'Estuarine and Marine Wetland'], '#66C2A5',
            ['==', ['get', 'wetland_type'], 'Freshwater Emergent Wetland'], '#7FC31C',
            ['==', ['get', 'wetland_type'], 'Freshwater Forested/Shrub Wetland'], '#008837',
            ['==', ['get', 'wetland_type'], 'Freshwater Pond'], '#688CC0',
            ['==', ['get', 'wetland_type'], 'Lake'], '#13007C',
            ['==', ['get', 'wetland_type'], 'Other'], '#B28653',
            ['==', ['get', 'wetland_type'], 'Riverine'], '#0190BF',
            // Fallback colors for federal vs local wetlands
            ['==', ['get', 'constraintType'], 'federalWetlands'], '#0066CC',
            ['==', ['get', 'constraintType'], 'localWetlands'], '#66B2FF',
            // Final fallback to fillColor if available or default blue
            ['has', 'fillColor'], ['get', 'fillColor'],
            '#0066CC'
          ],
          'fill-opacity': 0.6
        },
      });
    } else if (constraintType === 'treeCanopy') {
      // Fill layer for tree canopy
      window.mapInstance.addLayer({
        id: layerId,
        type: 'fill',
        source: sourceId,
        paint: {
          'fill-color': ['get', 'fillColor'],
          'fill-opacity': ['get', 'fillOpacity'],
        },
      });
    } else {
      // Fill layers for other constraints (floodlands, buildings, exclusions, etc.)
      window.mapInstance.addLayer({
        id: layerId,
        type: 'fill',
        source: sourceId,
        paint: {
          'fill-color': ['get', 'fillColor'],
          'fill-opacity': ['get', 'fillOpacity'],
        },
      });
    }

    console.log(`Added ${constraintType} layer with ${geojson.features.length} features`);
  };

  // Function to handle constraint map generation with streaming
  const handleGenerateConstraintMapStreaming = async () => {
    debugLog('Starting streaming constraint map generation', { projectId });
    console.log('Starting streaming constraint map generation...', { projectId });
    if (!projectId || !window.mapInstance) {
      console.error('Missing projectId or mapInstance:', { projectId, mapInstance: !!window.mapInstance });
      return;
    }
    
    setIsGeneratingConstraints(true);
    setShowStatusPanel(true);
    setConstraintStatuses({});
    setCompletedConstraints({});
    setGenerationProgress({ progress: 0, step: 'Starting', message: 'Initializing...' });
    
    constraintStreamClosedRef.current = false;
    constraintStreamAbortRef.current?.abort();
    const abortController = new AbortController();
    constraintStreamAbortRef.current = abortController;
    const isStreamStale = () =>
      constraintStreamClosedRef.current || abortController.signal.aborted;

    const timeoutId = setTimeout(() => {
      abortController.abort();
      console.log('Request aborted due to timeout (10 minutes)');
    }, 10 * 60 * 1000); // 10 minute timeout for large areas
    
    try {
      // Get AOI features from Firebase
      console.log('Fetching AOI features for constraint generation...');
      const aoiFeatures = await getAOIFeatures(projectId);
      
      if (!aoiFeatures || aoiFeatures.length === 0) {
        toast.error('No AOI features found for this project. Please add AOI boundaries first.');
        return;
      }

      // Separate boundary and exclusion features
      const boundaryFeatures = aoiFeatures.filter(f => 
        f.properties.epsaFeatureType !== 'exclusion'
      );
      const exclusionFeatures = aoiFeatures.filter(f => 
        f.properties.epsaFeatureType === 'exclusion'
      );

      if (boundaryFeatures.length === 0) {
        toast.error('No boundary features found. Please add AOI boundaries first.');
        return;
      }

      // Estimate area size for better user feedback
      const totalFeatures = boundaryFeatures.length + exclusionFeatures.length;
      const isLargeArea = totalFeatures > 50; // Arbitrary threshold
      
      if (isLargeArea) {
        console.log(`Large area detected (${totalFeatures} features) - using optimized processing`);
        toast.info('Large area detected. This may take several minutes to process.');
      }

      // Create GeoJSON collections
      const boundaryGeoJSON = {
        type: 'FeatureCollection' as const,
        features: boundaryFeatures.map(f => ({
          type: 'Feature' as const,
          geometry: f.geometry,
          properties: f.properties
        }))
      };

      const exclusionGeoJSON = exclusionFeatures.length > 0 ? {
        type: 'FeatureCollection' as const,
        features: exclusionFeatures.map(f => ({
          type: 'Feature' as const,
          geometry: f.geometry,
          properties: f.properties
        }))
      } : undefined;

      // Build request body with constraint selections
      const requestBody = {
        boundary_geojson: boundaryGeoJSON,
        exclusion_geojson: exclusionGeoJSON,
        // Include constraint selections
        constraintTypes: {
          localWetlands: constraintSelections.localWetlands,
          federalWetlands: constraintSelections.federalWetlands,
          floodlands: constraintSelections.floodlands,
          waterBodies: constraintSelections.waterBodies,
          buildings: constraintSelections.buildings,
          roads: constraintSelections.roads,
          transmission: constraintSelections.transmission,
          boundary: constraintSelections.boundary,
          treeCanopy: constraintSelections.treeCanopy,
        },
        // Setback values based on selections (centralized defaults)
        localWetlandSetback: constraintSelections.localWetlands ? toFeet(localWetlandSetback, DEFAULT_SETBACKS.localWetlands) : 0,
        federalWetlandSetback: constraintSelections.federalWetlands ? toFeet(federalWetlandSetback, DEFAULT_SETBACKS.federalWetlands) : 0,
     
        floodlandSetback: constraintSelections.floodlands ? toFeet(floodlandSetback, DEFAULT_SETBACKS.floodlands) : 0,
        waterBodySetback: constraintSelections.waterBodies ? toFeet(waterBodySetback, DEFAULT_SETBACKS.waterBodies) : 0,
        boundarySetback: constraintSelections.boundary ? toFeet(boundarySetback, DEFAULT_SETBACKS.boundary) : 0,
        buildingSetback: constraintSelections.buildings ? toFeet(buildingSetback, DEFAULT_SETBACKS.buildings) : 0,
        roadSetback: constraintSelections.roads ? toFeet(roadSetback, DEFAULT_SETBACKS.roads) : 0,
        transmissionSetback: constraintSelections.transmission ? toFeet(transmissionSetback, DEFAULT_SETBACKS.transmission) : 0,
          distributionSolar: false,
          distributionBess: false,
        project_id: projectId,
      };

      const baseUrl = import.meta.env.VITE_API_BASE_URL;
      const { auth } = await import('@/lib/firebase');
      const token = await auth.currentUser?.getIdToken();
      
      // Use streaming endpoint for real-time progress
      const response = await fetch(`${baseUrl}/geoprocessing/constraint-map/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(requestBody),
        signal: abortController.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Streaming request failed:', response.status, errorText);
        throw new Error(`Failed to start constraint map generation: ${response.status} ${errorText}`);
      }

      // Handle Server-Sent Events with improved error handling
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (!reader) {
        throw new Error('Failed to get response reader - streaming not supported');
      }

      let finalResult: any = null;
      let buffer = ''; // Buffer for incomplete JSON chunks
      let lastProgressTime = Date.now();
      const progressTimeout = 5 * 60 * 1000; // 5 minutes without progress = timeout
      let isFromCache = false; // Track if constraint map was served from cache

      while (true) {
        if (isStreamStale()) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors
          }
          return;
        }

        const { done, value } = await reader.read();
        
        if (done) break;
        if (isStreamStale()) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors
          }
          return;
        }
        
        // Update progress timeout
        lastProgressTime = Date.now();
        
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        
        // Keep the last potentially incomplete line in buffer
        buffer = lines.pop() || '';
        
        for (const line of lines) {
          if (isStreamStale()) return;
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6));
              if (isStreamStale()) return;
              
              // Check if message indicates cache usage
              const message = (data.message || '').toLowerCase();
              if (message.includes('cached') || message.includes('served from cache')) {
                isFromCache = true;
              }
              
              // Update constraint statuses if provided
              if (data.constraintStatuses) {
                setConstraintStatuses(data.constraintStatuses);
              }
              
              // Update progress with better error detection
              setGenerationProgress({
                progress: data.progress || 0,
                step: data.step || '',
                message: data.message || ''
              });

              // Handle individual constraint completion
              if (data.status === 'constraint_completed' && data.constraintGeoJSON && data.constraintType) {
                console.log(`Constraint ${data.constraintType} completed with ${data.constraintGeoJSON.features?.length || 0} features`);
                
                // Add constraint to map immediately
                addConstraintLayerToMap(data.constraintType, data.constraintGeoJSON);
                
                // Store completed constraint
                setCompletedConstraints(prev => ({
                  ...prev,
                  [data.constraintType]: data.constraintGeoJSON
                }));
                
                toast.success(`${data.constraintType} constraints generated`);
              }

              // Handle constraint failure
              if (data.status === 'constraint_failed' && data.constraintType) {
                console.warn(`Constraint ${data.constraintType} failed:`, data.message);
                toast.error(`Failed to generate ${data.constraintType}`);
              }

              // Handle final result
              if (data.status === 'success' && data.geojson) {
                finalResult = data;
                console.log('Final result received, features count:', data.geojson.features?.length || 0);
              } else if (data.status === 'error') {
                throw new Error(data.message || 'Failed to generate constraint map');
              }
              
              // Check for stalled progress
              if (Date.now() - lastProgressTime > progressTimeout) {
                throw new Error('Generation timed out - no progress for 5 minutes');
              }
              
            } catch (e) {
              console.warn('Failed to parse SSE data:', line, e);
              // Don't throw here - some lines might be incomplete
            }
          }
        }
      }

      // Clear timeout since we completed successfully
      clearTimeout(timeoutId);

      if (!finalResult) {
        throw new Error('No final result received from streaming endpoint');
      }

      if (!finalResult.geojson || !finalResult.geojson.features) {
        console.warn('No GeoJSON features in final result');
        toast.warning('Constraint map generated but no features returned. The area might not have any constraints.');
        const emptyConstraintData = {
          areasAcres: finalResult.areasAcres || {},
          generatedAt: new Date().toISOString()
        };
        setConstraintData(emptyConstraintData);
        
        // Track constraint map generation funnel (even with no features)
        const userEmail = auth.currentUser?.email;
        if (userEmail && emptyConstraintData.areasAcres) {
          const buildableArea = emptyConstraintData.areasAcres.buildable || 0;
          const totalArea = emptyConstraintData.areasAcres.boundary || 0;
          analyticsService.trackConstraintMapGeneratedFunnel(
            projectId,
            typeFields,
            userEmail,
            buildableArea,
            totalArea
          );
        }
        
        setActiveConstraintTab('results');
        return;
      }

      // Process final result with memory optimization for large datasets
      const features = finalResult.geojson.features;
      console.log(`Processing ${features.length} constraint features`);

      // For very large datasets, consider chunked processing
      if (features.length > 10000) {
        console.log('Large feature set detected - using chunked processing');
        toast.info(`Processing ${features.length} features. This may take a moment to render.`);
      }

      const newConstraintData = {
        areasAcres: finalResult.areasAcres,
        generatedAt: new Date().toISOString()
      };
      
      setConstraintData(newConstraintData);

      // Validate buildable area percentage
      validateBuildableArea(newConstraintData);

      // Track constraint map generation funnel
      const userEmail = auth.currentUser?.email;
      if (userEmail && newConstraintData.areasAcres) {
        const buildableArea = newConstraintData.areasAcres.buildable || 0;
        const totalArea = newConstraintData.areasAcres.boundary || 0;
        analyticsService.trackConstraintMapGeneratedFunnel(
          projectId,
          typeFields,
          userEmail,
          buildableArea,
          totalArea
        );
      }

      // If constraint map was NOT served from cache, delete all IndexedDB screenshots for this project
      if (!isFromCache) {
        try {
          await idbClearProject(projectId);
          console.log('Cleared all IndexedDB screenshots for project (constraint map was not from cache)');
        } catch (error) {
          console.warn('Failed to clear IndexedDB screenshots:', error);
        }
      }

      // Hide input panel when results are generated
      setShowInputPanel(false);

      // Render constraint map with error handling for large datasets
      try {
        // DEBUG: Log the actual feature data to understand the structure
        console.log('=== CONSTRAINT FEATURES DEBUG ===');
        console.log('Total features:', features.length);
        console.log('Full GeoJSON structure:', { type: 'FeatureCollection', features });
        
        // Log all unique constraint types
        const allConstraintTypes = [...new Set(features.map((f: any) => f.properties?.constraintType))];
        console.log('All unique constraint types found:', allConstraintTypes);
        
        // Log first few features to see structure
        console.log('First 3 features:', features.slice(0, 3));
        
        const wetlandFeatures = features.filter((f: any) => 
          f.properties?.constraintType === 'wetland' || 
          f.properties?.constraintType === 'localWetlands' || 
          f.properties?.constraintType === 'federalWetlands'
        );
        
        console.log('Wetland features found:', wetlandFeatures.length);
        
        if (wetlandFeatures.length > 0) {
          console.log('First wetland feature properties:', wetlandFeatures[0].properties);
          console.log('All wetland feature constraint types:', wetlandFeatures.map((f: any) => f.properties?.constraintType));
          console.log('Sample wetland properties keys:', Object.keys(wetlandFeatures[0].properties || {}));
        } else {
          // Try different potential wetland constraint type names
          const potentialWetlandFeatures = features.filter((f: any) => {
            const type = f.properties?.constraintType?.toLowerCase();
            return type && type.includes('wetland');
          });
          console.log('Features with "wetland" in constraint type:', potentialWetlandFeatures.length);
          if (potentialWetlandFeatures.length > 0) {
            console.log('Potential wetland constraint types:', potentialWetlandFeatures.map((f: any) => f.properties?.constraintType));
          }
        }
        
        // In streaming mode, individual constraints have already been added to the map
        // We only need to add buildable areas since they're not streamed individually
        
        // Check if we already have individual constraint layers (from streaming)
        const hasIndividualLayers = Object.keys(completedConstraints).length > 0;
        
        if (hasIndividualLayers) {
          console.log('Using streaming mode - adding buildable and ensuring any missed layers are added');
          
          // Add buildable areas (not streamed individually)
          const buildableFeatures = features.filter((f: any) => f.properties?.constraintType === 'buildable');
          
          if (buildableFeatures.length > 0) {
            // Clear existing buildable layers to avoid conflicts. The streaming
            // painter names its outline `constraint-buildable-layer-outline`
            // while the monolithic one uses `constraint-buildable-outline`, so
            // go by what is on the source rather than by name.
            removeLayersUsingSource(window.mapInstance, 'constraint-buildable-source');
            
            if (window.mapInstance.getSource('constraint-buildable-source')) {
              window.mapInstance.removeSource('constraint-buildable-source');
            }
            
            // Add buildable source and layers
            window.mapInstance.addSource('constraint-buildable-source', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features: buildableFeatures }
            });

            window.mapInstance.addLayer({
              id: 'constraint-buildable-layer',
              type: 'fill',
              source: 'constraint-buildable-source',
              paint: { 'fill-color': '#FF8C00', 'fill-opacity': 0.5 },
              layout: { 'visibility': 'visible' }
            });

            window.mapInstance.addLayer({
              id: 'constraint-buildable-outline',
              type: 'line', 
              source: 'constraint-buildable-source',
              paint: { 'line-color': '#FF8C00', 'line-width': 2 },
            });
            
            console.log(`Added ${buildableFeatures.length} buildable features to map`);
            // store buildable features for BESS endpoint usage
            setBuildableGeojson({ type: 'FeatureCollection', features: buildableFeatures });
          }

          // Ensure any constraint layers missed by streaming (e.g. treeCanopy) are added from final result
          // This fixes intermittent loading issues when streaming completes before all layers are rendered
          const constraintTypesToCheck = ['federalWetlands', 'localWetlands', 'floodlands', 'waterBodies', 'buildings', 'roads', 'transmission', 'treeCanopy', 'exclusion'];
          for (const ct of constraintTypesToCheck) {
            const layerId = `constraint-${ct}-layer`;
            const hasLayer = window.mapInstance.getLayer(layerId);
            const typeFeatures = features.filter((f: any) => f.properties?.constraintType === ct);
            if (!hasLayer && typeFeatures.length > 0) {
              console.log(`Adding missed ${ct} layer from final result (${typeFeatures.length} features)`);
              addConstraintLayerToMap(ct, { type: 'FeatureCollection', features: typeFeatures });
              setCompletedConstraints((prev: any) => ({ ...prev, [ct]: { type: 'FeatureCollection', features: typeFeatures } }));
            }
          }
        } else {
          console.log('Using fallback mode - creating all layers');
          
          // Fallback mode: create all layers (for browsers without streaming support)
          const constraintSource = window.mapInstance.getSource('constraint-source') as mapboxgl.GeoJSONSource;
          if (constraintSource) {
            constraintSource.setData({
              type: 'FeatureCollection',
              features,
            });
          } else {
            // Clear any existing constraint layers before creating new ones
            removeLayersUsingSource(window.mapInstance, 'constraint-source');

            if (window.mapInstance.getSource('constraint-source')) {
              window.mapInstance.removeSource('constraint-source');
            }

            // Create layers (same logic as before but with error handling)
            window.mapInstance.addSource('constraint-source', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features },
              // Add optimization for large datasets
              ...(features.length > 5000 && {
                promoteId: 'id',
                tolerance: 0.375, // Simplify geometry for performance
                buffer: 64,
                lineMetrics: false
              })
            });

            // Add all constraint layers (keeping existing layer creation logic)
            window.mapInstance.addLayer({
              id: 'constraint-buildable-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'buildable'],
              paint: { 'fill-color': '#FF8C00', 'fill-opacity': 0.5 },
              layout: { 'visibility': 'visible' }
            });

            window.mapInstance.addLayer({
              id: 'constraint-buildable-outline',
              type: 'line', 
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'buildable'],
              paint: { 'line-color': '#FF8C00', 'line-width': 2 },
            });
            // store buildable features for BESS endpoint usage
            const buildableFeaturesFallback = features.filter((f: any) => f.properties?.constraintType === 'buildable');
            setBuildableGeojson({ type: 'FeatureCollection', features: buildableFeaturesFallback });

            window.mapInstance.addLayer({
              id: 'constraint-wetland-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['in', ['get', 'constraintType'], ['literal', ['wetland', 'localWetlands', 'federalWetlands']]],
              paint: {
                'fill-color':['get', 'fillColor'],
                'fill-opacity': ['get', 'fillOpacity'],
              },
            });

            window.mapInstance.addLayer({
              id: 'constraint-floodland-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'floodlands'],  // Changed to plural
              paint: {
                'fill-color': ['get', 'fillColor'],
                'fill-opacity': ['get', 'fillOpacity'],
              },
            });

            window.mapInstance.addLayer({
              id: 'constraint-buildings-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'buildings'],
              paint: {
                'fill-color': ['get', 'fillColor'],
                'fill-opacity': ['get', 'fillOpacity'],
              },
            });

            window.mapInstance.addLayer({
              id: 'constraint-roads-layer',
              type: 'line',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'roads'],
              paint: {
                'line-color': ['get', 'strokeColor'],
                'line-width': ['get', 'strokeWidth'],
                'line-opacity': ['get', 'strokeOpacity'],
              },
            });

            // Add transmission lines layer
            window.mapInstance.addLayer({
              id: 'constraint-transmission-layer',
              type: 'line',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'transmission'],
              paint: {
                'line-color': ['get', 'strokeColor'],
                'line-width': ['get', 'strokeWidth'],
                'line-opacity': ['get', 'strokeOpacity'],
              },
            });

            window.mapInstance.addLayer({
              id: 'constraint-waterBodies-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'waterBodies'],
              paint: {
                'fill-color': ['get', 'fillColor'],
                'fill-opacity': ['get', 'fillOpacity'],
              },
            });

            window.mapInstance.addLayer({
              id: 'constraint-treeCanopy-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'treeCanopy'],
              paint: {
                'fill-color': ['get', 'fillColor'],
                'fill-opacity': ['get', 'fillOpacity'],
              },
            });

            window.mapInstance.addLayer({
              id: 'constraint-exclusion-layer',
              type: 'fill',
              source: 'constraint-source',
              filter: ['==', ['get', 'constraintType'], 'exclusion'],
              paint: {
                'fill-color': ['get', 'fillColor'],
                'fill-opacity': ['get', 'fillOpacity'],
              },
            });
          }
        }
      } catch (mapError) {
        console.error('Error rendering constraint map to Mapbox:', mapError);
        toast.error('Constraint map generated but failed to render on map. Please try refreshing.');
        // Still show results tab even if map rendering fails
      }

      setActiveConstraintTab('results');
      
      // Update AOI checksum
      const currentChecksum = calculateAOIChecksum(aoiFeatures);
      setAoiFeaturesChecksum(currentChecksum);
      
      // Track successful constraint generation
      analyticsService.trackEvent('constraint_generation_completed', {
        project_id: projectId,
        feature_count: features.length,
        ...(constraintData && {
          buildable_area_percentage: safePercentFixed(constraintData.areasAcres.buildable, constraintData.areasAcres.boundary, 2),
          total_area: safeFixed(constraintData.areasAcres.boundary, 2),
          buildable_area: safeFixed(constraintData.areasAcres.buildable, 2)
        })
      });

      toast.success(`Constraint map generated successfully! Processed ${features.length} features.`);

    } catch (error) {
      clearTimeout(timeoutId);
      if (isStreamStale()) {
        return;
      }

      console.error('Error generating constraint map:', error);
      
      // Provide more specific error messages
      let errorMessage = 'Failed to generate constraint map';
      if (error instanceof Error) {
        if (error.name === 'AbortError') {
          errorMessage = 'Generation timed out. Please try with a smaller area or contact support.';
        } else if (error.message.includes('timeout')) {
          errorMessage = 'Generation timed out due to large area size. Please try with a smaller area.';
        } else if (error.message.includes('memory') || error.message.includes('too large')) {
          errorMessage = 'Area too large to process. Please try with a smaller area.';
        } else {
          errorMessage = 'Failed to generate constraint map. Please try again.';
        }
      }
      
      // Track constraint generation error
      analyticsService.trackError('constraint_generation_failed', errorMessage, {
        project_id: projectId,
        error_type: error instanceof Error ? error.name : 'unknown',
        is_timeout: error instanceof Error && (error.name === 'AbortError' || error.message.includes('timeout'))
      });

      toast.error(errorMessage);
    } finally {
      clearTimeout(timeoutId);
      constraintStreamAbortRef.current = null;
      if (!constraintStreamClosedRef.current) {
        setIsGeneratingConstraints(false);
        setShowStatusPanel(false);
        setConstraintStatuses({});
        setGenerationProgress({ progress: 0, step: '', message: '' });
      }
    }
  };

  // Generate the constraint map through the streaming route (it also saves it to the project)
  const handleGenerateConstraintMap = async () => {
    // Track constraint generation start
    analyticsService.trackEvent('constraint_generation_started', {
      project_id: projectId,
      selected_constraints: Object.entries(constraintSelections)
        .filter(([, value]) => value)
        .map(([key]) => key),
      has_streaming_support: typeof ReadableStream !== 'undefined' && typeof TextDecoder !== 'undefined'
    });

    return handleGenerateConstraintMapStreaming();
  };

  // Function to capture constraint map screenshot

  const isBasicPlan =
    !user?.subscription?.planType || user.subscription.planType === 'basic';

  // Function to export constraint map as KML
  const handleExportKML = async () => {
    if (isBasicPlan) {
      return;
    }

    try {
      setIsExportingKML(true);
      console.log('Exporting constraint map as KML...');
      
      // Check if constraint data exists
      if (!constraintData) {
        toast.error('No constraint map data available. Please generate the constraint map first.');
        return;
      }
      
      const baseUrl = import.meta.env.VITE_API_BASE_URL;
      const { auth } = await import('@/lib/firebase');
      const token = await auth.currentUser?.getIdToken();
      
      const response = await fetch(`${baseUrl}/geoprocessing/constraint-map/${projectId}/export-kml`, {
        method: 'POST',
        headers: {
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        if (response.status === 403) {
          let detail =
            'KML export is not included on the Basic plan. Upgrade to Pro or higher to download the constraint map.';
          try {
            const parsed = JSON.parse(errorText);
            if (typeof parsed?.detail === 'string' && parsed.detail) {
              detail = parsed.detail;
            }
          } catch {
            if (errorText) detail = errorText;
          }
          toast.warning(detail);
          return;
        }
        throw new Error(`Failed to export KML: ${response.status} ${errorText}`);
      }

      // Get filename from response headers
      const contentDisposition = response.headers.get('Content-Disposition');
      let filename = kmzFilename(projectName || '');
      if (contentDisposition) {
        // Prefer the RFC 5987 filename* (exact project name), then quoted/unquoted
        const encodedMatch = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
        const quotedMatch = contentDisposition.match(/filename="([^"]+)"/);
        const unquotedMatch = contentDisposition.match(/filename=([^;]+)/);
        let decodedName: string | null = null;
        if (encodedMatch && encodedMatch[1]) {
          try {
            decodedName = decodeURIComponent(encodedMatch[1].trim());
          } catch {
            // Malformed percent-encoding: fall back to the plain filename
          }
        }
        if (decodedName) {
          filename = decodedName;
        } else if (quotedMatch && quotedMatch[1]) {
          filename = quotedMatch[1];
        } else if (unquotedMatch && unquotedMatch[1]) {
          filename = unquotedMatch[1].trim();
        }
      }

      // Create blob and download
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      toast.success('Constraint map exported as KMZ successfully!');
      
      // Track export event
      analyticsService.trackEvent('constraint_map_kml_exported', {
        project_id: projectId,
        has_constraint_data: !!constraintData,
        format: 'kmz',
        buildable_area_percentage: constraintData ? 
          safePercentFixed(constraintData.areasAcres.buildable, constraintData.areasAcres.boundary, 2) : 
          undefined
      });

    } catch (error) {
      console.error('Error exporting KML:', error);
      toast.error('Failed to export constraint map as KMZ. Please try again.');
      
      // Track export error
      analyticsService.trackError('constraint_map_kml_export_failed', error instanceof Error ? error.message : 'Unknown error', {
        project_id: projectId
      });
    } finally {
      setIsExportingKML(false);
    }
  };

  // Function to prepare constraint map data for report

  const prepareReportGeneration = async () => {
    // Track report view
    analyticsService.trackEvent('report_view_initiated', {
      project_id: projectId,
      has_constraint_data: !!constraintData,
      buildable_area_percentage: constraintData ? 
        safePercentFixed(constraintData.areasAcres.buildable, constraintData.areasAcres.boundary, 2) : 
        undefined
    });

    // Best-effort: persist the latest layout for report consumption
    try {
      const latest = previewLayoutRef.current || bessLayoutGeojson;
      if (hasBessLayout && latest && (!isLayoutOutsideAOI && isWithinAOI(latest))) {
        const baseUrl = import.meta.env.VITE_API_BASE_URL;
        const { auth } = await import('@/lib/firebase');
        const token = await auth.currentUser?.getIdToken();
        if (projectId) {
          await fetch(`${baseUrl}/bess/layout/save`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              project_id: projectId,
              layout_geojson: latest,
              params: {
                round_trip_efficiency_pct: roundTripEfficiencyPct,
                unit_dimensions_mm: { width_mm: unitWidthMm, depth_mm: unitDepthMm, height_mm: unitHeightMm },
                energy_requirement_mw: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
                energy_buffer_pct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
                energy_per_container_mwh: energyPerContainerMWh,
                energy_backup_mwh: energyBackupMWh,
                total_containers: numContainers,
              },
            }),
          });
          console.info('[BESS Save] Persisted edited layout to backend cache before viewing report');
          // Invalidate any stale Battery Sizing screenshot so report re-captures with latest layout
          try {
            await idbDeleteScreenshot(projectId, 'battery_sizing');
          } catch {}
          try {
            removeSectionScreenshot('battery_sizing');
          } catch {}
        }
      }
    } catch (e) {
      console.warn('[BESS Save] Failed to persist edited layout before viewing report', e);
    }

    // Hide BESS layers when leaving map workflow and opening report page
    try {
      if(includesBess){
        setIsEditingLayout(false);
        try { (window.mapInstance as any)?.dragPan?.enable(); } catch {}
        const pointLayerId = 'bess-connection-point-layer';
        const pointSourceId = 'bess-connection-point-source';
        const layoutSourceId = 'bess-layout-source';
        const layoutLayers = [
          'bess-cores-fill', 'bess-cores-outline', 'bess-roads-fill', 'bess-fence-line',
          'bess-pcs-fill', 'bess-pcs-outline',
          'bess-transformer-fill', 'bess-transformer-outline',
          'bess-switchgear-fill', 'bess-switchgear-outline',
          'bess-control-building-fill', 'bess-control-building-outline',
          'bess-containment-fill', 'bess-containment-outline',
          'bess-labels'
        ];
        const handleSourceId = 'bess-layout-handle-source';
        const handleLayerId = 'bess-layout-handle-layer';
        const handleIconLayerId = 'bess-layout-handle-icon';
        const rotateHandleSourceId = 'bess-layout-rotate-handle-source';
        const rotateHandleBgLayerId = 'bess-layout-rotate-handle-bg-layer';
        const rotateHandleIconLayerId = 'bess-layout-rotate-handle-icon-layer';
  
        try { if (window.mapInstance?.getLayer(pointLayerId)) window.mapInstance.removeLayer(pointLayerId); } catch {}
        try { if (window.mapInstance?.getSource(pointSourceId)) window.mapInstance.removeSource(pointSourceId); } catch {}
        layoutLayers.forEach(id => {
          try { if (window.mapInstance?.getLayer(id)) window.mapInstance.removeLayer(id); } catch {}
        });
        try { if (window.mapInstance?.getSource(layoutSourceId)) window.mapInstance.removeSource(layoutSourceId); } catch {}
        try { if (window.mapInstance?.getLayer(handleLayerId)) window.mapInstance.removeLayer(handleLayerId); } catch {}
        try { if (window.mapInstance?.getLayer(handleIconLayerId)) window.mapInstance.removeLayer(handleIconLayerId); } catch {}
        try { if (window.mapInstance?.getLayer('bess-layout-handle-label')) window.mapInstance.removeLayer('bess-layout-handle-label'); } catch {}
        try { if (window.mapInstance?.getSource(handleSourceId)) window.mapInstance.removeSource(handleSourceId); } catch {}
        try { if (window.mapInstance?.getLayer(rotateHandleBgLayerId)) window.mapInstance.removeLayer(rotateHandleBgLayerId); } catch {}
        try { if (window.mapInstance?.getLayer(rotateHandleIconLayerId)) window.mapInstance.removeLayer(rotateHandleIconLayerId); } catch {}
        try { if (window.mapInstance?.getLayer('bess-layout-rotate-handle-label')) window.mapInstance.removeLayer('bess-layout-rotate-handle-label'); } catch {}
        try { if (window.mapInstance?.getSource(rotateHandleSourceId)) window.mapInstance.removeSource(rotateHandleSourceId); } catch {}
      } 
    }catch {
      console.log("Error Removing layers from map")
    }
    
  };

  const handleViewReport = async () => {
    await prepareReportGeneration();
    setShowSectionModal(true);
  };

  const fetchReportJobs = React.useCallback(async () => {
    if (!projectId) return;
    setReportJobsLoading(true);
    try {
      const { data } = await api.get<
        Array<{
          id: string;
          status: string;
          created_at: string | null;
          completed_at: string | null;
          has_pdf: boolean;
          has_docx: boolean;
          report_name?: string | null;
          error_message?: string | null;
          can_retry?: boolean;
        }>
      >('/reports/jobs', {
        params: { project_id: projectId },
      });
      setReportJobs(
        Array.isArray(data)
          ? data.map((j) => ({
              ...j,
              report_name: j.report_name ?? null,
            }))
          : []
      );
    } catch {
      setReportJobs([]);
    } finally {
      setReportJobsLoading(false);
    }
  }, [projectId]);

  React.useEffect(() => {
    fetchReportJobs();
  }, [fetchReportJobs]);

  // Changes to one job update its row in place; the full list loads once per project.
  const patchReportJob = React.useCallback((jobId: string, patch: Partial<(typeof reportJobs)[number]>) => {
    setReportJobs((prev) => prev.map((job) => (job.id === jobId ? { ...job, ...patch } : job)));
  }, []);

  const reportJobRows = React.useMemo(
    () =>
      reportJobs.map((job) => {
        const dateStr = job.completed_at || job.created_at;
        return {
          job,
          timeLabel: dateStr ? new Date(dateStr).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '',
          nameLabel: job.report_name?.trim() ? job.report_name.trim() : 'No name',
          canView: isViewableStatus(job.status),
        };
      }),
    [reportJobs]
  );

  // Resume tracking an in-flight job (e.g. new tab, or refresh) while only one active job per project is allowed server-side.
  React.useEffect(() => {
    if (pendingJobId || isSubmittingJob) return;
    const maxTrackMs = 3 * 60 * 60 * 1000;
    const active = reportJobs.find((j) => {
      if (j.status !== 'queued' && j.status !== 'processing') return false;
      const raw = j.created_at;
      if (!raw) return true;
      const t = Date.parse(raw);
      if (Number.isNaN(t)) return true;
      return Date.now() - t < maxTrackMs;
    });
    if (!active?.id) return;
    setPendingJobId(active.id);
    const name = active.report_name?.trim();
    if (name) setLastRequestedReportName(name);
  }, [reportJobs, pendingJobId, isSubmittingJob]);

  React.useEffect(() => {
    if (!pendingJobId || !jobStatus) return;

    setReportJobs((prev) =>
      prev.map((job) => (job.id === pendingJobId ? { ...job, status: jobStatus.status } : job))
    );

    if (isViewableStatus(jobStatus.status)) {
      const showCompletionToast = isReportJobPushOriginForThisTab(pendingJobId);
      unregisterReportJobPushOrigin(pendingJobId);
      patchReportJob(pendingJobId, {
        status: jobStatus.status,
        completed_at: new Date().toISOString(),
        error_message: jobStatus.warning ?? null,
        can_retry: false,
      });
      setPendingJobId(null);
      setLastRequestedSections([]);
      setLastRequestedReportName('');
      isPaymentRequired.current = false
      if (showCompletionToast) {
        flashReportReadyTitleForOriginator('Report generated');
        if (jobStatus.status === 'completed_with_warnings') {
          toast.warning(`Report generated with warnings. ${jobStatus.warning ?? ''}`.trim());
        } else {
          toast.success('Report generated successfully');
        }
      }
      return;
    }

    if (jobStatus.status === 'failed' || jobStatus.status === 'cancelled') {
      const showFailureToast = isReportJobPushOriginForThisTab(pendingJobId);
      unregisterReportJobPushOrigin(pendingJobId);
      if (showFailureToast) {
        if (jobStatus.status === 'cancelled') {
          toast.info('Report cancelled. You were not charged.');
        } else {
          toast.error(jobStatus.error || jobStatus.message || 'Report generation failed');
        }
      }
      patchReportJob(pendingJobId, {
        status: jobStatus.status,
        completed_at: new Date().toISOString(),
        error_message: jobStatus.error || jobStatus.message || null,
        can_retry: !!jobStatus.canRetry,
      });
      setPendingJobId(null);
      setLastRequestedReportName('');
      return;
    }
  }, [patchReportJob, jobStatus, pendingJobId]);

  const handleCancelReportJob = async (jobId: string) => {
    setJobActionBusy(`cancel-${jobId}`);
    try {
      await cancelReportJob(jobId);
      toast.info('Cancelling the report…');
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? 'Could not cancel the report');
    } finally {
      setJobActionBusy(null);
    }
  };

  const handleRetryReportJob = async (jobId: string) => {
    if (isSubmittingJob || (pendingJobId && !jobStaleAbandoned)) return;
    setJobActionBusy(`retry-${jobId}`);
    try {
      const newId = await retryReportJob(jobId);
      if (newId) {
        registerReportJobPushOrigin(newId);
        setPendingJobId(newId);
        // The retry replaces the failed job in the list (the server hides retried jobs).
        setReportJobs((prev) => {
          const old = prev.find((j) => j.id === jobId);
          const rest = prev.filter((j) => j.id !== jobId && j.id !== newId);
          return [{
            id: newId, status: 'queued', created_at: new Date().toISOString(), completed_at: null,
            has_pdf: false, has_docx: false, report_name: old?.report_name ?? null,
          }, ...rest];
        });
      }
    } catch (err: any) {
      const res = err?.response;
      if (res?.status === 402) {
        isPaymentRequired.current = true;
        if (res?.data?.requires_credits) {
          setCurrentCredits(res.data.credits_available || 0);
          setShowCreditTopUpModal(true);
        } else {
          setShowReportPaymentModal(true);
        }
      } else {
        toast.error(res?.data?.detail ?? 'Could not retry the report');
      }
    } finally {
      setJobActionBusy(null);
    }
  };

  const handleDownloadReportExport = async (jobId: string, format: 'pdf' | 'docx') => {
    const key = `${jobId}-${format}`;
    setDownloadingExport(key);
    try {
      const safeProjectName = (projectName || 'project')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      const safeProjectType = (projectType || 'report')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      const filename = `${safeProjectName}_${safeProjectType}_EPSA_report.${format}`;
      const { data } = await api.get<{ download_url: string }>(`/reports/jobs/${jobId}/download`, {
        params: { format, filename },
      });
      if (data?.download_url) {
        window.location.assign(data.download_url);
      } else {
        toast.error('Download link not available');
      }
    } catch (err: any) {
      const msg = err?.response?.data?.detail ?? err?.message ?? 'Download failed';
      toast.error(typeof msg === 'string' ? msg : 'Download failed');
    } finally {
      setDownloadingExport(null);
    }
  };

  const handleGenerateReport = async (selectedSections: string[], reportName: string) => {
    if (!projectId) return;
    if (isSubmittingJob || (pendingJobId && !jobStaleAbandoned)) return;
    if (!Array.isArray(selectedSections) || selectedSections.length === 0) return;
    if (isPaymentRequired.current) return;
    const trimmedName = reportName.trim();
    if (!trimmedName) return;

    setShowSectionModal(false);
    setIsSubmittingJob(true);
    setLastRequestedSections(selectedSections);
    setLastRequestedReportName(trimmedName);

    try {
      await syncFcmTokenWhenPermissionGranted();
      const notifyFp = getStoredFcmFingerprint();
      const { data } = await api.post('/reports/jobs', {
        project_id: projectId,
        selected_sections: selectedSections,
        project_type: projectType || 'solar',
        report_name: trimmedName,
        ...(notifyFp ? { notify_fcm_fingerprint: notifyFp } : {}),
      });

      const jobId = data?.job_id as string | undefined;
      if (!jobId) throw new Error('No job_id returned');

      registerReportJobPushOrigin(jobId);
      setPendingJobId(jobId);

      setReportJobs((prev) => {
        if (prev.some((j) => j.id === jobId)) return prev;
        const nowIso = new Date().toISOString();
        return [
          {
            id: jobId,
            status: 'queued',
            created_at: nowIso,
            completed_at: null,
            has_pdf: false,
            has_docx: false,
            report_name: trimmedName,
          },
          ...prev,
        ];
      });
    } catch (err: any) {
      const res = err?.response;
      if (res?.status === 409) {
        const existingId = res?.data?.existing_job_id;
        if (typeof existingId === 'string' && existingId) {
          setPendingJobId(existingId);
          void fetchReportJobs();
          toast.info('A report is already generating for this project. Showing progress.');
          return;
        }
        toast.error(
          typeof res?.data?.detail === 'string'
            ? res.data.detail
            : 'A report is already being generated for this project.'
        );
        return;
      }
      if (res?.status === 402) {
        const data = res?.data ?? {};
        isPaymentRequired.current = true;
        if (data.requires_credits) {
          setCurrentCredits(data.credits_available || 0);
          setShowCreditTopUpModal(true);
        } else {
          setShowReportPaymentModal(true);
        }
        return;
      }
      toast.error(res?.data?.detail || res?.data?.message || (err?.message ?? 'Failed to start report'));
    } finally {
      setIsSubmittingJob(false);
    }
  };

  const handleEmbeddedPaymentComplete = React.useCallback(() => {
    setShowEmbeddedCheckout(false);
    isPaymentRequired.current = false
    const sections = lastRequestedSectionsRef.current;
    const name = lastRequestedReportNameRef.current;
    if (Array.isArray(sections) && sections.length > 0 && name.trim()) {
        handleGenerateReport(sections, name.trim());
    }
  }, [handleGenerateReport]);

  // Return [lng, lat] center of a layout FeatureCollection (from bbox of all features)
  const getLayoutCenter = React.useCallback((layoutFc: any): [number, number] | null => {
    if (!layoutFc?.features?.length) return null;
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    const addPoint = (lng: number, lat: number) => {
      if (typeof lng === 'number' && typeof lat === 'number') {
        minLng = Math.min(minLng, lng); minLat = Math.min(minLat, lat);
        maxLng = Math.max(maxLng, lng); maxLat = Math.max(maxLat, lat);
      }
    };
    for (const f of layoutFc.features) {
      const g = f?.geometry;
      if (!g?.coordinates) continue;
      if (g.type === 'Point') {
        addPoint(g.coordinates[0], g.coordinates[1]);
        continue;
      }
      if (g.type === 'LineString') {
        for (const c of g.coordinates) addPoint(c[0], c[1]);
        continue;
      }
      if (g.type === 'Polygon') {
        for (const ring of g.coordinates) {
          for (const c of ring) addPoint(c[0], c[1]);
        }
        continue;
      }
      if (g.type === 'MultiPolygon') {
        for (const poly of g.coordinates) {
          for (const ring of poly) {
            for (const c of ring) addPoint(c[0], c[1]);
          }
        }
      }
    }
    if (minLng === Infinity) return null;
    return [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
  }, []);

   // Show a draggable handle at layout centroid when edit mode is ON
   React.useEffect(() => {
     const map = window.mapInstance;
     if (!map) return;
     const HANDLE_SOURCE_ID = 'bess-layout-handle-source';
     const HANDLE_LAYER_ID = 'bess-layout-handle-layer';
    const HANDLE_ICON_ID = 'bess-layout-handle-icon';
    const ROTATE_SOURCE_ID = 'bess-layout-rotate-handle-source';
    const ROTATE_LAYER_BG_ID = 'bess-layout-rotate-handle-bg-layer';
    const ROTATE_LAYER_ICON_ID = 'bess-layout-rotate-handle-icon-layer';
 
     const removeHandle = () => {
      try { console.info('[BESS Edit] Removing handle'); } catch {}
       try { if (map.getLayer(HANDLE_LAYER_ID)) map.removeLayer(HANDLE_LAYER_ID); } catch {}
      try { if (map.getLayer(HANDLE_ICON_ID)) map.removeLayer(HANDLE_ICON_ID); } catch {}
      try { if (map.getLayer('bess-layout-handle-label')) map.removeLayer('bess-layout-handle-label'); } catch {}
       try { if (map.getSource(HANDLE_SOURCE_ID)) map.removeSource(HANDLE_SOURCE_ID); } catch {}
      try { if (map.getLayer(ROTATE_LAYER_BG_ID)) map.removeLayer(ROTATE_LAYER_BG_ID); } catch {}
      try { if (map.getLayer(ROTATE_LAYER_ICON_ID)) map.removeLayer(ROTATE_LAYER_ICON_ID); } catch {}
      try { if (map.getLayer('bess-layout-rotate-handle-label')) map.removeLayer('bess-layout-rotate-handle-label'); } catch {}
      try { if (map.getSource(ROTATE_SOURCE_ID)) map.removeSource(ROTATE_SOURCE_ID); } catch {}
     };
 
     if (isEditingLayout && hasBessLayout && bessLayoutGeojson) {
       // Compute centroid: prefer fence bbox center; fallback to overall bbox center
       let center: [number, number] | null = null;
       try {
         const fence = (bessLayoutGeojson.features || []).find((f: any) => f?.properties?.type === 'fence' && f?.geometry);
         if (fence?.geometry) {
           const b = turf.bbox(fence as any);
           center = [ (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 ];
          console.info('[BESS Edit] Handle center from fence bbox:', center);
         }
       } catch {}
       if (!center) {
         try {
           const b = turf.bbox(bessLayoutGeojson as any);
           center = [ (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 ];
          console.info('[BESS Edit] Handle center from layout bbox:', center);
         } catch {}
       }
 
       if (center) {
        pivotRef.current = center;
         // Recreate handle source/layer at the computed center
         removeHandle();
         try {
          console.info('[BESS Edit] Adding handle source/layer');
           map.addSource(HANDLE_SOURCE_ID, {
             type: 'geojson',
             data: {
               type: 'FeatureCollection',
               features: [{
                 type: 'Feature',
                 geometry: { type: 'Point', coordinates: center },
                 properties: { id: 'bess_layout_handle' }
               }]
             }
           });
           map.addLayer({
             id: HANDLE_LAYER_ID,
             type: 'circle',
             source: HANDLE_SOURCE_ID,
             paint: {
              // move handle background (matching rotate style)
              'circle-radius': 14,
              'circle-color': '#ffffff',
              'circle-stroke-color': '#6B7280',
              'circle-stroke-width': 2.5,
              'circle-opacity': 0.95
             }
           });
          // Ensure a vector move icon is available; add custom image once
          try {
            const iconName = 'bess-move-icon';
            const ensureIcon = async () => {
              if ((map as any).hasImage && (map as any).hasImage(iconName)) return;
              // Draw a simple 4-arrows "move" glyph on a canvas, export as ImageBitmap
              const size = 64;
              const canvas = document.createElement('canvas');
              canvas.width = size;
              canvas.height = size;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.clearRect(0, 0, size, size);
                ctx.fillStyle = '#111827';
                ctx.strokeStyle = '#111827';
                ctx.lineWidth = 6;
                const c = size / 2;
                const arm = 14;
                const head = 10;
                // Draw cross
                ctx.beginPath();
                ctx.moveTo(c - arm, c);
                ctx.lineTo(c + arm, c);
                ctx.moveTo(c, c - arm);
                ctx.lineTo(c, c + arm);
                ctx.stroke();
                // Arrowheads (left, right, up, down)
                const tri = (pts: [number, number][]) => {
                  ctx.beginPath();
                  ctx.moveTo(pts[0][0], pts[0][1]);
                  ctx.lineTo(pts[1][0], pts[1][1]);
                  ctx.lineTo(pts[2][0], pts[2][1]);
                  ctx.closePath();
                  ctx.fill();
                };
                tri([[c - arm - head, c], [c - arm, c - 6], [c - arm, c + 6]]);
                tri([[c + arm + head, c], [c + arm, c - 6], [c + arm, c + 6]]);
                tri([[c, c - arm - head], [c - 6, c - arm], [c + 6, c - arm]]);
                tri([[c, c + arm + head], [c - 6, c + arm], [c + 6, c + arm]]);
                const bitmap = await createImageBitmap(canvas);
                (map as any).addImage(iconName, bitmap, { pixelRatio: 2 });
              }
            };
            ensureIcon().then(() => {
              // Add symbol layer using the icon
              try {
                map.addLayer({
                  id: HANDLE_ICON_ID,
                  type: 'symbol',
                  source: HANDLE_SOURCE_ID,
                  layout: {
                    'icon-image': iconName,
                    'icon-size': 0.6,
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    'icon-offset': [0, 0],
                  }
                });
                // Ensure icon is above the circle
                try { map.moveLayer(HANDLE_LAYER_ID); } catch {}
                try { map.moveLayer(HANDLE_ICON_ID); } catch {}
              } catch {}
            });
          } catch {}
          // Add text label below move handle
          try {
            map.addLayer({
              id: 'bess-layout-handle-label',
              type: 'symbol',
              source: HANDLE_SOURCE_ID,
              layout: {
                'text-field': 'Move',
                'text-size': 12,
                'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
                'text-allow-overlap': true,
                'text-ignore-placement': true,
                'text-offset': [0, 1.6],
                'text-anchor': 'top',
              },
              paint: {
                'text-color': '#111827',
                'text-halo-color': '#ffffff',
                'text-halo-width': 0.6,
              }
            });
            // Keep label above icon
            try { map.moveLayer('bess-layout-handle-label'); } catch {}
          } catch {}

          // Add rotation handle at the edge of the fence line (nearest point to center).
          try {
            let rotateCoord: [number, number] | null = null;
            try {
              const fenceFeat = (bessLayoutGeojson.features || []).find((f: any) => f?.properties?.type === 'fence' && f?.geometry);
              if (fenceFeat?.geometry) {
                const nearest = turf.nearestPointOnLine(fenceFeat as any, turf.point(center as any));
                if (nearest?.geometry?.coordinates) {
                  rotateCoord = nearest.geometry.coordinates as [number, number];
                }
              }
            } catch {}
            // Fallback to a fixed pixel offset east if fence not available
            if (!rotateCoord) {
              const pt = map.project(center as any);
              const offsetPx = 40; // 40px to the right
              const rotatedLngLat = (map as any).unproject({ x: pt.x + offsetPx, y: pt.y });
              rotateCoord = [rotatedLngLat.lng, rotatedLngLat.lat];
            }
            console.info('[BESS Edit] Adding rotate handle at', rotateCoord);
            map.addSource(ROTATE_SOURCE_ID, {
              type: 'geojson',
              data: {
                type: 'FeatureCollection',
                features: [{
                  type: 'Feature',
                  geometry: { type: 'Point', coordinates: rotateCoord as [number, number] },
                  properties: { id: 'bess_layout_rotate_handle' }
                }]
              }
            });
            // Rotation handle as button with rotation icon
            map.addLayer({
              id: ROTATE_LAYER_BG_ID,
              type: 'circle',
              source: ROTATE_SOURCE_ID,
              paint: {
                'circle-radius': 14,
                'circle-color': '#ffffff',
                'circle-stroke-color': '#6B7280', // gray-500
                'circle-stroke-width': 2.5,
                'circle-opacity': 0.95
              }
            });
            map.addLayer({
              id: ROTATE_LAYER_ICON_ID,
              type: 'symbol',
              source: ROTATE_SOURCE_ID,
              layout: {
                'text-field': '↻',
                'text-size': 16,
                'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
                'text-allow-overlap': true,
                'text-ignore-placement': true,
                'text-offset': [0, 0],
                'text-anchor': 'center',
              },
              paint: {
                'text-color': '#111827',
                'text-halo-color': '#ffffff',
                'text-halo-width': 0.25
              }
            });
            try { map.moveLayer(ROTATE_LAYER_ICON_ID); } catch {}
           // Add text label below rotate handle
           try {
             map.addLayer({
               id: 'bess-layout-rotate-handle-label',
               type: 'symbol',
               source: ROTATE_SOURCE_ID,
               layout: {
                 'text-field': 'Rotate',
                 'text-size': 12,
                 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
                 'text-allow-overlap': true,
                 'text-ignore-placement': true,
                 'text-offset': [0, 1.6],
                 'text-anchor': 'top',
               },
               paint: {
                 'text-color': '#111827',
                 'text-halo-color': '#ffffff',
                 'text-halo-width': 0.6,
               }
             });
             try { map.moveLayer('bess-layout-rotate-handle-label'); } catch {}
           } catch {}
          } catch (e) {
            console.warn('[BESS Edit] Failed to add rotation handle', e);
          }
         } catch {}
      } else {
        console.warn('[BESS Edit] Could not compute handle center. Handle will not be shown.');
       }
     } else {
      console.info('[BESS Edit] Edit off or no layout; removing handle.');
       removeHandle();
     }
 
     return () => { removeHandle(); };
  }, [isEditingLayout, hasBessLayout]);

  // Helpers to translate a GeoJSON FeatureCollection by delta lon/lat
  const translateCoords = React.useCallback((coords: any, dlon: number, dlat: number): any => {
    if (!coords) return coords;
    if (typeof coords[0] === 'number') {
      return [coords[0] + dlon, coords[1] + dlat, ...(coords.length > 2 ? [coords[2]] : [])];
    }
    return coords.map((c: any) => translateCoords(c, dlon, dlat));
  }, []);

  const translateFeatureCollection = React.useCallback((fc: any, dlon: number, dlat: number) => {
    if (!fc || fc.type !== 'FeatureCollection') return fc;
    const features = (fc.features || []).map((f: any) => {
      const geom = f.geometry;
      if (!geom) return f;
      const translated = { ...geom, coordinates: translateCoords(geom.coordinates, dlon, dlat) };
      return { ...f, geometry: translated };
    });
    return { ...fc, features };
  }, [translateCoords]);

  // Validate candidate layout is within AOI boundary (if available)
  const isWithinAOI = React.useCallback((fc: any): boolean => {
    const aoi = aoiBoundaryUnionRef.current;
    if (!aoi) return true; // if no AOI, allow
    try {
      const bAoi = turf.bbox(aoi as any);
      const bCand = turf.bbox(fc as any);
      // Quick bbox containment
      if (bCand[0] < bAoi[0] || bCand[1] < bAoi[1] || bCand[2] > bAoi[2] || bCand[3] > bAoi[3]) {
        return false;
      }
    } catch {}
    try {
      const feats = (fc?.features || []) as any[];
      for (const f of feats) {
        const g = f?.geometry;
        if (!g) continue;
        const t = g.type;
        if (t === 'Polygon' || t === 'MultiPolygon') {
          if (!turf.booleanWithin({ type: 'Feature', geometry: g, properties: {} } as any, aoi as any)) {
            return false;
          }
        }
      }
      return true;
    } catch {
      return true;
    }
  }, []);

  // Apply red styling when outside AOI, revert when valid
  React.useEffect(() => {
    const map = window.mapInstance;
    if (!map || !includesBess) return;
    const setPaint = (layer: string, prop: string, val: any) => { try { (map as any).setPaintProperty(layer, prop as any, val as any); } catch {} };
    if (isLayoutOutsideAOI) {
      // Fill layers to red
      setPaint('bess-cores-fill', 'fill-color', '#ef4444');
      setPaint('bess-cores-fill', 'fill-opacity', 0.55);
      setPaint('bess-roads-fill', 'fill-color', '#ef4444');
      setPaint('bess-roads-fill', 'fill-opacity', 0.25);
      setPaint('bess-pcs-fill', 'fill-color', '#ef4444');
      setPaint('bess-transformer-fill', 'fill-color', '#ef4444');
      setPaint('bess-switchgear-fill', 'fill-color', '#ef4444');
      setPaint('bess-control-building-fill', 'fill-color', '#ef4444');
      setPaint('bess-containment-fill', 'fill-color', '#ef4444');
      // Outlines to darker red
      setPaint('bess-cores-outline', 'line-color', '#b91c1c');
      setPaint('bess-pcs-outline', 'line-color', '#b91c1c');
      setPaint('bess-transformer-outline', 'line-color', '#b91c1c');
      setPaint('bess-switchgear-outline', 'line-color', '#b91c1c');
      setPaint('bess-control-building-outline', 'line-color', '#b91c1c');
      setPaint('bess-containment-outline', 'line-color', '#b91c1c');
      // Fence to red dashes
      setPaint('bess-fence-line', 'line-color', '#b91c1c');
    } else {
      // Revert to default palette
      setPaint('bess-cores-fill', 'fill-color', '#2563EB');
      setPaint('bess-cores-fill', 'fill-opacity', 0.6);
      setPaint('bess-roads-fill', 'fill-color', '#6B7280');
      setPaint('bess-roads-fill', 'fill-opacity', 0.4);
      setPaint('bess-pcs-fill', 'fill-color', '#F97316');
      setPaint('bess-transformer-fill', 'fill-color', '#EAB308');
      setPaint('bess-switchgear-fill', 'fill-color', '#A855F7');
      setPaint('bess-control-building-fill', 'fill-color', '#14B8A6');
      setPaint('bess-containment-fill', 'fill-color', '#38BDF8');

      setPaint('bess-cores-outline', 'line-color', '#1E40AF');
      setPaint('bess-pcs-outline', 'line-color', '#EA580C');
      setPaint('bess-transformer-outline', 'line-color', '#CA8A04');
      setPaint('bess-switchgear-outline', 'line-color', '#9333EA');
      setPaint('bess-control-building-outline', 'line-color', '#0D9488');
      setPaint('bess-containment-outline', 'line-color', '#0284C7');

      setPaint('bess-fence-line', 'line-color', '#10B981');
    }
  }, [isLayoutOutsideAOI]);

  // Show/hide edit handles (move + rotate) without removing layers
  const setEditHandlesVisible = React.useCallback((visible: boolean) => {
    const map = window.mapInstance;
    if (!map) return;
    const layerIds = [
      'bess-layout-handle-layer',
      'bess-layout-handle-icon',
      'bess-layout-handle-label',
      'bess-layout-rotate-handle-bg-layer',
      'bess-layout-rotate-handle-icon-layer',
      'bess-layout-rotate-handle-label',
    ];
    layerIds.forEach(id => {
      try { (map as any).setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none'); } catch {}
    });
  }, []);

  // Recompute and update handle positions from a FeatureCollection
  const refreshEditHandlesFromFc = React.useCallback((fc: any) => {
    const map = window.mapInstance;
    if (!map || !fc) return;
    // Recompute center (prefer fence bbox)
    let center: [number, number] | null = null;
    try {
      const fence = (fc.features || []).find((f: any) => f?.properties?.type === 'fence' && f?.geometry);
      if (fence?.geometry) {
        const b = turf.bbox(fence as any);
        center = [ (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 ];
      }
    } catch {}
    if (!center) {
      try {
        const b = turf.bbox(fc as any);
        center = [ (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 ];
      } catch {}
    }
    if (!center) return;
    pivotRef.current = center;
    // Update move handle source
    try {
      const hsrc = map.getSource('bess-layout-handle-source') as mapboxgl.GeoJSONSource;
      if (hsrc?.setData) {
        hsrc.setData({
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            geometry: { type: 'Point', coordinates: center },
            properties: { id: 'bess_layout_handle' }
          }]
        } as any);
      }
    } catch {}
    // Compute rotation handle coord
    let rotateCoord: [number, number] | null = null;
    try {
      const fenceFeat = (fc.features || []).find((f: any) => f?.properties?.type === 'fence' && f?.geometry);
      if (fenceFeat?.geometry) {
        const nearest = turf.nearestPointOnLine(fenceFeat as any, turf.point(center as any));
        if (nearest?.geometry?.coordinates) {
          rotateCoord = nearest.geometry.coordinates as [number, number];
        }
      }
    } catch {}
    if (!rotateCoord) {
      const pt = map.project({ lng: center[0], lat: center[1] } as any);
      const rotatedLngLat = (map as any).unproject({ x: pt.x + 40, y: pt.y });
      rotateCoord = [rotatedLngLat.lng, rotatedLngLat.lat];
    }
    rotateHandleAnchorRef.current = rotateCoord as [number, number];
    // Update rotate handle source
    try {
      const rsrc = map.getSource('bess-layout-rotate-handle-source') as mapboxgl.GeoJSONSource;
      if (rsrc?.setData) {
        rsrc.setData({
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            geometry: { type: 'Point', coordinates: rotateCoord as [number, number] },
            properties: { id: 'bess_layout_rotate_handle' }
          }]
        } as any);
      }
    } catch {}
  }, []);

  // Persist updated layout to cache when edit mode turns OFF (and layout is valid)
  const prevIsEditingLayoutRef = React.useRef<boolean>(false);
  React.useEffect(() => {
    const prev = prevIsEditingLayoutRef.current;
    prevIsEditingLayoutRef.current = isEditingLayout;
    if (prev && !isEditingLayout) {
      // Just toggled from ON -> OFF
      try {
        if (!hasBessLayout) return;
        const latest = previewLayoutRef.current || bessLayoutGeojson;
        if (!latest) return;
        // Skip cache update if currently outside AOI
        if (isLayoutOutsideAOI || !isWithinAOI(latest)) return;

        // Update ONLY the layout in cache; keep other fields intact
        try {
          const raw = localStorage.getItem(BESS_CACHE_KEY);
          const cached = raw ? JSON.parse(raw) : null;
          const next = {
            ...(cached || {}),
            signature: getConstraintSignature(),
            layout: latest,
          };
          localStorage.setItem(BESS_CACHE_KEY, JSON.stringify(next));
          console.info('[BESS Cache] Saved updated layout to cache after edit OFF (layout only)');
        } catch (e) {
          console.warn('[BESS Cache] Failed to write layout to cache', e);
        }

        // Best-effort: persist edited layout to backend cache for report
        (async () => {
          try {
            const baseUrl = import.meta.env.VITE_API_BASE_URL;
            const { auth } = await import('@/lib/firebase');
            const token = await auth.currentUser?.getIdToken();
            if (!projectId) return;
            await fetch(`${baseUrl}/bess/layout/save`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
              },
              body: JSON.stringify({
                project_id: projectId,
                layout_geojson: latest,
                params: {
                  round_trip_efficiency_pct: roundTripEfficiencyPct,
                  unit_dimensions_mm: { width_mm: unitWidthMm, depth_mm: unitDepthMm, height_mm: unitHeightMm },
                  energy_requirement_mw: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
                  energy_buffer_pct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
                  energy_per_container_mwh: energyPerContainerMWh,
                  energy_backup_mwh: energyBackupMWh,
                  total_containers: numContainers,
                },
              }),
            });
            console.info('[BESS Save] Persisted edited layout to backend cache (edit OFF)');
            // Invalidate Battery Sizing screenshot so it reflects edited layout
            try { await idbDeleteScreenshot(projectId, 'battery_sizing'); } catch {}
            try { removeSectionScreenshot('battery_sizing'); } catch {}
          } catch (e) {
            console.warn('[BESS Save] Failed to persist edited layout to backend on edit OFF', e);
          }
        })();
      } catch (e) {
        console.warn('[BESS Cache] Failed to save updated layout on edit OFF', e);
      }
    }
  }, [
    isEditingLayout,
    hasBessLayout,
    bessLayoutGeojson,
    isLayoutOutsideAOI,
    getConstraintSignature,
    isWithinAOI,
    BESS_CACHE_KEY,
  ]);

  // Drag behavior for the center handle to move the entire layout
  React.useEffect(() => {
    const map = window.mapInstance;
    if (!map) return;
    const HANDLE_LAYER_ID = 'bess-layout-handle-layer';
    const HANDLE_ICON_ID = 'bess-layout-handle-icon';
    const LAYOUT_SOURCE_ID = 'bess-layout-source';
    const ROTATE_SOURCE_ID = 'bess-layout-rotate-handle-source';
    const HANDLE_SOURCE_ID = 'bess-layout-handle-source';

    const onMouseEnter = () => {
      if (!isEditingLayout || !hasBessLayout) return;
      console.info('[BESS Drag] mouseenter handle');
      try { map.getCanvas().style.cursor = 'grab'; } catch {}
    };
    const onMouseLeave = () => {
      if (!isEditingLayout || !hasBessLayout || isDraggingLayout) return;
      console.info('[BESS Drag] mouseleave handle');
      try { map.getCanvas().style.cursor = ''; } catch {}
    };

    const onMouseDown = (e: any) => {
      if (!isEditingLayout || !hasBessLayout || !bessLayoutGeojson) return;
      console.info('[BESS Drag] mousedown on handle at', e?.lngLat);
      try {
        e.preventDefault();
        if (e.originalEvent?.preventDefault) e.originalEvent.preventDefault();
        if (e.originalEvent?.stopPropagation) e.originalEvent.stopPropagation();
      } catch {}
      setIsDraggingLayout(true);
      dragLastLngLatRef.current = e.lngLat;
      // Use the most up-to-date geometry as the base (prefer live map source or preview)
      try {
        const liveSrc = map.getSource(LAYOUT_SOURCE_ID) as mapboxgl.GeoJSONSource;
        const liveData: any = (liveSrc && (liveSrc as any)._data) ? (liveSrc as any)._data : null;
        dragStartLayoutRef.current = (previewLayoutRef.current || liveData || bessLayoutGeojson);
      } catch {
        dragStartLayoutRef.current = (previewLayoutRef.current || bessLayoutGeojson);
      }
      dragAccumRef.current = { dlon: 0, dlat: 0 };
      try { map.dragPan.disable(); } catch {}
      try { map.getCanvas().style.cursor = 'grabbing'; } catch {}
      // Hide both edit handles during movement to avoid visual shifting
      try { setEditHandlesVisible(false); } catch {}
    };

    const onMouseMove = (e: any) => {
      if (!isEditingLayout || !isDraggingLayout || !bessLayoutGeojson) return;
      const last = dragLastLngLatRef.current;
      if (!last) { dragLastLngLatRef.current = e.lngLat; return; }
      const dlon = e.lngLat.lng - last.lng;
      const dlat = e.lngLat.lat - last.lat;
      // Log only meaningful deltas
      if (Math.abs(dlon) >= 1e-12 || Math.abs(dlat) >= 1e-12) {
        console.info('[BESS Drag] mousemove delta:', { dlon, dlat });
      }
      if (Math.abs(dlon) < 1e-12 && Math.abs(dlat) < 1e-12) return;

      // Accumulate delta since drag start
      dragAccumRef.current = { dlon: dragAccumRef.current.dlon + dlon, dlat: dragAccumRef.current.dlat + dlat };
      const base = dragStartLayoutRef.current || bessLayoutGeojson;
      const moved = translateFeatureCollection(base, dragAccumRef.current.dlon, dragAccumRef.current.dlat);
      previewLayoutRef.current = moved;
      // Update validity + toast (only on state change to outside)
      const valid = isWithinAOI(moved);
      setIsLayoutOutsideAOI(!valid);
      if (!valid && !outsideToastShownRef.current) {
        outsideToastShownRef.current = true;
        toast.error('Layout is outside the project boundary. Please move it back inside.');
      }
      if (valid) {
        outsideToastShownRef.current = false;
      }
      try {
        const src = map.getSource(LAYOUT_SOURCE_ID) as mapboxgl.GeoJSONSource;
        if (src?.setData) {
          src.setData(moved);
        } else {
          console.warn('[BESS Drag] Layout source not found or setData unavailable');
        }
      } catch {}

      // Move handle point by same delta
      try {
        const hsrc = map.getSource(HANDLE_SOURCE_ID) as mapboxgl.GeoJSONSource;
        const hdata: any = hsrc && (hsrc as any)._data ? (hsrc as any)._data : null;
        const handleFc = hdata || { type: 'FeatureCollection', features: [] };
        const feat = handleFc.features?.[0];
        if (feat?.geometry?.type === 'Point') {
          const [lng, lat] = feat.geometry.coordinates;
          feat.geometry.coordinates = [lng + dlon, lat + dlat];
          if (hsrc?.setData) {
            hsrc.setData(handleFc);
          } else {
            console.warn('[BESS Drag] Handle source setData unavailable');
          }
          pivotRef.current = [lng + dlon, lat + dlat];
        } else {
          console.warn('[BESS Drag] Handle feature missing or not a Point');
        }
      } catch {}

      // Move rotation handle by same delta
      try {
        const rsrc = map.getSource(ROTATE_SOURCE_ID) as mapboxgl.GeoJSONSource;
        const rdata: any = rsrc && (rsrc as any)._data ? (rsrc as any)._data : null;
        const rfc = rdata || { type: 'FeatureCollection', features: [] };
        const rfeat = rfc.features?.[0];
        if (rfeat?.geometry?.type === 'Point') {
          const [rlng, rlat] = rfeat.geometry.coordinates;
          rfeat.geometry.coordinates = [rlng + dlon, rlat + dlat];
          if (rsrc?.setData) rsrc.setData(rfc);
        }
      } catch {}

      dragLastLngLatRef.current = e.lngLat;
    };

    const endDrag = () => {
      if (!isDraggingLayout) return;
      console.info('[BESS Drag] end drag');
      setIsDraggingLayout(false);
      dragLastLngLatRef.current = null;
      // Commit preview layout to state once after drag ends
      if (previewLayoutRef.current) {
        const latest = previewLayoutRef.current;
        setBessLayoutGeojson(latest);
        previewLayoutRef.current = null;
        // Recompute and show edit handles at the new positions
        try { refreshEditHandlesFromFc(latest); } catch {}
        try { setEditHandlesVisible(true); } catch {}
      } else {
        // If no preview, still refresh from current state
        try { refreshEditHandlesFromFc(bessLayoutGeojson); } catch {}
        try { setEditHandlesVisible(true); } catch {}
      }
      try { map.getCanvas().style.cursor = 'grab'; } catch {}
      try { map.dragPan.enable(); } catch {}
    };

    if (isEditingLayout && hasBessLayout) {
      console.info('[BESS Drag] Binding drag listeners for handle');
      try { map.on('mouseenter', HANDLE_LAYER_ID, onMouseEnter); } catch {}
      try { map.on('mouseleave', HANDLE_LAYER_ID, onMouseLeave); } catch {}
      try { map.on('mousedown', HANDLE_LAYER_ID, onMouseDown); } catch {}
      try { map.on('touchstart', HANDLE_LAYER_ID, onMouseDown); } catch {}
      // Bind to move icon layer too so dragging works when grabbing the icon
      try { map.on('mouseenter', HANDLE_ICON_ID, onMouseEnter); } catch {}
      try { map.on('mouseleave', HANDLE_ICON_ID, onMouseLeave); } catch {}
      try { map.on('mousedown', HANDLE_ICON_ID, onMouseDown); } catch {}
      try { map.on('touchstart', HANDLE_ICON_ID, onMouseDown); } catch {}
      map.on('mousemove', onMouseMove);
      map.on('mouseup', endDrag);
      window.addEventListener('mouseup', endDrag);
      window.addEventListener('mouseleave', endDrag);
      window.addEventListener('touchend', endDrag);
    }

    return () => {
      console.info('[BESS Drag] Unbinding drag listeners');
      try { map.off('mouseenter', HANDLE_LAYER_ID, onMouseEnter); } catch {}
      try { map.off('mouseleave', HANDLE_LAYER_ID, onMouseLeave); } catch {}
      try { map.off('mousedown', HANDLE_LAYER_ID, onMouseDown); } catch {}
      try { map.off('touchstart', HANDLE_LAYER_ID, onMouseDown); } catch {}
      try { map.off('mouseenter', HANDLE_ICON_ID, onMouseEnter); } catch {}
      try { map.off('mouseleave', HANDLE_ICON_ID, onMouseLeave); } catch {}
      try { map.off('mousedown', HANDLE_ICON_ID, onMouseDown); } catch {}
      try { map.off('touchstart', HANDLE_ICON_ID, onMouseDown); } catch {}
      try { map.off('mousemove', onMouseMove); } catch {}
      try { map.off('mouseup', endDrag); } catch {}
      try { window.removeEventListener('mouseup', endDrag); } catch {}
      try { window.removeEventListener('mouseleave', endDrag); } catch {}
      try { window.removeEventListener('touchend', endDrag); } catch {}
    };
  }, [isEditingLayout, hasBessLayout, isDraggingLayout, translateFeatureCollection]);

  // Rotation behavior using the rotation handle
  React.useEffect(() => {
    const map = window.mapInstance;
    if (!map) return;
    const LAYOUT_SOURCE_ID = 'bess-layout-source';
    const ROTATE_SOURCE_ID = 'bess-layout-rotate-handle-source';
    const ROTATE_LAYER_BG_ID = 'bess-layout-rotate-handle-bg-layer';
    const ROTATE_LAYER_ICON_ID = 'bess-layout-rotate-handle-icon-layer';
    const setCursor = (c: string) => { try { map.getCanvas().style.cursor = c; } catch {} };

    const onEnter = () => {
      if (!isEditingLayout || !hasBessLayout) return;
      console.info('[BESS Rotate] mouseenter rotation handle');
      setCursor('grab');
    };
    const onLeave = () => {
      if (!isEditingLayout || !hasBessLayout || isRotatingLayout) return;
      console.info('[BESS Rotate] mouseleave rotation handle');
      setCursor('');
    };

    const getBearingDeg = (pivot: [number, number], lngLat: { lng: number; lat: number }) => {
      try { return turf.bearing(turf.point(pivot), turf.point([lngLat.lng, lngLat.lat])); } catch { return 0; }
    };

    const normalizeDelta = (d: number) => {
      let x = d;
      if (x > 180) x -= 360;
      if (x < -180) x += 360;
      return x;
    };

    const onDown = (e: any) => {
      if (!isEditingLayout || !hasBessLayout || !bessLayoutGeojson) return;
      try {
        e.preventDefault();
        if (e.originalEvent?.preventDefault) e.originalEvent.preventDefault();
        if (e.originalEvent?.stopPropagation) e.originalEvent.stopPropagation();
      } catch {}
      const pivot = pivotRef.current;
      if (!pivot) return;
      rotateBaseLayoutRef.current = bessLayoutGeojson;
      rotateStartAngleRef.current = getBearingDeg(pivot, e.lngLat);
      setIsRotatingLayout(true);
      try { map.dragPan.disable(); } catch {}
      setCursor('grabbing');
      console.info('[BESS Rotate] start at angle', rotateStartAngleRef.current);
      // Hide handles during rotation to avoid visual shifting
      try { setEditHandlesVisible(false); } catch {}
    };

    const onMove = (e: any) => {
      if (!isEditingLayout || !isRotatingLayout || !rotateBaseLayoutRef.current) return;
      const pivot = pivotRef.current;
      if (!pivot) return;
      const curr = getBearingDeg(pivot, e.lngLat);
      const delta = normalizeDelta(curr - rotateStartAngleRef.current);
      // Rotate base layout by delta around pivot
      let rotated = null;
      try {
        rotated = turf.transformRotate(rotateBaseLayoutRef.current as any, delta, { pivot, mutate: false }) as any;
      } catch (err) {
        console.warn('[BESS Rotate] transformRotate failed', err);
        return;
      }
      previewLayoutRef.current = rotated;
      const valid = isWithinAOI(rotated);
      setIsLayoutOutsideAOI(!valid);
      if (!valid && !outsideToastShownRef.current) {
        outsideToastShownRef.current = true;
        toast.error('Layout is outside the project boundary. Please move it back inside.');
      }
      if (valid) {
        outsideToastShownRef.current = false;
      }
      try {
        const src = map.getSource(LAYOUT_SOURCE_ID) as mapboxgl.GeoJSONSource;
        if (src?.setData) src.setData(rotated);
      } catch {}

      // Update rotation handle to stay on the fence edge near the cursor
      try {
        const fenceFeat = (rotated.features || []).find((f: any) => f?.properties?.type === 'fence' && f?.geometry);
        const rsrc = map.getSource(ROTATE_SOURCE_ID) as mapboxgl.GeoJSONSource;
        const rdata: any = rsrc && (rsrc as any)._data ? (rsrc as any)._data : null;
        const rfc = rdata || { type: 'FeatureCollection', features: [] };
        if (fenceFeat?.geometry && rfc.features?.[0]?.geometry?.type === 'Point') {
          const nearest = turf.nearestPointOnLine(fenceFeat as any, turf.point([e.lngLat.lng, e.lngLat.lat]));
          if (nearest?.geometry?.coordinates) {
            rfc.features[0].geometry.coordinates = nearest.geometry.coordinates as [number, number];
            if (rsrc?.setData) rsrc.setData(rfc);
          }
        } else {
          // Fallback: keep a small visual radius from pivot if fence is missing
          const pivotPx = map.project({ lng: pivot[0], lat: pivot[1] } as any);
          const mousePx = map.project(e.lngLat as any);
          const dx = mousePx.x - pivotPx.x;
          const dy = mousePx.y - pivotPx.y;
          const len = Math.max(1, Math.hypot(dx, dy));
          const r = 40;
          const targetPx = { x: pivotPx.x + (dx / len) * r, y: pivotPx.y + (dy / len) * r };
          const targetLngLat = (map as any).unproject(targetPx);
          if (rfc.features?.[0]?.geometry?.type === 'Point') {
            rfc.features[0].geometry.coordinates = [targetLngLat.lng, targetLngLat.lat];
            if (rsrc?.setData) rsrc.setData(rfc);
          }
        }
      } catch {}

      // Keep center handle at pivot (already tracked on move drag). No change here.
    };

    const onUp = () => {
      if (!isRotatingLayout) return;
      console.info('[BESS Rotate] end');
      setIsRotatingLayout(false);
      // Commit preview geometry
      const latest = previewLayoutRef.current || bessLayoutGeojson;
      if (previewLayoutRef.current) {
        setBessLayoutGeojson(latest);
        previewLayoutRef.current = null;
      }
      // Recompute handle positions and show them again
      try { refreshEditHandlesFromFc(latest); } catch {}
      try { setEditHandlesVisible(true); } catch {}
      try { map.dragPan.enable(); } catch {}
      setCursor('grab');
    };

    if (isEditingLayout && hasBessLayout) {
      try { map.on('mouseenter', ROTATE_LAYER_BG_ID, onEnter); } catch {}
      try { map.on('mouseleave', ROTATE_LAYER_BG_ID, onLeave); } catch {}
      try { map.on('mouseenter', ROTATE_LAYER_ICON_ID, onEnter); } catch {}
      try { map.on('mouseleave', ROTATE_LAYER_ICON_ID, onLeave); } catch {}
      try { map.on('mousedown', ROTATE_LAYER_BG_ID, onDown); } catch {}
      try { map.on('mousedown', ROTATE_LAYER_ICON_ID, onDown); } catch {}
      try { map.on('touchstart', ROTATE_LAYER_BG_ID, onDown); } catch {}
      try { map.on('touchstart', ROTATE_LAYER_ICON_ID, onDown); } catch {}
      map.on('mousemove', onMove);
      map.on('mouseup', onUp);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('mouseleave', onUp);
      window.addEventListener('touchend', onUp);
    }

    return () => {
      try { map.off('mouseenter', ROTATE_LAYER_BG_ID, onEnter); } catch {}
      try { map.off('mouseleave', ROTATE_LAYER_BG_ID, onLeave); } catch {}
      try { map.off('mouseenter', ROTATE_LAYER_ICON_ID, onEnter); } catch {}
      try { map.off('mouseleave', ROTATE_LAYER_ICON_ID, onLeave); } catch {}
      try { map.off('mousedown', ROTATE_LAYER_BG_ID, onDown); } catch {}
      try { map.off('mousedown', ROTATE_LAYER_ICON_ID, onDown); } catch {}
      try { map.off('touchstart', ROTATE_LAYER_BG_ID, onDown); } catch {}
      try { map.off('touchstart', ROTATE_LAYER_ICON_ID, onDown); } catch {}
      try { map.off('mousemove', onMove); } catch {}
      try { map.off('mouseup', onUp); } catch {}
      try { window.removeEventListener('mouseup', onUp); } catch {}
      try { window.removeEventListener('mouseleave', onUp); } catch {}
      try { window.removeEventListener('touchend', onUp); } catch {}
    };
  }, [isEditingLayout, hasBessLayout, bessLayoutGeojson, isRotatingLayout]);

  const applyBessLayoutToMap = React.useCallback((layoutFc: any) => {
    if (!window.mapInstance) return;
    const sourceId = 'bess-layout-source';
    const coresFill = 'bess-cores-fill';
    const coresOutline = 'bess-cores-outline';
    const roadsFill = 'bess-roads-fill';
    const fenceLine = 'bess-fence-line';
    const pcsFill = 'bess-pcs-fill';
    const pcsOutline = 'bess-pcs-outline';
    const transformerFill = 'bess-transformer-fill';
    const transformerOutline = 'bess-transformer-outline';
    const switchgearFill = 'bess-switchgear-fill';
    const switchgearOutline = 'bess-switchgear-outline';
    const controlBuildingFill = 'bess-control-building-fill';
    const controlBuildingOutline = 'bess-control-building-outline';
    const containmentFill = 'bess-containment-fill';
    const containmentOutline = 'bess-containment-outline';
    const labelsLayerId = 'bess-labels';
    [
      coresFill, coresOutline, roadsFill, fenceLine,
      pcsFill, pcsOutline, transformerFill, transformerOutline,
      switchgearFill, switchgearOutline, controlBuildingFill, controlBuildingOutline,
      containmentFill, containmentOutline, labelsLayerId
    ].forEach(id => {
      if (window.mapInstance.getLayer(id)) window.mapInstance.removeLayer(id);
    });
    if (window.mapInstance.getSource(sourceId)) window.mapInstance.removeSource(sourceId);

    window.mapInstance.addSource(sourceId, { type: 'geojson', data: layoutFc });
    setBessLayoutGeojson(layoutFc);

    window.mapInstance.addLayer({ id: coresFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'core'], paint: { 'fill-color': '#2563EB', 'fill-opacity': 0.6 } });
    window.mapInstance.addLayer({ id: coresOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'core'], paint: { 'line-color': '#1E40AF', 'line-width': 1.5 } });
    window.mapInstance.addLayer({ id: roadsFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'roads'], paint: { 'fill-color': '#6B7280', 'fill-opacity': 0.4 } });
    window.mapInstance.addLayer({ id: fenceLine, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'fence'], paint: { 'line-color': '#10B981', 'line-width': 2, 'line-dasharray': [2, 1] } });
    window.mapInstance.addLayer({ id: pcsFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'pcs'], paint: { 'fill-color': '#F97316', 'fill-opacity': 0.6 } });
    window.mapInstance.addLayer({ id: pcsOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'pcs'], paint: { 'line-color': '#EA580C', 'line-width': 1.5 } });
    window.mapInstance.addLayer({ id: transformerFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'transformer'], paint: { 'fill-color': '#EAB308', 'fill-opacity': 0.6 } });
    window.mapInstance.addLayer({ id: transformerOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'transformer'], paint: { 'line-color': '#CA8A04', 'line-width': 1.5 } });
    window.mapInstance.addLayer({ id: switchgearFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'switchgear'], paint: { 'fill-color': '#A855F7', 'fill-opacity': 0.6 } });
    window.mapInstance.addLayer({ id: switchgearOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'switchgear'], paint: { 'line-color': '#9333EA', 'line-width': 1.5 } });
    window.mapInstance.addLayer({ id: controlBuildingFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'control_building'], paint: { 'fill-color': '#14B8A6', 'fill-opacity': 0.6 } });
    window.mapInstance.addLayer({ id: controlBuildingOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'control_building'], paint: { 'line-color': '#0D9488', 'line-width': 1.5 } });
    window.mapInstance.addLayer({ id: containmentFill, type: 'fill', source: sourceId, filter: ['==', ['get', 'type'], 'containment_basin'], paint: { 'fill-color': '#38BDF8', 'fill-opacity': 0.3 } });
    window.mapInstance.addLayer({ id: containmentOutline, type: 'line', source: sourceId, filter: ['==', ['get', 'type'], 'containment_basin'], paint: { 'line-color': '#0284C7', 'line-width': 2, 'line-dasharray': [4, 2] } });
    if (window.mapInstance.getLayer('bess-labels')) window.mapInstance.removeLayer('bess-labels');
    window.mapInstance.addLayer({
      id: 'bess-labels',
      type: 'symbol',
      source: sourceId,
      filter: ['==', ['get', 'type'], 'label'],
      layout: {
        'text-field': ['get', 'text'],
        'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-size': ['case', ['==', ['get', 'size'], 'large'], 13, 10],
        'text-anchor': 'center',
        'text-justify': 'center',
        'text-offset': ['case', ['==', ['get', 'id'], 'label_battery_block'], ['literal', [0, -1.4]], ['literal', [0, 0]]],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
        'text-padding': 2,
        'text-max-width': 8,
        'text-line-height': 1.1,
      },
      paint: {
        'text-color': '#FFFFFF',
        'text-halo-color': ['match', ['get', 'equipment_type'], 'core', '#1E3A8A', 'pcs', '#C2410C', 'transformer', '#A16207', 'switchgear', '#7E22CE', 'control_building', '#0F766E', 'containment_basin', '#0369A1', 'roads', '#374151', '#1F2937'],
        'text-halo-width': 1.5,
        'text-halo-blur': 0.5,
      },
    });
    setHasBessLayout(true);
  }, []);

  const handleGenerateBESSLayout = async () => {
    try {
      if (!window.mapInstance) {
        toast.error('Map is not ready');
        return;
      }
      setHasBessLayout(false);
      const buildable = buildableGeojson || completedConstraints['buildable'];
      if (!buildable || !buildable.features || buildable.features.length === 0) {
        toast.error('Buildable area not found. Generate constraints first.');
        return;
      }

      setIsGeneratingBessLayout(true);

      const baseUrl = import.meta.env.VITE_API_BASE_URL;
      const { auth } = await import('@/lib/firebase');
      const token = await auth.currentUser?.getIdToken();

      const response = await fetch(`${baseUrl}/bess/layout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          buildable,
          anchor: null,
          parcelBoundary: null,
          params: {
            grid: {
              rows: Number.parseInt(bessRows || '0', 10) || 0,
              cols: Number.parseInt(bessCols || '0', 10) || 0,
            },
            manufacturer: bessManufacturer,
            model: bessModel,
            smartStackConfig: bessConfiguration,
            // send all user-entered and computed sizing fields to backend
            energyRequirementMW: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
            energyBufferPct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
            roundTripEfficiencyPct: roundTripEfficiencyPct != null ? roundTripEfficiencyPct : null,
            energyPerContainerMWh: energyPerContainerMWh != null ? energyPerContainerMWh : null,
            energyBackupMWh: energyBackupMWh != null ? energyBackupMWh : null,
            numContainers: numContainers ?? undefined,
            unitDimensionsMm: {
              width_mm: unitWidthMm,
              depth_mm: unitDepthMm,
              height_mm: unitHeightMm,
            },
            generalSetbacksFt: {
              batteryToRoadEdge: Number.parseFloat(batteryToRoadEdgeFt || '0') || 0,
              roadToFence: Number.parseFloat(roadToFenceFt || '0') || 0,
            },
            roadwayFt: {
              internalRoadWidth: Number.parseFloat(internalRoadWidthFt || '0') || 0,
              mainAccessRoadWidth: Number.parseFloat(mainAccessRoadWidthFt || '0') || 0,
            },
            // NFPA 855 compliant spacing and auxiliary equipment
            sideToSideFt: Number.parseFloat(containerSideToSideFt || '10') || 10,
            rearToRearFt: Number.parseFloat(containerRearToRearFt || '6') || 6,
            includeAuxiliary: includeAuxiliaryEquipment,
            totalMW: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : 0,
            totalMWh: energyBackupMWh ?? 0,
          },
          project_id: projectId,
        }),
      });

      if (!response.ok) {
        const txt = await response.text();
        throw new Error(`BESS layout request failed: ${response.status} ${txt}`);
      }

      const layoutFc = await response.json();
      if (!layoutFc || layoutFc.type !== 'FeatureCollection') {
        throw new Error('Invalid layout response');
      }

      // Log parcel orientation (deg) if provided by backend for quick verification
      try {
        const angle = layoutFc?.properties?.parcel_orientation_deg;
        if (typeof angle === 'number' && isFinite(angle)) {
          console.info(`[BESS] parcel_orientation_deg = ${angle.toFixed(2)}°`);
        }
      } catch {}

      if (
        (Array.isArray(layoutFc.features) && layoutFc.features.length === 0) ||
        (layoutFc.properties && layoutFc.properties.error === 'NO_PLACEMENT_REGION')
      ) {
        toast.error('BESS layout cannot fit inside the buildable area. Please adjust rows/cols or choose a different point.');
        return;
      }

      applyBessLayoutToMap(layoutFc);

      if (layoutFc.properties?.fire_code_compliance) {
        const compliance = layoutFc.properties.fire_code_compliance;
        if (compliance.nfpa_855_compliant) {
          console.log('✅ BESS Layout is NFPA 855 compliant');
        } else {
          console.warn('⚠️ BESS Layout may not meet NFPA 855 requirements');
        }
      }

      const center = getLayoutCenter(layoutFc);
      if (center) window.mapInstance.flyTo({ center, zoom: 15 });

      toast.success('BESS layout generated');
      setIsEditingLayout(false);
      setShowBessInputPanel(false);
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

      // Persist full cache (layout center as point for compat + layout + params) for this signature
      try {
        persistBessCache({
          signature: getConstraintSignature(),
          point: center ? { lng: center[0], lat: center[1] } : undefined,
          layout: layoutFc,
          params: {
            rows: Number.parseInt(bessRows || '0', 10) || 0,
            cols: Number.parseInt(bessCols || '0', 10) || 0,
            manufacturer: bessManufacturer,
            model: bessModel,
            smartStackConfig: bessConfiguration,
            numContainers: numContainers ?? undefined,
            unitDimensionsMm: {
              width_mm: unitWidthMm,
              depth_mm: unitDepthMm,
              height_mm: unitHeightMm,
            },
            round_trip_efficiency_pct: roundTripEfficiencyPct != null ? roundTripEfficiencyPct : null,
            unit_dimensions_mm: {
              width_mm: unitWidthMm,
              depth_mm: unitDepthMm,
              height_mm: unitHeightMm,
            },
            energy_requirement_mw: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
            energy_buffer_pct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
            energy_per_container_mwh: energyPerContainerMWh != null ? energyPerContainerMWh : null,
            energy_backup_mwh: energyBackupMWh != null ? energyBackupMWh : null,
            batteryToRoadEdgeFt: Number.parseFloat(batteryToRoadEdgeFt || '0') || 0,
            roadToFenceFt: Number.parseFloat(roadToFenceFt || '0') || 0,
            internalRoadWidthFt: Number.parseFloat(internalRoadWidthFt || '0') || 0,
            mainAccessRoadWidthFt: Number.parseFloat(mainAccessRoadWidthFt || '0') || 0,
            sideToSideFt: Number.parseFloat(containerSideToSideFt || '10') || 10,
            rearToRearFt: Number.parseFloat(containerRearToRearFt || '6') || 6,
            includeAuxiliary: includeAuxiliaryEquipment,
          },
          // Include layout properties for report
          auxiliary_equipment: layoutFc.properties?.auxiliary_equipment,
          fire_code_compliance: layoutFc.properties?.fire_code_compliance,
        });
        // Invalidate any stale Battery Sizing screenshot: delete from IDB and from in-memory store
        try {
          await idbDeleteScreenshot(projectId, 'battery_sizing');
        } catch {}
        try {
          removeSectionScreenshot('battery_sizing');
        } catch {}
      } catch {}

      // Store Battery Sizing section data in report store for report + screenshots
      try {
        // Note: no report store writes here
      } catch {}
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error ? e.message : 'Failed to generate BESS layout');
    } finally {
      setIsGeneratingBessLayout(false);
    }
  };

  const handlePlaceManuallyBESSLayout = async () => {
    try {
      if (!window.mapInstance) {
        toast.error('Map is not ready');
        return;
      }
      const rows = Number.parseInt(bessRows || '0', 10) || 0;
      const cols = Number.parseInt(bessCols || '0', 10) || 0;
      if (rows <= 0 || cols <= 0) {
        toast.error('Please set at least one row and one column.');
        return;
      }
      const buildable = buildableGeojson || completedConstraints['buildable'];
      if (!buildable?.features?.length) {
        toast.error('Buildable area not found. Generate constraints first.');
        return;
      }

      setHasBessLayout(false);
      setIsGeneratingBessLayout(true);

      const baseUrl = import.meta.env.VITE_API_BASE_URL;
      const { auth } = await import('@/lib/firebase');
      const token = await auth.currentUser?.getIdToken();
      const params = {
        grid: { rows, cols },
        manufacturer: bessManufacturer,
        model: bessModel,
        smartStackConfig: bessConfiguration,
        energyRequirementMW: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
        energyBufferPct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
        roundTripEfficiencyPct: roundTripEfficiencyPct != null ? roundTripEfficiencyPct : null,
        energyPerContainerMWh: energyPerContainerMWh != null ? energyPerContainerMWh : null,
        energyBackupMWh: energyBackupMWh != null ? energyBackupMWh : null,
        numContainers: numContainers ?? undefined,
        unitDimensionsMm: { width_mm: unitWidthMm, depth_mm: unitDepthMm, height_mm: unitHeightMm },
        generalSetbacksFt: {
          batteryToRoadEdge: Number.parseFloat(batteryToRoadEdgeFt || '0') || 0,
          roadToFence: Number.parseFloat(roadToFenceFt || '0') || 0,
        },
        roadwayFt: {
          internalRoadWidth: Number.parseFloat(internalRoadWidthFt || '0') || 0,
          mainAccessRoadWidth: Number.parseFloat(mainAccessRoadWidthFt || '0') || 0,
        },
        sideToSideFt: Number.parseFloat(containerSideToSideFt || '10') || 10,
        rearToRearFt: Number.parseFloat(containerRearToRearFt || '6') || 6,
        includeAuxiliary: includeAuxiliaryEquipment,
        totalMW: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : 0,
        totalMWh: energyBackupMWh ?? 0,
      };

      const response = await fetch(`${baseUrl}/bess/layout/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { 'Authorization': `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          buildable,
          anchor: null,
          parcelBoundary: null,
          params,
          project_id: projectId,
        }),
      });

      if (!response.ok) {
        const txt = await response.text();
        throw new Error(`Manual layout failed: ${response.status} ${txt}`);
      }

      const layoutFc = await response.json();
      if (!layoutFc || layoutFc.type !== 'FeatureCollection') {
        throw new Error('Invalid layout response');
      }

      applyBessLayoutToMap(layoutFc);
      const center = getLayoutCenter(layoutFc);
      if (center) window.mapInstance.flyTo({ center, zoom: 15 });
      setIsEditingLayout(true);
      setShowBessInputPanel(false);
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      toast.success('Layout placed. Drag or rotate to adjust.');

      try {
        persistBessCache({
          signature: getConstraintSignature(),
          point: center ? { lng: center[0], lat: center[1] } : undefined,
          layout: layoutFc,
          params: {
            rows,
            cols,
            manufacturer: bessManufacturer,
            model: bessModel,
            smartStackConfig: bessConfiguration,
            numContainers: numContainers ?? undefined,
            unitDimensionsMm: { width_mm: unitWidthMm, depth_mm: unitDepthMm, height_mm: unitHeightMm },
            round_trip_efficiency_pct: roundTripEfficiencyPct != null ? roundTripEfficiencyPct : null,
            unit_dimensions_mm: { width_mm: unitWidthMm, depth_mm: unitDepthMm, height_mm: unitHeightMm },
            energy_requirement_mw: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
            energy_buffer_pct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
            energy_per_container_mwh: energyPerContainerMWh != null ? energyPerContainerMWh : null,
            energy_backup_mwh: energyBackupMWh != null ? energyBackupMWh : null,
            batteryToRoadEdgeFt: Number.parseFloat(batteryToRoadEdgeFt || '0') || 0,
            roadToFenceFt: Number.parseFloat(roadToFenceFt || '0') || 0,
            internalRoadWidthFt: Number.parseFloat(internalRoadWidthFt || '0') || 0,
            mainAccessRoadWidthFt: Number.parseFloat(mainAccessRoadWidthFt || '0') || 0,
            sideToSideFt: Number.parseFloat(containerSideToSideFt || '10') || 10,
            rearToRearFt: Number.parseFloat(containerRearToRearFt || '6') || 6,
            includeAuxiliary: includeAuxiliaryEquipment,
          },
          auxiliary_equipment: layoutFc.properties?.auxiliary_equipment,
          fire_code_compliance: layoutFc.properties?.fire_code_compliance,
        });
        try { await idbDeleteScreenshot(projectId, 'battery_sizing'); } catch {}
        try { removeSectionScreenshot('battery_sizing'); } catch {}
      } catch {}
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error ? e.message : 'Failed to place BESS layout manually');
    } finally {
      setIsGeneratingBessLayout(false);
    }
  };

  const handleClearBESS = () => {
    try {
      setHasBessLayout(false);
      setBessLayoutGeojson(null);
      setIsEditingLayout(false);
      setShowBessInputPanel(true);
      try { localStorage.removeItem(BESS_CACHE_KEY); } catch {}
      const pointLayerId = 'bess-connection-point-layer';
      const pointSourceId = 'bess-connection-point-source';
      if (window.mapInstance?.getLayer(pointLayerId)) window.mapInstance.removeLayer(pointLayerId);
      if (window.mapInstance?.getSource(pointSourceId)) window.mapInstance.removeSource(pointSourceId);
      const layoutSourceId = 'bess-layout-source';
      // Include all layout layers including auxiliary equipment and labels
      const layoutLayers = [
        'bess-cores-fill', 'bess-cores-outline', 'bess-roads-fill', 'bess-fence-line',
        'bess-pcs-fill', 'bess-pcs-outline',
        'bess-transformer-fill', 'bess-transformer-outline',
        'bess-switchgear-fill', 'bess-switchgear-outline',
        'bess-control-building-fill', 'bess-control-building-outline',
        'bess-containment-fill', 'bess-containment-outline',
        'bess-labels'
      ];
      layoutLayers.forEach(id => { if (window.mapInstance?.getLayer(id)) window.mapInstance.removeLayer(id); });
      if (window.mapInstance?.getSource(layoutSourceId)) window.mapInstance.removeSource(layoutSourceId);
      toast.success('Cleared BESS selection and layout');
    } catch {}
  };

  // Leaving a step can await a save; guard both buttons against repeat and double clicks.
  const goNext = async () => {
    // If leaving BESS with an existing layout, best-effort save the latest edit
    if (currentStep === 'bess-layout' && hasBessLayout) {
      try {
        const latest = previewLayoutRef.current || bessLayoutGeojson;
        if (latest && (!isLayoutOutsideAOI && isWithinAOI(latest))) {
          const baseUrl = import.meta.env.VITE_API_BASE_URL;
          const { auth } = await import('@/lib/firebase');
          const token = await auth.currentUser?.getIdToken();
          if (projectId) {
            await fetch(`${baseUrl}/bess/layout/save`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
              },
              body: JSON.stringify({
                project_id: projectId,
                layout_geojson: latest,
                params: {
                  round_trip_efficiency_pct: roundTripEfficiencyPct,
                  unit_dimensions_mm: { width_mm: unitWidthMm, depth_mm: unitDepthMm, height_mm: unitHeightMm },
                  energy_requirement_mw: energyRequirementMW ? Number.parseFloat(energyRequirementMW) : null,
                  energy_buffer_pct: energyBufferPct ? Number.parseFloat(energyBufferPct) : null,
                  energy_per_container_mwh: energyPerContainerMWh,
                  energy_backup_mwh: energyBackupMWh,
                  total_containers: numContainers,
                },
              }),
            });
            console.info('[BESS Save] Persisted edited layout to backend cache on Next');
            // Invalidate Battery Sizing screenshot before navigating so report re-captures
            try { await idbDeleteScreenshot(projectId, 'battery_sizing'); } catch {}
            try { removeSectionScreenshot('battery_sizing'); } catch {}
          }
        }
      } catch (e) {
        console.warn('[BESS Save] Failed to persist edited layout on Next', e);
      }
    }
    handleNext();
  };
  const [guardedNext, isNavigatingNext] = useGuardedAction(goNext);
  const [guardedBack, isNavigatingBack] = useGuardedAction(handleBack);
  const isNavigating = isNavigatingNext || isNavigatingBack;
  // Generate Report saves the layout before the section picker opens, and the picker submits a
  // paid job: one at a time, double clicks ignored.
  const [guardedViewReport, isPreparingReport] = useGuardedAction(handleViewReport);
  const [guardedGenerateReport] = useGuardedAction(handleGenerateReport);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="generated-report-panel"
          initial={{ opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -16 }}
          transition={{ duration: 0.20, ease: 'easeOut' }}
          className="fixed top-12 left-0 h-[calc(100vh-3rem)] w-[360px] bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-r rounded-lg shadow-lg z-40 flex flex-col"
        >
      <div className="p-4 border-b bg-background/80 flex-shrink-0">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-foreground">Generate Report</h2>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 hover:bg-muted"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      {/* Stepper Bar with connecting lines */}
      <div className="flex items-center justify-between px-4 pt-4 pb-2 relative flex-shrink-0">
        {steps.map((step, idx) => {
          const stepIndex = idx;
          const currentIndex = steps.findIndex(s => s.id === currentStep);
          const isCompleted = stepIndex < currentIndex;
          const isCurrent = stepIndex === currentIndex;
          const isLoading = loadingStep === step.id;
          return (
            <div key={step.id} className="flex-1 flex flex-col items-center relative">
              {/* Connecting line to the next step */}
              {idx < steps.length - 1 && (
                <div className="absolute top-4 right-0 w-1/2 h-0.5 bg-muted-foreground/40 z-0" style={{left: '50%'}}></div>
              )}
              {idx > 0 && (
                <div className="absolute top-4 left-0 w-1/2 h-0.5 bg-muted-foreground/40 z-0" style={{right: '50%'}}></div>
              )}
              <button
                className={`
                  flex items-center justify-center w-8 h-8 rounded-full border-2 z-10
                  ${isCompleted ? 'bg-primary text-white border-primary' : ''}
                  ${isCurrent ? 'bg-primary text-white border-primary shadow-lg' : ''}
                  ${!isCompleted && !isCurrent ? 'bg-background border-muted text-muted-foreground' : ''}
                  transition-colors
                `}
                disabled={(!isCompleted && !isCurrent) || !!loadingStep}
                onClick={() => {
                  if ((isCompleted || isCurrent) && !loadingStep) setCurrentStep(step.id);
                }}
                aria-label={step.label}
              >
                {isLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isCompleted ? (
                  <Check className="w-5 h-5" />
                ) : (
                  stepIndex + 1
                )}
              </button>
              <span className={`mt-1 text-xs text-center ${isCurrent ? 'font-semibold text-primary' : isCompleted ? 'text-primary' : 'text-muted-foreground'}`}>{step.label}</span>
            </div>
          );
        })}
      </div>
      {/* Stepper Content */}
      <Tabs value={currentStep} onValueChange={setCurrentStep} className="w-full flex flex-col flex-1 min-h-0">
        <div ref={scrollContainerRef} className="px-4 pb-4 overflow-y-auto flex-1 min-h-0 pb-8">
          <TabsContent value="constraint" className="space-y-4 mt-4">
            {hasAOIFeatures === false && (
              <div className="bg-yellow-50 border border-yellow-200 rounded-md p-3 mb-3">
                <div className="flex items-center gap-2">
                  <svg className="h-4 w-4 text-yellow-600 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  </svg>
                  <div>
                    <p className="text-xs font-medium text-yellow-800">No AOI Features Found</p>
                    <p className="text-xs text-yellow-700">
                      Add AOI boundaries using drawing tools or upload KML/KMZ file.
                    </p>
                  </div>
                </div>
              </div>
            )}
            
            {!Object.values(constraintSelections).some(Boolean) && hasAOIFeatures !== false && (
              <div className="bg-orange-50 border border-orange-200 rounded-md p-3 mb-3">
                <div className="flex items-center gap-2">
                  <svg className="h-4 w-4 text-orange-600 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  </svg>
                  <div>
                    <p className="text-xs font-medium text-orange-800">No Constraints Selected</p>
                    <p className="text-xs text-orange-700">
                      Please select at least one constraint type to generate the constraint map.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Show status panel when processing */}
            {showStatusPanel && (
              <div className="mb-4">
                <h3 className="text-base font-semibold mb-3 text-foreground">Processing Status</h3>
                <div className="space-y-2 bg-muted/20 rounded-lg p-3 border border-muted/40">
                  {Object.entries(constraintStatuses).map(([constraintType, status]) => (
                    <div key={constraintType} className="flex items-center justify-between p-2 rounded border bg-background/50">
                      <span className="text-sm font-medium">
                        {constraintType === 'federalWetlands' ? 'Federal Wetlands' :
                         constraintType === 'localWetlands' ? 'State Wetlands' :
                         constraintType === 'floodlands' ? 'Floodlands' :
                         constraintType === 'waterBodies' ? 'Water Bodies' :
                         constraintType === 'treeCanopy' ? 'Tree Canopy' :
                         constraintType === 'buildings' ? 'Buildings' :
                         constraintType === 'roads' ? 'Roads' :
                         constraintType === 'transmission' ? 'Transmission' :
                         constraintType === 'boundary' ? 'Boundary Setback' : constraintType}
                      </span>
                      <div className="flex items-center gap-2">
                        {status === 'pending' && (
                          <>
                            <div className="w-2 h-2 rounded-full bg-gray-300"></div>
                            <span className="text-xs text-muted-foreground">Pending</span>
                          </>
                        )}
                        {status === 'processing' && (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                            <span className="text-xs text-blue-600 font-medium">Processing...</span>
                          </>
                        )}
                        {status === 'completed' && (
                          <>
                            <Check className="w-4 h-4 text-green-500" />
                            <span className="text-xs text-green-600 font-medium">Complete</span>
                          </>
                        )}
                        {status === 'failed' && (
                          <>
                            <X className="w-4 h-4 text-red-500" />
                            <span className="text-xs text-red-600 font-medium">Failed</span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Show constraint selection when not processing and input panel is visible */}
            {!showStatusPanel && showInputPanel && (
              <div className="mb-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-base font-semibold text-foreground">Constraint Selection</h3>
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex items-center justify-center gap-2"
                    onClick={() => {
                      applyDefaultSetbacks();
                      
                      // Track analytics event
                      analyticsService.trackEvent('setback_defaults_applied', {
                        project_id: projectId
                      });
                      
                      toast.success('Default setback values applied');
                    }}
                  >
                    Set to Default Values
                  </Button>
                </div>
                <div className="space-y-2 bg-muted/20 rounded-lg p-3 border border-muted/40">
                  
                  {/* Federal Wetlands */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="federal-wetlands"
                        checked={constraintSelections.federalWetlands}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('federalWetlands', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="federal-wetlands" className="text-sm font-medium">Federal Wetlands</Label>
                    </div>
                    {constraintSelections.federalWetlands && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="federal-wetland-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="federal-wetland-setback" 
                          type="number" 
                          value={federalWetlandSetback} 
                          onChange={e => setFederalWetlandSetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>
                  
                  {/* State Wetlands */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="local-wetlands"
                        checked={constraintSelections.localWetlands}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('localWetlands', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="local-wetlands" className="text-sm font-medium">State Wetlands</Label>
                    </div>
                    {constraintSelections.localWetlands && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="local-wetland-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="local-wetland-setback" 
                          type="number" 
                          value={localWetlandSetback} 
                          onChange={e => setLocalWetlandSetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>
                      
                  {/* Floodlands */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="floodlands"
                        checked={constraintSelections.floodlands}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('floodlands', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="floodlands" className="text-sm font-medium">Flood zones</Label>
                    </div>
                    {constraintSelections.floodlands && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="floodland-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="floodland-setback" 
                          type="number" 
                          value={floodlandSetback} 
                          onChange={e => setFloodlandSetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>

                  {/* Water Bodies */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="water-bodies"
                        checked={constraintSelections.waterBodies}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('waterBodies', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="water-bodies" className="text-sm font-medium">Water Bodies</Label>
                    </div>
                    {constraintSelections.waterBodies && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="water-body-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="water-body-setback" 
                          type="number" 
                          value={waterBodySetback} 
                          onChange={e => setWaterBodySetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>

                  {/* Tree Canopy */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="tree-canopy"
                        checked={constraintSelections.treeCanopy}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('treeCanopy', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="tree-canopy" className="text-sm font-medium">Tree Canopy</Label>
                    </div>
                    {constraintSelections.treeCanopy && (
                      <div className="flex flex-wrap items-center gap-2 justify-end">
                        <div className="flex items-center gap-1">
                          <label htmlFor="tree-canopy-threshold" className="text-xs font-medium text-muted-foreground whitespace-nowrap">
                            Min Coverage:
                          </label>
                          <Select value={treeCanopyThreshold} onValueChange={setTreeCanopyThreshold}>
                            <SelectTrigger id="tree-canopy-threshold" className="h-6 px-2 py-0 text-xs w-[96px]">
                              <SelectValue placeholder="%" />
                            </SelectTrigger>
                            <SelectContent className="text-xs">
                              <SelectItem value="0">0%</SelectItem>
                              <SelectItem value="20">20%</SelectItem>
                              <SelectItem value="40">40%</SelectItem>
                              <SelectItem value="60">60%</SelectItem>
                              <SelectItem value="80">80%</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-center gap-1">
                          <label htmlFor="tree-canopy-setback" className="text-xs font-medium text-muted-foreground whitespace-nowrap">
                            Setback:
                          </label>
                          <Input 
                            id="tree-canopy-setback" 
                            type="number" 
                            value={treeCanopySetback} 
                            onChange={e => setTreeCanopySetback(e.target.value)} 
                            disabled={!!loadingStep} 
                            className="h-6 text-xs w-16 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                            placeholder="0"
                          />
                          <span className="text-xs text-muted-foreground">ft</span>
                        </div>
                      </div>
                    )}
                  </div>
                  {constraintSelections.treeCanopy && (
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      Areas with canopy coverage ≥ {treeCanopyThreshold}% will be excluded.
                    </div>
                  )}

                  {/* Buildings - Hidden for datacenter projects */}
                  {!includesDatacenter && (
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="buildings"
                        checked={constraintSelections.buildings}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('buildings', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="buildings" className="text-sm font-medium">Buildings</Label>
                    </div>
                    {constraintSelections.buildings && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="building-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="building-setback" 
                          type="number" 
                          value={buildingSetback} 
                          onChange={e => setBuildingSetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>
                  )}

                  {/* Roads */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="roads"
                        checked={constraintSelections.roads}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('roads', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="roads" className="text-sm font-medium">Roads</Label>
                    </div>
                    {constraintSelections.roads && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="road-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="road-setback" 
                          type="number" 
                          value={roadSetback} 
                          onChange={e => setRoadSetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>

                  {/* Transmission */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="transmission"
                        checked={constraintSelections.transmission}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('transmission', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="transmission" className="text-sm font-medium">Transmission</Label>
                    </div>
                    {constraintSelections.transmission && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="transmission-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="transmission-setback" 
                          type="number" 
                          value={transmissionSetback} 
                          onChange={e => setTransmissionSetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>

                  {/* Boundary */}
                  <div className="flex items-center justify-between p-2 rounded border">
                    <div className="flex items-center space-x-3">
                      <Checkbox 
                        id="boundary"
                        checked={constraintSelections.boundary}
                        onCheckedChange={(checked) => handleConstraintSelectionChange('boundary', !!checked)}
                        disabled={!!loadingStep}
                      />
                      <Label htmlFor="boundary" className="text-sm font-medium">Boundary Setback</Label>
                    </div>
                    {constraintSelections.boundary && (
                      <div className="flex items-center space-x-1">
                        <label htmlFor="boundary-setback" className="text-xs font-medium text-muted-foreground">
                          Setback:
                        </label>
                        <Input 
                          id="boundary-setback" 
                          type="number" 
                          value={boundarySetback} 
                          onChange={e => setBoundarySetback(e.target.value)} 
                          disabled={!!loadingStep} 
                          className="h-6 text-xs w-12 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" 
                          placeholder="0"
                        />
                        <span className="text-xs text-muted-foreground">ft</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Results Section */}
            {constraintData && (
              <div className="mb-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-base font-semibold text-foreground">Results</h3>
                  <div className="flex gap-2">
                    {isBasicPlan ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="relative inline-flex">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled
                              className="flex items-center gap-1"
                            >
                              <Download className="h-3 w-3" />
                              Export KMZ
                            </Button>
                            <Lock className="absolute -top-1 -right-1 h-3 w-3 text-amber-500 pointer-events-none" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="bottom" className="max-w-xs">
                          KML export is not included on the Basic plan. Upgrade to Pro or higher to download the constraint map.
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleExportKML}
                        disabled={isExportingKML}
                        className="flex items-center gap-1"
                        title="Export constraint map as KMZ for Google Earth"
                      >
                        {isExportingKML ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        {isExportingKML ? 'Exporting...' : 'Export KMZ'}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={clearConstraintMap}
                      className="flex items-center gap-1"
                    >
                      <X className="h-3 w-3" />
                      Clear
                    </Button>
                  </div>
                </div>

                {/* Summary Card */}
                <div className="bg-gradient-to-r from-primary/10 to-primary/5 border border-primary/20 rounded-lg p-4 mb-4 shadow-sm">
                  <div className="text-center space-y-3">
                    <h4 className="text-sm font-semibold text-primary">Buildable Area Summary</h4>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="bg-background/80 rounded-lg p-3 border">
                        <div className="text-2xl font-bold text-foreground">
                          {safeFixed(constraintData.areasAcres.boundary, 2)}
                        </div>
                        <div className="text-xs text-muted-foreground">Total Area (acres)</div>
                      </div>
                      <div className="bg-background/80 rounded-lg p-3 border">
                        <div className={`text-2xl font-bold ${((safeNumber(constraintData.areasAcres.buildable) / (safeNumber(constraintData.areasAcres.boundary) || 1)) * 100) < 10 ? 'text-red-600' : 'text-green-600'}`}>
                          {safeFixed(constraintData.areasAcres.buildable, 2)}
                        </div>
                        <div className="text-xs text-muted-foreground">Buildable Area (acres)</div>
                      </div>
                    </div>
                    <div className={`border rounded-lg p-2 ${((safeNumber(constraintData.areasAcres.buildable) / (safeNumber(constraintData.areasAcres.boundary) || 1)) * 100) < 10 ? 'bg-red-50 border-red-200' : 'bg-green-50 border-green-200'}`}>
                      <div className={`text-sm font-semibold ${((safeNumber(constraintData.areasAcres.buildable) / (safeNumber(constraintData.areasAcres.boundary) || 1)) * 100) < 10 ? 'text-red-800' : 'text-green-800'}`}>
                        {safePercentFixed(constraintData.areasAcres.buildable, constraintData.areasAcres.boundary, 2)}% Buildable
                      </div>
                      <div className={`text-xs ${((safeNumber(constraintData.areasAcres.buildable) / (safeNumber(constraintData.areasAcres.boundary) || 1)) * 100) < 10 ? 'text-red-700' : 'text-green-700'}`}>
                        {safeFixed(constraintData.areasAcres.exclusion, 2)} acres excluded
                      </div>
                    </div>
                  </div>
                </div>

                 {/* Energy Yield Summary Card - shown only for datacenter projects */}
                 {includesSolar && (tentativeEnergyCapacity || isCalculatingEnergyYield) && (
                  <div className="bg-gradient-to-r from-primary/10 to-primary/5 border border-primary/20 rounded-lg p-4 mb-4 shadow-sm">
                    <div className="text-center space-y-3">
                      <div className="flex items-center justify-center gap-2">
                        <h4 className="text-sm font-semibold text-primary">Tentative Capacity (Solar)</h4>
                        {tentativeEnergyCapacity?.user_provided && (
                          <span className="text-xs px-2 py-0.5 bg-primary/20 text-primary rounded-full">
                            User Provided
                          </span>
                        )}
                      </div>
                      {isCalculatingEnergyYield ? (
                        <div className="flex items-center justify-center py-8">
                          <Loader2 className="h-6 w-6 animate-spin text-primary" />
                          <span className="ml-2 text-sm text-muted-foreground">Calculating capacity...</span>
                        </div>
                      ) : tentativeEnergyCapacity ? (
                        <>
                          <div className="grid grid-cols-2 gap-4">
                            <div className="bg-background/80 rounded-lg p-3 border">
                              <div className="text-2xl font-bold text-foreground">
                                {safeFixed(tentativeEnergyCapacity.mw_dc, 2)}
                              </div>
                              <div className="text-xs text-muted-foreground">DC Capacity</div>
                            </div>
                            <div className="bg-background/80 rounded-lg p-3 border">
                              <div className="text-2xl font-bold text-foreground">
                                {safeFixed(tentativeEnergyCapacity.mw_ac, 2)}
                              </div>
                              <div className="text-xs text-muted-foreground">AC Capacity</div>
                            </div>
                          </div>
                          {tentativeEnergyCapacity.mw_dc && tentativeEnergyCapacity.mw_ac && (
                            <div className="bg-background/80 rounded-lg p-3 border mt-2">
                              <div className="text-lg font-semibold text-foreground">
                                {safeFixed(tentativeEnergyCapacity.mw_dc / tentativeEnergyCapacity.mw_ac, 2)}
                              </div>
                              <div className="text-xs text-muted-foreground">DC/AC Ratio</div>
                            </div>
                          )}
                        </>
                      ) : null}
                    </div>
                  </div>
                )}


                {/* Buildable Area Warning */}
                {buildableAreaWarning && (
                  <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 mb-4">
                    <div className="flex items-start gap-3">
                      <svg className="h-5 w-5 text-yellow-600 flex-shrink-0 mt-0.5" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                      </svg>
                      <div>
                        <h4 className="text-sm font-semibold text-yellow-800 mb-1">Insufficient Buildable Area</h4>
                        <p className="text-sm text-yellow-700 leading-relaxed">{buildableAreaWarning}</p>
                        <div className="mt-3 text-xs text-yellow-600">
                          
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <span className="font-medium">Excluded Areas</span>

                <div className="space-y-2 bg-muted/30 rounded-lg p-3 shadow-sm">
                  <div className="grid grid-cols-2 gap-2 text-sm">

                    {/* User-drawn exclusions and removed tiny exclusions (if available) */}
                    {constraintData.areasAcres.drawnExclusion !== undefined && (
                      <>
                        <div className="font-medium">User-Defined:</div>
                        <div>{safeFixed(constraintData.areasAcres.drawnExclusion, 2)} acres</div>
                      </>
                    )}
                    {/* Removed Tiny Exclusions removed per backend change */}

                    {/* Show wetlands breakdown only if selected and available */}
                    {(constraintSelections.localWetlands && constraintData.areasAcres.localWetlands !== undefined) && (
                      <>
                        <div className="font-medium">State Wetlands:</div>
                        <div>{safeFixed(constraintData.areasAcres.localWetlands, 2)} acres</div>
                      </>
                    )}
                    {(constraintSelections.federalWetlands && constraintData.areasAcres.federalWetlands !== undefined) && (
                      <>
                        <div className="font-medium">Federal Wetlands:</div>
                        <div>{safeFixed(constraintData.areasAcres.federalWetlands, 2)} acres</div>
                      </>
                    )}
                    {/* Show generic wetlands if neither specific wetland type was selected but wetlands data exists */}
                    {(!constraintSelections.localWetlands && !constraintSelections.federalWetlands && constraintData.areasAcres.wetlands !== undefined) && (
                      <>
                        <div className="font-medium">Wetlands:</div>
                        <div>{safeFixed(constraintData.areasAcres.wetlands, 2)} acres</div>
                      </>
                    )}
                    
                    {/* Show floodlands only if selected */}
                    {constraintSelections.floodlands && (
                      <>
                        <div className="font-medium">Flood zones:</div>
                        <div>{safeFixed(constraintData.areasAcres.floodlands, 2)} acres</div>
                      </>
                    )}
                    
                    {/* Show boundary setback only if selected */}
                    {constraintSelections.boundary && (
                      <>
                        <div className="font-medium">Boundary Setback:</div>
                        <div>{safeFixed(constraintData.areasAcres.boundarySetback, 2)} acres</div>
                      </>
                    )}
                    
                    {/* Show buildings only if selected */}
                    {constraintSelections.buildings && (
                      <>
                        <div className="font-medium">Buildings:</div>
                        <div>{safeFixed(constraintData.areasAcres.buildings, 2)} acres</div>
                      </>
                    )}
                    
                    {/* Show roads only if selected */}
                    {constraintSelections.roads && (
                      <>
                        <div className="font-medium">Roads:</div>
                        <div>{safeFixed(constraintData.areasAcres.roads, 2)} acres</div>
                      </>
                    )}
                    
                    {/* Show transmission only if selected */}
                    {constraintSelections.transmission && constraintData.areasAcres.transmission !== undefined && (
                      <>
                        <div className="font-medium">Transmission:</div>
                        <div>{safeFixed(constraintData.areasAcres.transmission, 2)} acres</div>
                      </>
                    )}

                    {/* Show water bodies only if selected */}
                    {constraintSelections.waterBodies && constraintData.areasAcres.waterBodies !== undefined && (
                      <>
                        <div className="font-medium">Water Bodies:</div>
                        <div>{safeFixed(constraintData.areasAcres.waterBodies, 2)} acres</div>
                      </>
                    )}

                    {/* Show tree canopy only if selected */}
                    {constraintSelections.treeCanopy && constraintData.areasAcres.treeCanopy !== undefined && (
                      <>
                        <div className="font-medium">Tree Canopy:</div>
                        <div>{safeFixed(constraintData.areasAcres.treeCanopy, 2)} acres</div>
                      </>
                    )}
                    
                  </div>
                </div>
              </div>
            )}

            {/* Generate Button - only show when input panel is visible */}
            {showInputPanel && (
              <div className="flex flex-col gap-2 w-full">
                {isGeneratingConstraints && generationProgress.step && (
                <div className="text-xs text-center bg-muted/30 p-3 rounded-lg border mb-3">
                  <div className="flex items-center gap-2 mb-2">
                    <div className="w-full bg-gray-200 rounded-full h-2">
                      <div 
                        className="bg-primary h-2 rounded-full transition-all duration-300" 
                        style={{ width: `${generationProgress.progress * 100}%` }}
                      ></div>
                    </div>
                    <span className="text-xs font-mono text-primary font-semibold min-w-[40px]">{Math.round(generationProgress.progress * 100)}%</span>
                  </div>
                  <div className="text-xs text-muted-foreground font-medium">
                    {generationProgress.step}: {generationProgress.message}
                  </div>
                </div>
              )}
              <Button
                onClick={handleGenerateConstraintMap}
                className="flex items-center gap-2 w-full bg-primary hover:bg-primary/90 text-primary-foreground"
                size="default"
                disabled={
                  isGeneratingConstraints || 
                  hasAOIFeatures === false || 
                  !Object.values(constraintSelections).some(Boolean)
                }
                title={
                  hasAOIFeatures === false 
                    ? "Please add AOI boundaries first" 
                    : !Object.values(constraintSelections).some(Boolean)
                    ? "Please select at least one constraint type"
                    : ""
                }
              >
                {isGeneratingConstraints ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {generationProgress.step || 'Generating...'}
                  </>
                ) : (
                  <>
                    Generate Constraints
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="bess-layout" className="space-y-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold flex items-center gap-2">
                  BESS Layout
                </h3>
                {showBessInputPanel && (
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={handleApplyBessDefaults}>
                      Set to Default
                    </Button>
                  </div>
                )}
              </div>
              {showBessInputPanel && (
                <>
                  <div className="bg-muted/30 rounded-lg p-4 shadow-sm">
                    <div className="flex flex-col gap-3">
                      <div className="grid grid-cols-1 gap-3">
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Energy Requirement (MW)</Label>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button className="p-1 hover:bg-white/10 rounded transition-colors">
                                  <Info className="w-4 h-4 text-muted-foreground" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="max-w-[280px]">
                                <div className="text-xs space-y-1">
                                  <p className="font-semibold">Energy Requirement (MW)</p>
                                  <p>This is the power you want the battery to deliver at the site. For example, 100&nbsp;MW means the system must be able to output one hundred megawatts.</p>
                                </div>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <Input value={energyRequirementMW} onChange={(e) => setEnergyRequirementMW(e.target.value)} type="number" className="h-8 text-xs flex-1" min={0} placeholder="e.g. 50" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Energy Buffer (%)</Label>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button className="p-1 hover:bg-white/10 rounded transition-colors">
                                  <Info className="w-4 h-4 text-muted-foreground" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="max-w-[280px]">
                                <div className="text-xs space-y-1">
                                  <p className="font-semibold">Energy Buffer (%)</p>
                                  <p>This is extra stored energy added on top of your requirement. A buffer of around 20% keeps the system reliable for the next 5 years as the battery slowly ages and loses efficiency.</p>
                                </div>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <Input value={energyBufferPct} onChange={(e) => setEnergyBufferPct(e.target.value)} type="number" className="h-8 text-xs flex-1" min={0} placeholder="e.g. 20" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Manufacturer</Label>
                          <Select value={bessManufacturer} onValueChange={handleChangeManufacturer}>
                            <SelectTrigger className="h-8 text-xs w-full"><SelectValue placeholder="Select" /></SelectTrigger>
                            <SelectContent>
                              {manufacturerOptions.map((m) => (
                                <SelectItem key={m} value={m}>{m}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Model</Label>
                          <Select value={bessModel} onValueChange={handleChangeModel} disabled={!bessManufacturer}>
                            <SelectTrigger className="h-8 text-xs w-full"><SelectValue placeholder="Select" /></SelectTrigger>
                            <SelectContent>
                              {modelOptions.map((m) => (
                                <SelectItem key={m} value={m}>{m}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Configuration</Label>
                          <Select value={bessConfiguration} onValueChange={handleChangeConfiguration} disabled={!bessManufacturer || !bessModel}>
                            <SelectTrigger className="h-8 text-xs w-full"><SelectValue placeholder="Select" /></SelectTrigger>
                            <SelectContent>
                              {configurationOptions.map((c) => (
                                <SelectItem key={c} value={c}>{c}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Energy Per Container (MWh)</Label>
                          <Input value={energyPerContainerMWh != null ? String(energyPerContainerMWh) : ''} readOnly className="h-8 text-xs flex-1" placeholder="—" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Energy Backup (MWh)</Label>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button className="p-1 hover:bg-white/10 rounded transition-colors">
                                  <Info className="w-4 h-4 text-muted-foreground" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="w-[380px]">
                                <div className="text-xs space-y-2">
                                  <p className="font-semibold">Energy Backup (MWh)</p>
                                  <p>Total battery capacity your system will have after adding buffer and efficiency.</p>
                                  <div className="mt-1">
                                    <div className="flex items-center gap-2">
                                      <span>Energy&nbsp;Backup&nbsp;=</span>
                                      <div className="flex flex-col items-center leading-tight">
                                        <div className="border-b border-current px-1 whitespace-nowrap">
                                          Energy&nbsp;Requirement&nbsp;×&nbsp;Duration&nbsp;×&nbsp;(1&nbsp;+&nbsp;Buffer)
                                        </div>
                                        <div className="whitespace-nowrap">
                                          √(Round&nbsp;Trip&nbsp;Efficiency)
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <Input value={energyBackupMWh != null ? String(energyBackupMWh) : ''} readOnly className="h-8 text-xs flex-1" placeholder="—" />
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="bg-muted/30 rounded-lg p-4 shadow-sm">
                    <div className="flex flex-col gap-3">
                      <div className="grid grid-cols-1 gap-3">
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">No. of Containers</Label>
                          <Input value={numContainers != null ? String(numContainers) : ''} readOnly className="h-8 text-xs flex-1" placeholder="—" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Rows</Label>
                          <Input value={bessRows} onChange={(e) => setBessRows(e.target.value)} type="number" className="h-8 text-xs flex-1" min={1} placeholder="e.g. 5" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Columns</Label>
                          <Input value={bessCols} onChange={(e) => setBessCols(e.target.value)} type="number" className="h-8 text-xs flex-1" min={1} placeholder="e.g. 4" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Road → Fence (ft)</Label>
                          <Input value={roadToFenceFt} onChange={(e) => setRoadToFenceFt(e.target.value)} type="number" className="h-8 text-xs flex-1" min={0} placeholder="e.g. 10" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Battery → Road (ft)</Label>
                          <Input value={batteryToRoadEdgeFt} onChange={(e) => setBatteryToRoadEdgeFt(e.target.value)} type="number" className="h-8 text-xs flex-1" min={0} placeholder="e.g. 10" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Internal Road Width (ft)</Label>
                          <Input value={internalRoadWidthFt} onChange={(e) => setInternalRoadWidthFt(e.target.value)} type="number" className="h-8 text-xs flex-1" min={0} placeholder="e.g. 16" />
                        </div>
                        <div className="flex items-center gap-3">
                          <Label className="text-xs w-40 shrink-0">Main Access Road (ft)</Label>
                          <Input value={mainAccessRoadWidthFt} onChange={(e) => setMainAccessRoadWidthFt(e.target.value)} type="number" className="h-8 text-xs flex-1" min={0} placeholder="e.g. 20" />
                        </div>
                      </div>
                      
                      {/* NFPA 855 Container Spacing Section */}
                      <div className="border-t border-border/50 pt-3 mt-2">
                        <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1">
                          <span className="inline-block w-2 h-2 rounded-full bg-green-500"></span>
                          NFPA 855 Container Spacing
                        </p>
                        <div className="grid grid-cols-1 gap-3">
                          <div className="flex items-center gap-3">
                            <Label className="text-xs w-40 shrink-0">Side-to-Side (ft)</Label>
                            <Input 
                              value={containerSideToSideFt} 
                              onChange={(e) => setContainerSideToSideFt(e.target.value)} 
                              type="number" 
                              className="h-8 text-xs w-full" 
                              min={3} 
                              placeholder="10" 
                            />
                          </div>
                          <div className="flex items-center gap-3">
                            <Label className="text-xs w-40 shrink-0">Rear-to-Rear (ft)</Label>
                            <Input 
                              value={containerRearToRearFt} 
                              onChange={(e) => setContainerRearToRearFt(e.target.value)} 
                              type="number" 
                              className="h-8 text-xs w-full" 
                              min={3} 
                              placeholder="6" 
                            />
                          </div>
                        </div>
                      </div>

                      {/* Auxiliary Equipment Toggle */}
                      <div className="border-t border-border/50 pt-3 mt-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Label className="text-xs font-medium">Include Auxiliary Equipment</Label>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <button className="p-1 hover:bg-white/10 rounded transition-colors">
                                    <Info className="w-3 h-3 text-muted-foreground" />
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-[300px]">
                                  <div className="text-xs space-y-1">
                                    <p className="font-semibold">Auxiliary Equipment</p>
                                    <p>When enabled, the layout will include:</p>
                                    <ul className="list-disc list-inside space-y-0.5 mt-1">
                                      <li><span className="text-orange-400">PCS (Inverters)</span> - Power conversion systems</li>
                                      <li><span className="text-yellow-400">Transformers</span> - MV/HV step-up transformers</li>
                                      <li><span className="text-purple-400">Switchgear</span> - Protection equipment</li>
                                      <li><span className="text-teal-400">Control Building</span> - SCADA/O&M</li>
                                      <li><span className="text-sky-400">Containment Basin</span> - Fire water retention</li>
                                    </ul>
                                  </div>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </div>
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input 
                              type="checkbox" 
                              checked={includeAuxiliaryEquipment} 
                              onChange={(e) => setIncludeAuxiliaryEquipment(e.target.checked)}
                              className="sr-only peer" 
                            />
                            <div className="w-9 h-5 bg-muted rounded-full peer peer-checked:bg-primary transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-full"></div>
                          </label>
                        </div>
                        {includeAuxiliaryEquipment && (
                          <p className="text-xs text-muted-foreground mt-2">
                            Equipment will be auto-sized based on system capacity ({energyRequirementMW || '—'} MW).
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 flex-wrap pt-3 border-t border-border/50">
                        <Button
                          onClick={handleGenerateBESSLayout}
                          disabled={!(buildableGeojson || completedConstraints['buildable'])?.features?.length || isGeneratingBessLayout}
                        >
                          {isGeneratingBessLayout ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              Generating Layout...
                            </>
                          ) : (
                            <>Generate Layout</>
                          )}
                        </Button>
                        {!hasBessLayout && (
                          <Button
                            variant="outline"
                            onClick={handlePlaceManuallyBESSLayout}
                            disabled={!(buildableGeojson || completedConstraints['buildable'])?.features?.length || isGeneratingBessLayout}
                          >
                            Place Manually
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}
              {!showBessInputPanel && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-base font-semibold text-foreground">BESS Layout Results</h4>
                    <div className="flex items-center gap-2">
                      <Button
                        onClick={() => setIsEditingLayout((prev) => !prev)}
                        className={
                          isEditingLayout
                            ? 'bg-neutral-900 text-white hover:bg-neutral-900'
                            : ''
                        }
                        size="sm"
                      >
                        {isEditingLayout ? 'Finish Editing' : 'Edit Layout'}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleClearBESS}
                        className="flex items-center gap-1"
                      >
                        <X className="h-3 w-3" />
                        Clear
                      </Button>
                    </div>
                  </div>

                  {isEditingLayout && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                      <p className="text-sm font-semibold text-amber-800">Edit mode is active</p>
                      <p className="text-xs text-amber-700 mt-1">
                        Drag or rotate the layout on the map, then click Finish Editing.
                      </p>
                    </div>
                  )}

                  <div>
                    <h4 className="text-sm font-semibold text-foreground mb-2 mt-4">System Specifications</h4>
                    <div className="space-y-2 bg-muted/30 rounded-lg p-3 shadow-sm">
                      <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-sm items-center">
                        <div className="font-medium text-muted-foreground/90">Manufacturer:</div>
                        <div className="text-right font-medium text-foreground">{bessManufacturer || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Model:</div>
                        <div className="text-right font-medium text-foreground">{bessModel || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Configuration:</div>
                        <div className="text-right font-medium text-foreground">{bessConfiguration || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Energy Requirement (MW):</div>
                        <div className="text-right font-medium text-foreground">{(energyRequirementMW && energyRequirementMW.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Energy Buffer (%):</div>
                        <div className="text-right font-medium text-foreground">{(energyBufferPct && energyBufferPct.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Energy Per Container (MWh):</div>
                        <div className="text-right font-medium text-foreground">{energyPerContainerMWh != null ? energyPerContainerMWh : '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Total Energy Backup (MWh):</div>
                        <div className="text-right font-medium text-foreground">{energyBackupMWh != null ? energyBackupMWh : '—'}</div>
                      </div>
                    </div>
                  </div>

                  <div>
                    <h4 className="text-sm font-semibold text-foreground mb-2 mt-4">Layout & Spacing</h4>
                    <div className="space-y-2 bg-muted/30 rounded-lg p-3 shadow-sm">
                      <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-sm items-center">
                        <div className="font-medium text-muted-foreground/90">Total Containers:</div>
                        <div className="text-right font-medium text-foreground">{numContainers != null ? numContainers : '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Grid Size (Rows x Cols):</div>
                        <div className="text-right font-medium text-foreground">{bessRows || '—'} x {bessCols || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Road {'->'} Fence Setback (ft):</div>
                        <div className="text-right font-medium text-foreground">{(roadToFenceFt && roadToFenceFt.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Battery {'->'} Road Setback (ft):</div>
                        <div className="text-right font-medium text-foreground">{(batteryToRoadEdgeFt && batteryToRoadEdgeFt.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Internal Road Width (ft):</div>
                        <div className="text-right font-medium text-foreground">{(internalRoadWidthFt && internalRoadWidthFt.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Main Access Road Width (ft):</div>
                        <div className="text-right font-medium text-foreground">{(mainAccessRoadWidthFt && mainAccessRoadWidthFt.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Side-to-Side Spacing (ft):</div>
                        <div className="text-right font-medium text-foreground">{(containerSideToSideFt && containerSideToSideFt.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Rear-to-Rear Spacing (ft):</div>
                        <div className="text-right font-medium text-foreground">{(containerRearToRearFt && containerRearToRearFt.trim()) || '—'}</div>

                        <div className="font-medium text-muted-foreground/90">Auxiliary Equipment:</div>
                        <div className="text-right font-medium text-foreground">{includeAuxiliaryEquipment ? 'Included' : 'Not Included'}</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="report" className="space-y-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold">Report</h3>
              </div>
              <div className="bg-muted/30 rounded-lg p-4 shadow-sm">
                <p className="text-sm text-muted-foreground mb-4">
                  Generate a due diligence report for your project.
                </p>
                <Button
                  onClick={() => guardedViewReport()}
                  className="w-full flex items-center justify-center gap-2"
                  disabled={reportJobBlocking || isPreparingReport}
                  aria-busy={isPreparingReport}
                >
                  {isPreparingReport ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileText className="h-4 w-4" />
                  )}
                  {reportJobBlocking ? 'Generating…' : isPreparingReport ? 'Preparing…' : 'Generate Report'}
                </Button>
              </div>
              {reportJobBlocking && (
                <div className="rounded-lg border bg-background/60 p-4 shadow-sm space-y-3">
                  <div className="flex items-center gap-2">
                    {isSubmittingJob || jobStatus?.status === 'processing' ? (
                      <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden />
                    ) : (
                      <Clock className="h-5 w-5 text-muted-foreground" aria-hidden />
                    )}
                    <h4 className="text-sm font-semibold text-foreground">
                      {isSubmittingJob
                        ? 'Submitting report job'
                        : jobStatus?.status === 'queued'
                          ? 'Report in queue'
                          : 'Generating report'}
                    </h4>
                  </div>
                  {isSubmittingJob ? (
                    <p className="text-sm text-muted-foreground">Preparing your request...</p>
                  ) : jobStatus?.status === 'queued' ? (
                    <p className="text-sm text-muted-foreground">
                      Your report is in the queue and will start shortly. You do not need to refresh.
                    </p>
                  ) : (
                    (() => {
                      const raw =
                        jobPreStreamHint ||
                        jobStatus?.message ||
                        'Processing selected sections on the server…';
                      const m = raw.match(/^Completed\s+(\d+)\/(\d+)\s*:\s*(.+)$/i);
                      if (m) {
                        return (
                          <p className="text-sm text-muted-foreground flex items-start gap-2">
                            <Check className="h-4 w-4 text-green-600 shrink-0 mt-0.5" aria-hidden />
                            <span>
                              {m[1]}/{m[2]}: {m[3]}
                            </span>
                          </p>
                        );
                      }
                      return <p className="text-sm text-muted-foreground">{raw}</p>;
                    })()
                  )}
                  {jobShowLongWaitTip && (
                    <p className="text-sm text-amber-800 dark:text-amber-200/90">
                      This report is taking longer than usual. Please be patient—it may still be generating.
                    </p>
                  )}
                  {!!lastRequestedReportName.trim() && (
                    <p className="text-xs text-muted-foreground">
                      Report name:{' '}
                      <span className="font-medium text-foreground">{lastRequestedReportName}</span>
                    </p>
                  )}
                  {!!lastRequestedSections.length && (
                    <p className="text-xs text-muted-foreground">
                      Selected items: <span className="font-medium text-foreground">{lastRequestedSections.length}</span>
                    </p>
                  )}
                  {(jobStatus?.status === 'processing' || (jobStatus?.total != null && jobStatus.total > 0)) && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {jobStatus?.completed ?? 0} / {jobStatus?.total ?? 0} sections
                      </p>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full bg-primary transition-all"
                          style={{
                            width: `${jobStatus?.total ? Math.max(8, ((jobStatus?.completed ?? 0) / jobStatus.total) * 100) : 20}%`,
                          }}
                        />
                      </div>
                    </>
                  )}
                  {jobStatus?.status === 'processing' && (jobStatus.stage || (jobStatus.attempt ?? 0) > 1) && (
                    <p className="text-xs text-muted-foreground">
                      {jobStatus.stage ? REPORT_STAGE_LABELS[jobStatus.stage] ?? jobStatus.stage : null}
                      {(jobStatus.attempt ?? 0) > 1 ? ` (restarted, attempt ${jobStatus.attempt})` : null}
                    </p>
                  )}
                  {jobStatusHint && (
                    <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                      {jobStatusHint}
                    </p>
                  )}
                  {jobStatusError && (
                    <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                      {jobStatusError}
                    </p>
                  )}
                  {pendingJobId && jobStatus?.canCancel && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      disabled={jobActionBusy === `cancel-${pendingJobId}`}
                      onClick={() => handleCancelReportJob(pendingJobId)}
                    >
                      {jobActionBusy === `cancel-${pendingJobId}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
                      Cancel report
                    </Button>
                  )}
                </div>
              )}
              {reportJobs.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-sm font-medium text-foreground">Previous generations</h4>
                  {reportJobsLoading ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading…
                    </div>
                  ) : (
                    <ul className="space-y-2 max-h-48 overflow-y-auto rounded-md border bg-muted/20 p-2">
                      {reportJobRows.map(({ job, timeLabel, nameLabel, canView }) => {
                        return (
                          <li key={job.id} className="flex items-center justify-between gap-2 py-1.5 px-2 rounded border bg-background/60">
                            <div className="min-w-0 flex-1">
                              <span className="text-sm font-medium text-foreground truncate block">{nameLabel}</span>
                              {timeLabel ? (
                                <span className="text-xs text-muted-foreground">{timeLabel}</span>
                              ) : null}
                            </div>
                            <span
                              className="text-xs capitalize text-muted-foreground shrink-0 flex items-center gap-1"
                              title={job.error_message || job.status}
                            >
                              {job.status === 'completed' ? (
                                <Check className="h-4 w-4 text-green-600" aria-label="Completed" />
                              ) : job.status === 'completed_with_warnings' ? (
                                <AlertTriangle className="h-4 w-4 text-amber-500" aria-label="Completed with warnings" />
                              ) : (
                                job.status
                              )}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              {job.can_retry && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs"
                                  disabled={!!jobActionBusy || reportJobBlocking}
                                  onClick={() => handleRetryReportJob(job.id)}
                                  title="Generate this report again"
                                >
                                  {jobActionBusy === `retry-${job.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                                  Retry
                                </Button>
                              )}
                              {canView && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs"
                                  onClick={()=>window.open(`/report/${projectId}?jobId=${job.id}`,"_blank")}
                                >
                                  View
                                </Button>
                              )}
                              {job.has_pdf && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs"
                                  disabled={downloadingExport === `${job.id}-pdf`}
                                  onClick={() => handleDownloadReportExport(job.id, 'pdf')}
                                >
                                  {downloadingExport === `${job.id}-pdf` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                                  PDF
                                </Button>
                              )}
                              {job.has_docx && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs"
                                  disabled={downloadingExport === `${job.id}-docx`}
                                  onClick={() => handleDownloadReportExport(job.id, 'docx')}
                                >
                                  {downloadingExport === `${job.id}-docx` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                                  DOCX
                                </Button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </TabsContent>
        </div>

        <ReportSectionSelectionModal
          open={showSectionModal}
          onOpenChange={setShowSectionModal}
          projectType={projectType || 'solar'}
          projectComponents={projectComponents}
          projectId={projectId}
          projectName={projectName}
          onGenerate={guardedGenerateReport}
          isSubmitting={isSubmittingJob}
        />

        {user?.organizationId && (
          <>
            <ReportPaymentModal
              open={showReportPaymentModal}
              onOpenChange={(open) => {
                setShowReportPaymentModal(open);
                if (!open) {
                  isPaymentRequired.current = false;
                }
              }}
              organizationId={user.organizationId}
              reportId={projectId}
              projectName={projectName || 'Untitled Project'}
              onProceedToEmbeddedCheckout={() => {
                setEmbeddedMode('report');
                setEmbeddedCreditCount(0);
                setShowReportPaymentModal(false);
                setShowEmbeddedCheckout(true);
              }}
              onPaymentSuccess={() => {
                setShowReportPaymentModal(false);
                isPaymentRequired.current = false;
              }}
            />
            <CreditTopUpModal
              open={showCreditTopUpModal}
              onOpenChange={(open) => {
                setShowCreditTopUpModal(open);
                if (!open) {
                  isPaymentRequired.current = false;
                }
              }}
              organizationId={user.organizationId}
              currentCredits={currentCredits}
              onProceedToEmbeddedCheckout={(creditCount) => {
                setEmbeddedMode('topup');
                setEmbeddedCreditCount(creditCount);
                setShowCreditTopUpModal(false);
                setShowEmbeddedCheckout(true);
              }}
              onTopUpSuccess={() => {
                setShowCreditTopUpModal(false);
                isPaymentRequired.current = false;
              }}
            />

            {showEmbeddedCheckout && (
              <MapEmbeddedCheckoutPanel
                open={showEmbeddedCheckout}
                mode={embeddedMode}
                organizationId={user.organizationId}
                reportId={projectId}
                projectName={projectName || 'Untitled Project'}
                creditCount={embeddedCreditCount}
                onCancel={() => {
                  setShowEmbeddedCheckout(false);
                  isPaymentRequired.current = false;
                }}
                onComplete={handleEmbeddedPaymentComplete}
              />
            )}
          </>
        )}

        {/* Fixed Bottom Navigation */}
        <div className="flex justify-between p-4 border-t bg-background/80 flex-shrink-0 mt-auto">
          {currentStep !== 'constraint' && (
            <Button
              variant="outline"
              onClick={() => guardedBack()}
              className="flex items-center gap-2"
              disabled={!!loadingStep || isGeneratingConstraints || isNavigating}
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
          )}
          {(() => {
            if (currentStep === 'report') return false;
            const canProceed =
              currentStep === 'constraint'
                ? !!constraintData
                : currentStep === 'bess-layout'
                  ? (hasBessLayout && !showBessInputPanel)
                  : true;
            return canProceed;
          })() && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className={`ml-auto inline-flex ${currentStep === 'bess-layout' && isEditingLayout ? 'cursor-not-allowed' : ''}`}
                  >
                    <Button
                      onClick={() => guardedNext()}
                      className="flex items-center gap-2"
                      disabled={!!loadingStep || isGeneratingConstraints || isNavigating || (currentStep === 'bess-layout' && isEditingLayout)}
                      aria-busy={isNavigatingNext}
                      title={
                        currentStep === 'bess-layout' && isEditingLayout
                          ? 'Please finish editing the layout before proceeding.'
                          : 'Generate a due diligence report for your project.'
                      }
                    >
                      Next
                      {isNavigatingNext ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
                    </Button>
                  </span>
                </TooltipTrigger>
                {currentStep === 'bess-layout' && isEditingLayout && (
                  <TooltipContent side="top">
                    <p>Please finish editing the layout before proceeding.</p>
                  </TooltipContent>
                )}
              </Tooltip>
            </TooltipProvider>
          )}
        </div>
      </Tabs>
      <ConstraintMapLegend
        items={constraintLegendItems}
        visible={open && currentStep === 'constraint' && !!constraintData}
      />
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default GeneratedReportPanel;