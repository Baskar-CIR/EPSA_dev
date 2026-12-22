import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import usePageView from '@/hooks/usePageView';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { ReportLayout, type ReportJson } from '@/components/report/ReportLayout';
import { ReportSectionDetails } from '@/components/report/components/ReportSectionDetails';
import { ChunkedReportView } from '@/components/report/ChunkedReportView';
import type { ReportSection } from '@/components/report/components/Sidebar';
import { LoadingScreen } from '@/components/loading-screen';
import { Button } from '@/components/ui/button';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useUser } from '@/contexts/UserContext';
import { useTheme } from '@/contexts/theme-context';
import { ReportPaymentModal } from '@/components/ReportPaymentModal';
import { CreditTopUpModal } from '@/components/CreditTopUpModal';
import {
  useReportJobStatus,
  cancelReportJob,
  isViewableStatus,
  REPORT_STAGE_LABELS,
} from '@/hooks/useReportJobStatus';
import { useReportManifest } from '@/hooks/useReportManifest';
import {
  isReportJobPushOriginForThisTab,
  registerReportJobPushOrigin,
  reassertReportJobPushOriginInServiceWorker,
  unregisterReportJobPushOrigin,
} from '@/lib/reportJobPushOrigin';
import { flashReportReadyTitleForOriginator } from '@/lib/reportReadyTabTitle';
import { toast } from 'sonner';
import {
  PROJECT_DISPLAY_NAME_MAX_LEN,
  validateDisplayNameWithMax,
} from '@/lib/displayNameValidation';
import {
  captureNameBeforeOptimisticUpdate,
  rollbackProjectNameOnSaveFailure,
} from '@/lib/optimisticProjectName';
import { Loader2, MapPin, FileText, Check, Clock } from 'lucide-react';
import {
  mergeSectionLists,
  primaryProjectType,
  projectComponents,
  projectTypeLabel,
  type ProjectType,
  type ProjectTypeFields,
} from '@/constants/projectTypes';

interface ProjectData {
  id: string;
  projectName: string;  // matches Firebase field exactly
  projectType: 'solar' | 'bess' | 'datacenter';  // matches Firebase field exactly
  /** Hybrid projects: the other technologies (see constants/projectTypes). */
  projectComponents?: ProjectType[];
  createdAt: string;
  updatedAt: string;
  projectLocation: string;
}

function normalizeLocationName(location: any): string {
  if (!location) return '';
  if (typeof location === 'string') return location;
  if (typeof location === 'object') {
    const city = location.city || location.locality;
    const county = location.county || location.county_name;
    const state = location.state || location.state_code || location.stateCode;
    const formatted = [city, county, state].filter(Boolean).join(', ');
    return formatted || '';
  }
  return '';
}

// Helper function to normalize and validate projectType from Firebase
function normalizeProjectType(projectType: any): 'solar' | 'bess' | 'datacenter' {
  if (!projectType || typeof projectType !== 'string') {
    return 'solar'; // Default fallback
  }
  
  // Normalize to lowercase and trim whitespace
  const normalized = projectType.toLowerCase().trim();
  
  // Validate against allowed values
  if (normalized === 'bess' || normalized === 'datacenter' || normalized === 'solar') {
    return normalized as 'solar' | 'bess' | 'datacenter';
  }
  
  // If invalid value, default to solar
  console.warn(`Invalid projectType "${projectType}" found in Firebase, defaulting to "solar"`);
  return 'solar';
}

async function fetchProjectByNo(projectNo: string): Promise<ProjectData | null> {
  try {
    const projectRef = doc(db, 'projects', projectNo);
    const projectSnap = await getDoc(projectRef);
    
    if (projectSnap.exists()) {
      const data = projectSnap.data();
      return {
        id: projectSnap.id,
        projectName: data.projectName || 'Untitled Project',  // matches exact default from Firebase
        projectType: normalizeProjectType(data.projectType), // Normalize and validate projectType
        projectComponents: projectComponents({ projectType: normalizeProjectType(data.projectType), projectComponents: data.projectComponents }),
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        projectLocation: normalizeLocationName(data.projectLocation),
      };
    }
    return null;
  } catch (error) {
    console.error('Error fetching project:', error);
    return null;
  }
}

// Define the report sections for Solar and BESS (initially identical; customize BESS later)
const SOLAR_SECTIONS: ReportSection[] = [
  { id: "executive-summary", title: "Executive Summary"},
  { id: "feasibility-matrix", title: "Feasibility Score Matrix"},
  { id: "county-sentiment-analysis", title: "County Sentiment Analysis"},
  { id: "site-access", title: "Site Access"},
  { id: "land-ownership-details", title: "Land & Ownership Details"},
  { id: "solar-resource", title: "Solar Resource Assessment"},
  { id: "meteorology-assessment", title: "Meteorology Assessment"},
  { id: "constraint-map-analysis", title: "Constraint Map Analysis"},
  { id: "iso-procedure-timeline", title: "ISO Procedure and Timeline"},
  { id: "system-design-equipment", title: "PV System Design & Equipment"},
  { id: "energy-yield-analysis", title: "Energy Yield Analysis"},
  { id: "power-plants", title: "Nearby Power Plants"},
  { id: "gas-pipelines", title: "Nearby Gas Pipelines"},
  { id: "quality-of-life", title: "Quality of Life"},
  { id: "aviation-communication-compliance", title: "Aviation and Communication Compliance"},
  { id: "electrical", title: "Electrical Infrastructure"},
  { id: "environmental-due-diligence", title: "Environmental Due Diligence"},
  { id: "protected-species-analysis", title: " Protected Species"},
  { id: "topography", title: "Topography Analysis"},
  { id: "soil-survey", title: "Soil Survey"},
  { id: "permitting", title: "Permitting", isBeta: true },
  { id: "zoning", title: "Zoning"},
  { id: "financial-incentives", title: "Financial Incentives"},
  { id: "hurricanes", title: "Hurricane Analysis"},
];

const BESS_SECTIONS: ReportSection[] = [
  { id: "executive-summary", title: "Executive Summary"},
  { id: "feasibility-matrix", title: "Feasibility Score Matrix"},
  { id: "county-sentiment-analysis", title: "County Sentiment Analysis"},
  { id: "technology-overview", title: "Technology Overview"},
  { id: "site-access", title: "Site Access"},
  { id: "land-ownership-details", title: "Land & Ownership Details"},
  { id: "solar-resource", title: "Solar Resource Assessment"},
  { id: "meteorology-assessment", title: "Meteorology Assessment"},
  { id: "constraint-map-analysis", title: "Constraint Map Analysis"},
  { id: "battery-sizing", title: "Battery Sizing"},
  { id: "iso-procedure-timeline", title: "ISO Procedure and Timeline"},
  { id: "power-plants", title: "Nearby Power Plants"},
  { id: "gas-pipelines", title: "Nearby Gas Pipelines"},
  { id: "quality-of-life", title: "Quality of Life"},
  { id: "aviation-communication-compliance", title: "Aviation and Communication Compliance"},
  { id: "electrical", title: "Electrical Infrastructure"},
  { id: "environmental-due-diligence", title: "Environmental Due Diligence"},
  { id: "protected-species-analysis", title: " Protected Species"},
  { id: "topography", title: "Topography Analysis"},
  { id: "soil-survey", title: "Soil Survey"},
  { id: "permitting", title: "Permitting", isBeta: true },
  { id: "zoning", title: "Zoning"},
  { id: "financial-incentives", title: "Financial Incentives"},
  { id: "hurricanes", title: "Hurricane Analysis"},
];

const DATACENTER_SECTIONS: ReportSection[] = [
  { id: "executive-summary", title: "Executive Summary"},
  { id: "feasibility-matrix", title: "Feasibility Score Matrix"},
  { id: "county-sentiment-analysis", title: "County Sentiment Analysis"},
  { id: "site-access", title: "Site Access"},
  { id: "land-ownership-details", title: "Land & Ownership Details"},
  { id: "solar-resource", title: "Solar Resource Assessment"},
  { id: "meteorology-assessment", title: "Climate and Risk Assessment"},
  { id: "constraint-map-analysis", title: "Constraint Map Analysis"},
  { id: "existing-datacenters", title: "Existing Datacenters"},
  { id: "power-plants", title: "Nearby Power Plants"},
  { id: "gas-pipelines", title: "Nearby Gas Pipelines"},
  { id: "nearby-water-body", title: "Nearby Water Body"},
  { id: "water-wells", title: "Water Wells"},
  { id: "fiber-optics", title: "Fiber Optics"},
  { id: "quality-of-life", title: "Quality of Life"},
  { id: "aviation-communication-compliance", title: "Aviation and Communication Compliance"},
  { id: "electrical", title: "Electrical Infrastructure"},
  { id: "environmental-due-diligence", title: "Environmental Due Diligence"},
  { id: "protected-species-analysis", title: " Protected Species"},
  { id: "topography", title: "Topography Analysis"},
  { id: "soil-survey", title: "Soil Survey"},
  { id: "permitting", title: "Permitting", isBeta: true },
  { id: "zoning", title: "Zoning"},
  { id: "financial-incentives", title: "Financial Incentives"},
  { id: "hurricanes", title: "Hurricane Analysis"},
];

const SECTIONS_BY_TYPE: Record<ProjectType, ReportSection[]> = {
  solar: SOLAR_SECTIONS,
  bess: BESS_SECTIONS,
  datacenter: DATACENTER_SECTIONS,
};

/** Report sections for a project; a hybrid gets the union of its technologies' sections. */
const sectionsForProject = (project?: ProjectTypeFields | null): ReportSection[] =>
  mergeSectionLists(
    SECTIONS_BY_TYPE[primaryProjectType(project)],
    projectComponents(project).map((type) => SECTIONS_BY_TYPE[type]),
  );

// Debounce utility function
const debounce = <T extends (...args: any[]) => any>(
  func: T,
  wait: number
): ((...args: Parameters<T>) => void) => {
  let timeout: NodeJS.Timeout;
  return (...args: Parameters<T>) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
};

export default function ReportPage() {
  usePageView();
  const { theme } = useTheme();
  const { projectNo } = useParams<{ projectNo: string }>();
  const navigate = useNavigate();
  const { user } = useUser();
  const [isLoading, setIsLoading] = useState(true);
  const [activeSection, setActiveSection] = useState<string>(SOLAR_SECTIONS[0].id);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [projectData, setProjectData] = useState<ProjectData | null>(null);
  const [paymentRequired, setPaymentRequired] = useState(false);
  const [paymentDetails, setPaymentDetails] = useState<any>(null);
  const [showReportPaymentModal, setShowReportPaymentModal] = useState(false);
  const [showCreditTopUpModal, setShowCreditTopUpModal] = useState(false);
  const [currentCredits, setCurrentCredits] = useState(0);
  const [reportData, setReportData] = useState<ReportJson | null | undefined>(undefined);
  /** Set when GET /reports/jobs/:id/report fails (jobId flow only). */
  const [reportJobError, setReportJobError] = useState<string | null>(null);
  const [pendingJobId, setPendingJobId] = useState<string | null>(null);
  const [isSubmittingJob, setIsSubmittingJob] = useState(false);
  const startedJobRequestRef = useRef<string | null>(null);
  const staleJobNoticeShownRef = useRef(false);
  const isDarkMode = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  const [searchParams, setSearchParams] = useSearchParams();
  const jobId = searchParams.get('jobId');
  const shouldStartJob = (searchParams.get('startJob') || '').startsWith('1');
  const selectedSections = useMemo(() => {
    const raw = searchParams.get('selectedSections');
    if (!raw) return [];
    return raw
      .split(',')
      .map((section) => section.trim())
      .filter((section) => section.length > 0);
  }, [searchParams]);
  const {
    status: jobStatus,
    error: jobStatusError,
    statusHint: jobStatusHint,
    staleAbandoned: jobStaleAbandoned,
    showLongWaitTip: jobShowLongWaitTip,
    preStreamHint: jobPreStreamHint,
  } = useReportJobStatus(pendingJobId);

  useEffect(() => {
    reassertReportJobPushOriginInServiceWorker(pendingJobId);
  }, [pendingJobId]);

  const startRequestKey = useMemo(() => {
    if (!projectNo || !shouldStartJob || selectedSections.length === 0) return '';
    return `${projectNo}::${selectedSections.join('|')}`;
  }, [projectNo, shouldStartJob, selectedSections]);

  // --- Manifest-based chunked loading (replaces monolithic GET /jobs/{id}/report) ---
  // jobId is set in URL only after the job completes (see pendingJobId→jobId transition above).
  // When pendingJobId is still active, jobId isn't in the URL yet, so this stays null.
  const completedJobId = jobId && !pendingJobId ? jobId : null;
  const { manifest, isLoading: isManifestLoading, error: manifestError } = useReportManifest(completedJobId);

  // Legacy reports: fetch full report.json at once (all sections in Zustand simultaneously)
  const isLegacyFlow = !!manifest && manifest.legacy;
  const [isSectionLoading, setIsSectionLoading] = useState(false);
  const legacyFetchedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isLegacyFlow || !completedJobId) return;
    if (legacyFetchedRef.current === completedJobId) return;
    legacyFetchedRef.current = completedJobId;
    setIsSectionLoading(true);

    (async () => {
      try {
        const { api } = await import('@/lib/api');
        const { data } = await api.get(`/reports/jobs/${completedJobId}/report`);
        setReportData(data as any);
        setReportJobError(null);
      } catch (err: any) {
        const msg = err?.response?.data?.detail ?? err?.message ?? 'Failed to load report';
        setReportJobError(typeof msg === 'string' ? msg : JSON.stringify(msg));
      } finally {
        setIsSectionLoading(false);
      }
    })();
  }, [isLegacyFlow, completedJobId]);

  // Propagate manifest errors
  useEffect(() => {
    if (manifestError) setReportJobError(manifestError);
  }, [manifestError]);

  // When no jobId, clear reportData (use stream flow)
  useEffect(() => {
    if (!jobId) {
      setReportData(undefined);
      setReportJobError(null);
    }
  }, [jobId]);

  // If another tab or session left a queued/processing job, pick it up (no startJob in URL).
  useEffect(() => {
    if (jobId || !projectNo || pendingJobId || isSubmittingJob || shouldStartJob) return;
    let cancelled = false;
    (async () => {
      try {
        const { api } = await import('@/lib/api');
        const { data } = await api.get<
          Array<{ id: string; status: string; created_at?: string | null }>
        >('/reports/jobs', {
          params: { project_id: projectNo },
        });
        if (cancelled || !Array.isArray(data)) return;
        const maxTrackMs = 3 * 60 * 60 * 1000;
        const active = data.find((j) => {
          if (j.status !== 'queued' && j.status !== 'processing') return false;
          const raw = j.created_at;
          if (!raw) return true;
          const t = Date.parse(raw);
          if (Number.isNaN(t)) return true;
          return Date.now() - t < maxTrackMs;
        });
        if (active?.id) setPendingJobId(active.id);
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [jobId, projectNo, pendingJobId, isSubmittingJob, shouldStartJob]);

  useEffect(() => {
    if (jobId || !projectNo || !shouldStartJob || selectedSections.length === 0) return;
    if (paymentRequired || pendingJobId || isSubmittingJob) return;
    if (!startRequestKey) return;
    if (startedJobRequestRef.current === startRequestKey) return;
    startedJobRequestRef.current = startRequestKey;
    setIsSubmittingJob(true);

    (async () => {
      try {
        const { api } = await import('@/lib/api');
        const { getStoredFcmFingerprint } = await import('@/lib/fcmRegistrationFingerprint');
        const { syncFcmTokenWhenPermissionGranted } = await import('@/lib/pushNotifications');
        await syncFcmTokenWhenPermissionGranted();
        const notifyFp = getStoredFcmFingerprint();
        const { data } = await api.post('/reports/jobs', {
          project_id: projectNo,
          selected_sections: selectedSections,
          project_type: projectData?.projectType || 'solar',
          ...(notifyFp ? { notify_fcm_fingerprint: notifyFp } : {}),
        });

        const startedJobId = data.job_id as string | undefined;
        if (startedJobId) {
          registerReportJobPushOrigin(startedJobId);
        }
        setPendingJobId(data.job_id);
      } catch (err: any) {
        const res = err?.response;
        if (res?.status === 409) {
          const existingId = res?.data?.existing_job_id;
          if (typeof existingId === 'string' && existingId) {
            setPendingJobId(existingId);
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
          setPaymentRequired(true);
          setPaymentDetails(data);
          if (data.requires_credits) {
            setCurrentCredits(data.credits_available || 0);
            setShowCreditTopUpModal(true);
          } else {
            setShowReportPaymentModal(true);
          }
          return;
        }
        // Non-payment errors can be retried.
        startedJobRequestRef.current = null;
        toast.error(res?.data?.detail || res?.data?.message || (err?.message ?? 'Failed to start report'));
      } finally {
        setIsSubmittingJob(false);
      }
    })();
  }, [
    jobId,
    projectNo,
    shouldStartJob,
    selectedSections,
    paymentRequired,
    pendingJobId,
    isSubmittingJob,
    startRequestKey,
    projectData?.projectType,
  ]);

  useEffect(() => {
    if (isViewableStatus(jobStatus?.status) && pendingJobId) {
      const originTab = isReportJobPushOriginForThisTab(pendingJobId);
      unregisterReportJobPushOrigin(pendingJobId);
      if (originTab) {
        flashReportReadyTitleForOriginator('Report generated');
        if (jobStatus?.status === 'completed_with_warnings') {
          toast.warning(`Report generated with warnings. ${jobStatus.warning ?? ''}`.trim());
        }
      }
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('jobId', pendingJobId);
      nextParams.delete('startJob');
      nextParams.delete('selectedSections');
      setSearchParams(nextParams, { replace: true });
      setPendingJobId(null);
      return;
    }

    if (jobStatus?.status === 'failed' || jobStatus?.status === 'cancelled') {
      const message =
        jobStatus.status === 'cancelled'
          ? 'Report cancelled. You were not charged.'
          : jobStatus.error || jobStatus.message || 'Report generation failed';
      const show = (text: string) =>
        jobStatus.status === 'cancelled' ? toast.info(text) : toast.error(text);
      if (pendingJobId) {
        const showFailureToast = isReportJobPushOriginForThisTab(pendingJobId);
        unregisterReportJobPushOrigin(pendingJobId);
        if (showFailureToast) show(message);
      } else {
        show(message);
      }
      setPendingJobId(null);
    }
  }, [jobStatus, pendingJobId, searchParams, setSearchParams]);

  useEffect(() => {
    if (!pendingJobId) {
      staleJobNoticeShownRef.current = false;
      return;
    }
    if (!jobStaleAbandoned || staleJobNoticeShownRef.current) return;
    staleJobNoticeShownRef.current = true;
    toast.info(
      'Live updates stopped: this report has been active over 3 hours and may have stalled. You can start a new report from the map.'
    );
    unregisterReportJobPushOrigin(pendingJobId);
    setPendingJobId(null);
  }, [jobStaleAbandoned, pendingJobId]);

  useEffect(() => {
    if (projectNo) {
      setIsLoading(true);
      (async () => {
        try {
          const data = await fetchProjectByNo(projectNo);
          if (data) {
            setProjectData(data);
          } else {
            // If project not found, set default values
            setProjectData({
              id: projectNo,
              projectName: "Untitled Project",
              projectType: "solar" as 'solar' | 'bess' | 'datacenter',
              projectLocation: "",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
          }
          setIsLoading(false);
        } catch (error) {
          console.error('Error loading project:', error);
          setIsLoading(false);
        }
      })();
    } else {
      setIsLoading(false);
    }
  }, [projectNo]);

  // Prefer a section the user actually generated. Resetting to Executive Summary
  // on project-type load races the child auto-select and leaves a forever-shimmer
  // when that section was not in the job.
  useEffect(() => {
    if (!projectData) return;
    const list = sectionsForProject(projectData);
    const allowed = new Set(list.map((s) => s.id));
    const fromQuery = selectedSections.find((id) => allowed.has(id));
    if (fromQuery) {
      setActiveSection(fromQuery);
      return;
    }
    setActiveSection((current) => (allowed.has(current) ? current : list[0].id));
  }, [projectData?.projectType, projectData?.projectComponents, selectedSections]);

  // Debounced Firebase update — previousName captured before optimistic UI update
  const updateProjectInFirebase = useCallback(
    async (name: string, previousName: string) => {
      if (!projectNo || !projectData) return;

      setIsUpdating(true);
      try {
        const projectRef = doc(db, 'projects', projectNo);
        await updateDoc(projectRef, {
          projectName: name,
          updatedAt: new Date().toISOString(),
        });
        toast.success('Project name saved');
      } catch (error) {
        console.error('Error updating project name:', error);
        toast.error('Failed to save project name. Reverted to the previous name.');
        setProjectData((prev) => rollbackProjectNameOnSaveFailure(prev, previousName));
      } finally {
        setIsUpdating(false);
      }
    },
    [projectNo, projectData]
  );

  // Create debounced version of the update function
  const debouncedUpdate = useCallback(
    debounce(updateProjectInFirebase, 1000), // 1 second delay
    [updateProjectInFirebase]
  );

  const handleBack = () => {
    navigate(`/map?projectId=${projectNo}`);
  };

  const handleDownload = async () => {
    setIsGenerating(true);
    try {
      // TODO: Implement report download
      await new Promise(resolve => setTimeout(resolve, 2000)); // Simulated delay
    } finally {
      setIsGenerating(false);
    }
  };

  const handleProjectNameChange = (name: string) => {
    if (!projectData) return;
    const check = validateDisplayNameWithMax(
      name,
      PROJECT_DISPLAY_NAME_MAX_LEN,
      'Project name'
    );
    if (!check.ok) {
      toast.error(check.message || 'Invalid project name');
      return;
    }
    const trimmed = check.trimmed;
    const { optimisticName, previousName } = captureNameBeforeOptimisticUpdate(
      projectData.projectName,
      trimmed
    );

    setProjectData((prev) =>
      prev
        ? {
            ...prev,
            projectName: optimisticName,
            updatedAt: new Date().toISOString(),
          }
        : null
    );

    debouncedUpdate(optimisticName, previousName);
  };

  if (!projectNo) {
    return <div>Project not found</div>;
  }
  /** Layout shows skeletons while manifest or active section is loading. */
  const isJobReportLoading = !!completedJobId && (isManifestLoading || (reportData === undefined && !manifestError));

  // Show global loading screen only while fetching project metadata from Firebase
  if (isLoading || !projectData) {
    return <LoadingScreen isLoading fullScreen />;
  }

  const organizationId = user?.organizationId || '';

  // Choose sections based on project type
  const sectionsToUse: ReportSection[] = sectionsForProject(projectData);

  const paymentModals = organizationId && projectData ? (
    <>
      <ReportPaymentModal
        open={showReportPaymentModal}
        onOpenChange={(open) => {
          setShowReportPaymentModal(open);
          if (!open && !paymentDetails?.already_paid) {
            // If modal is closed without payment, redirect back
            navigate(-1);
          }
        }}
        organizationId={organizationId}
        reportId={projectNo}
        projectName={projectData.projectName}
        onPaymentSuccess={() => {
          setShowReportPaymentModal(false);
          setPaymentRequired(false);
          // Reload page to refresh payment status
          window.location.reload();
        }}
      />
      <CreditTopUpModal
        open={showCreditTopUpModal}
        onOpenChange={(open) => {
          setShowCreditTopUpModal(open);
          if (!open && !paymentDetails?.already_paid) {
            // If modal is closed without payment, redirect back
            navigate(-1);
          }
        }}
        organizationId={organizationId}
        currentCredits={currentCredits}
        onTopUpSuccess={() => {
          setShowCreditTopUpModal(false);
          setPaymentRequired(false);
          // Reload page to refresh payment status
          window.location.reload();
        }}
      />
    </>
  ) : null;

  if (!jobId) {
    const isProcessing =
      isSubmittingJob || (!!pendingJobId && !jobStaleAbandoned);
    const showProgressSpinner =
      isSubmittingJob || jobStatus?.status === 'processing';
    const processingTitle = isSubmittingJob
      ? 'Submitting report job'
      : jobStatus?.status === 'queued'
        ? 'Report in queue'
        : 'Generating report';
    const processingMessage = isSubmittingJob
      ? 'Preparing your request...'
      : jobStatus?.status === 'queued'
        ? 'Your report is in the queue and will start shortly. You do not need to refresh this page.'
        : jobPreStreamHint ||
          jobStatus?.message ||
          'Processing selected sections on the server…';

    return (
      <>
        <div className="min-h-screen bg-background px-6 py-10">
          <div className="mx-auto grid w-full max-w-5xl gap-6 lg:grid-cols-[1.2fr_1fr]">
            <div className="rounded-2xl border bg-card/60 p-7 backdrop-blur-sm">
              <div className="mb-5 flex items-center gap-3">
                <img
                  src={isDarkMode ? "/img/epsa_icon_white.png" : "/img/epsa_icon_dark.png"}
                  alt="EPSA Logo"
                  className="h-11 w-auto"
                />
                <div>
                  <p className="text-lg font-semibold">EPSA Report</p>
                  <p className="text-sm text-muted-foreground">Your report page</p>
                </div>
              </div>

              <div className="space-y-3 rounded-xl border bg-background/70 p-4">
                <div className="flex items-start gap-2 text-sm">
                  <FileText className="mt-0.5 h-4 w-4 text-primary" />
                  <div>
                    <p className="font-medium">{projectData.projectName}</p>
                    <p className="text-muted-foreground">Project Type: {projectTypeLabel(projectData).toUpperCase()}</p>
                  </div>
                </div>
                <div className="flex items-start gap-2 text-sm">
                  <MapPin className="mt-0.5 h-4 w-4 text-primary" />
                  <p className="text-muted-foreground">{projectData.projectLocation || 'Location not set yet'}</p>
                </div>
                <p className="text-sm text-muted-foreground">
                  Selected items: <span className="font-medium text-foreground">{selectedSections.length}</span>
                </p>
              </div>

              <div className="mt-5 text-sm text-muted-foreground">
                {isProcessing
                  ? 'Please wait. We are creating your report.'
                  : 'Select sections on the map, then click Generate Report.'}
              </div>
            </div>

            <div className="rounded-2xl border bg-card p-7 shadow-sm">
              {isProcessing ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2">
                    {showProgressSpinner ? (
                      <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden />
                    ) : (
                      <Clock className="h-5 w-5 text-muted-foreground" aria-hidden />
                    )}
                    <h2 className="text-lg font-semibold">{processingTitle}</h2>
                  </div>
                  {(() => {
                    const raw = processingMessage;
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
                  })()}
                  {jobShowLongWaitTip && (
                    <p className="text-sm text-amber-800 dark:text-amber-200/90">
                      This report is taking longer than usual. Please be patient—it may still be generating.
                    </p>
                  )}
                  {(jobStatus?.status === 'processing' || (jobStatus?.total != null && jobStatus?.total > 0)) && (
                    <p className="text-xs text-muted-foreground">
                      {jobStatus?.completed ?? 0} / {jobStatus?.total ?? 0} sections
                      {jobStatus?.stage ? ` · ${REPORT_STAGE_LABELS[jobStatus.stage] ?? jobStatus.stage}` : ''}
                      {(jobStatus?.attempt ?? 0) > 1 ? ` · restarted (attempt ${jobStatus?.attempt})` : ''}
                    </p>
                  )}
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{
                        width: `${jobStatus?.total ? Math.max(8, ((jobStatus?.completed ?? 0) / jobStatus.total) * 100) : 20}%`,
                      }}
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <h2 className="text-lg font-semibold">No generated report yet</h2>
                  <p className="text-sm text-muted-foreground">
                    Your report will start here after you choose sections on the map.
                  </p>
                  <Button variant="outline" onClick={() => navigate(-1)}>
                    Back to map
                  </Button>
                </div>
              )}

              {jobStatusHint && (
                <p className="mt-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                  {jobStatusHint}
                </p>
              )}
              {jobStatusError && (
                <p className="mt-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {jobStatusError}
                </p>
              )}
              {pendingJobId && jobStatus?.canCancel && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => {
                    cancelReportJob(pendingJobId)
                      .then(() => toast.info('Cancelling the report…'))
                      .catch((err) =>
                        toast.error(err?.response?.data?.detail ?? 'Could not cancel the report')
                      );
                  }}
                >
                  Cancel report
                </Button>
              )}
            </div>
          </div>
        </div>
        {paymentModals}
      </>
    );
  }

  // Use the new chunked flow when manifest is loaded and is not a legacy report
  const useChunkedFlow = !!manifest && !manifest.legacy && !!completedJobId;

  return (
    <>
      {useChunkedFlow ? (
        <ChunkedReportView
          projectNo={projectNo}
          projectName={projectData.projectName}
          projectType={projectData.projectType}
          projectComponents={projectData.projectComponents}
          locationName={projectData.projectLocation}
          sections={sectionsToUse}
          activeSection={activeSection}
          onSectionChange={setActiveSection}
          onBack={handleBack}
          onProjectNameChange={handleProjectNameChange}
          isSavingProjectName={isUpdating}
          manifest={manifest}
          jobId={completedJobId}
        />
      ) : (
        <ReportLayout
          projectNo={projectNo}
          projectName={projectData.projectName}
          projectType={projectData.projectType}
          projectComponents={projectData.projectComponents}
          locationName={projectData.projectLocation}
          sections={sectionsToUse}
          activeSection={activeSection}
          onSectionChange={setActiveSection}
          onBack={handleBack}
          onDownload={handleDownload}
          onProjectNameChange={handleProjectNameChange}
          isSavingProjectName={isUpdating}
          isGenerating={isGenerating}
          paymentVerified={!paymentRequired}
          reportData={jobId ? reportData : undefined}
          jobId={jobId ?? undefined}
          isJobReportLoading={isJobReportLoading}
          isSectionLoading={isSectionLoading}
          reportJobError={reportJobError}
          availableSections={manifest?.sections_available}
        >
          <ReportSectionDetails
            activeSection={activeSection}
            projectType={projectData.projectType}
            projectComponents={projectData.projectComponents}
          />
        </ReportLayout>
      )}

      {/* Payment Modals - shown on top of report page */}
      {paymentModals}

    </>
  );
}
