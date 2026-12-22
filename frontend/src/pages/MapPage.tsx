import mapboxgl from 'mapbox-gl/dist/mapbox-gl.js';
import 'mapbox-gl/dist/mapbox-gl.css';
import { mapTransformRequest } from '@/lib/geoserver';
import { useEffect, useState, useRef } from "react";
import { BasemapControl } from "@/components/map/BasemapControl";
import { BookmarkPanel } from "@/components/map/BookmarkPanel";
import { MapQuickToolbar, MapQuickToolbarRef } from "@/components/map/MapQuickToolbar";
import MeasureTool  from "@/components/map/MeasureTool";
import { Layers2, Bookmark, SunIcon, Calendar, MapPin, ArrowUpRight, ArrowRight, ChevronLeft, ChevronRight, BatteryCharging, Server, Lock } from 'lucide-react';
import DrawTool from "@/components/map/DrawTool";
import SelectTool from "@/components/map/SelectTool";
import PlacemarkTool from "@/components/map/PlacemarkTool";
import { Map3DToggle } from "@/components/map/Map3DToggle";
import { GoogleStreetViewOverlay, GoogleStreetViewOverlayRef } from "@/components/map/GoogleStreetViewOverlay";
import { StreetViewControl } from "@/components/map/StreetViewControl";
import { useSearchParams, useNavigate } from "react-router-dom";
import { LayerPanel } from "@/components/map/LayerPanel";
import { LayerLockedDialog } from "@/components/map/LayerLockedDialog";
import { layerLabel } from "@/constants/layerPacks";
import { useLayerManager } from "@/components/map/hooks/useLayerManager";
import { loadMapIcons } from '@/components/map/config/mapIcons';
import { useAuth } from '@/contexts/auth-context';
import { useUser } from '@/contexts/UserContext';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { toast } from 'sonner';
import { analyticsService } from '@/services/analytics';
import { getFirestore, collection, doc, getDoc, addDoc, Timestamp, updateDoc, query, where, orderBy, limit, getDocs, deleteField, deleteDoc } from 'firebase/firestore';
import MapTopBar, { MapTopBarRef } from '@/components/map/MapTopBar';
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createAOIMapLayers, fitMapToAOI, handleFileUpload, parseUploadFile, applyUploadedFeatures } from '@/utils/fileUploadHandler';
import { switchAOIProject, initializeAOIForProject, clearAOIProject } from '@/utils/aoiProjectSync';
import { useMapTour } from '@/hooks/useMapTour';
import ParcelFinderPanel from '@/components/map/ParcelFinderPanel';
import {
  FILENAME_SAFE_DISPLAY_NAME_RULE,
  PROJECT_DISPLAY_NAME_MAX_LEN,
  validateDisplayNameWithMax,
} from '@/schemas/displayName';
import { SentimentAnalysisLargePopup } from '@/components/map/popup/SentimentAnalysisLargePopup';
import { StateIncentivesLargePopup } from '@/components/map/popup/StateIncentivesLargePopup';
import { ProjectTypeSelect } from '@/components/project/ProjectTypeSelect';
import { ProjectTypeTag } from '@/components/project/ProjectTypeTag';
import { fromTypeSelection, toTypeSelection, type ProjectType, type ProjectTypeSelection } from '@/constants/projectTypes';


// Define the MapStyle interface directly in this file
interface MapStyle {
  name: string;
  url: string;
  thumbnail?: string;
  description?: string;
}

// Update Project interface
interface Project {
  id: string;
  projectName: string;
  projectType: 'solar' | 'bess' | 'datacenter';
  /** Hybrid projects: the other technologies (see constants/projectTypes). */
  projectComponents?: ProjectType[];
  notes?: string;
  pvSystemDesign?: {
    dc_capacity_mw?: number;
    ac_capacity_mw?: number;
    user_provided_capacity?: boolean;
  };
}

// Recent projects displayed in the inline panel (can include extra fields)
interface RecentProject {
  id: string;
  projectName: string;
  projectType: 'solar' | 'bess' | string;
  projectComponents?: string[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  location?: string;
  projectLocation?: {
    county?: string;
    state_code?: string;
  };
  pvSystemDesign?: {
    dc_capacity_mw?: number;
    ac_capacity_mw?: number;
  };
  isShared?: boolean;
}

// Define available map styles
const MAP_STYLES: MapStyle[] = [
  {
    name: "Satellite Streets",
    url: "mapbox://styles/mapbox/satellite-streets-v12",
    description: "Global satellite and aerial imagery with road and label overlay",
    thumbnail: "/img/map-styles/satellite-streets.png"
  },
  {
    name: "Outdoors",
    url: "mapbox://styles/mapbox/outdoors-v12",
    description: "General-purpose style tailored for outdoor activities and natural features",
    thumbnail: "/img/map-styles/outdoors.png"
  },
  {
    name: "Light",
    url: "mapbox://styles/mapbox/light-v11",
    description: "Subtle, light-colored base map with minimal styling",
    thumbnail: "/img/map-styles/light.png"
  },
  {
    name: "Dark",
    url: "mapbox://styles/mapbox/dark-v11",
    description: "Dark version with the same features as Light style",
    thumbnail: "/img/map-styles/dark.png"
  },
  {
    name: "Streets",
    url: "mapbox://styles/mapbox/streets-v12",
    description: "Comprehensive, detailed street map style",
    thumbnail: "/img/map-styles/streets.png"
  },
  {
    name: "Navigation Day",
    url: "mapbox://styles/mapbox/navigation-day-v1",
    description: "Designed for turn-by-turn navigation during daytime",
    thumbnail: "/img/map-styles/navigation-day.png"
  },
  {
    name: "Navigation Night",
    url: "mapbox://styles/mapbox/navigation-night-v1",
    description: "Designed for turn-by-turn navigation at night",
    thumbnail: "/img/map-styles/navigation-night.png"
  }
];

// Default map center and zoom
const DEFAULT_CENTER = [-95.7129, 37.0902];
const DEFAULT_ZOOM = 3.5;

// Note: Removed LAST_MAP_LOCATION_KEY as we now use global view when no project is active

export default function MapPage() {
  const [currentStyle, setCurrentStyle] = useState<string>(MAP_STYLES[0].url);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [measureMode, setMeasureMode] = useState<'area' | 'length' | 'delete'>('length');
  const [drawMode, setDrawMode] = useState<'aoi' | 'exclusion'>('aoi');
  const [measureUnit, setMeasureUnit] = useState<'feet' | 'miles' | 'km'>('feet');
  const [drawProperties, setDrawProperties] = useState<{
    color: string;
    epsaFeatureType: 'aoi' | 'exclusion';
  }>({
    color: '#22c55e',
    epsaFeatureType: 'aoi'
  });
  const currentProjectIdRef = useRef<string | null>(null);
  const [, setMapInstance] = useState<mapboxgl.Map | null>(null);

  // Cleanup effect when active tool changes
  useEffect(() => {
    if (mapRef.current) {
      // Reset cursor when tool changes
      const canvas = mapRef.current.getCanvas();
      if (canvas) {
        if (activeTool === null) {
          canvas.style.cursor = 'grab';
        }
      }
      
      // Note: Removed aggressive control cleanup as it was causing conflicts with individual tool cleanup
    }
  }, [activeTool]);
  const [isLayerPanelOpen, setIsLayerPanelOpen] = useState(false);
  const [isParcelFinderOpen, setIsParcelFinderOpen] = useState(false);
  const [isMapLoading, setIsMapLoading] = useState(false);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const anyPanelActive = isLayerPanelOpen || activeTool === 'bookmarks';
  const [loadProgress, setLoadProgress] = useState(0);
  const totalRequestsRef = useRef(0);
  const completedRequestsRef = useRef(0);

  const loadingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const quickToolbarRef = useRef<MapQuickToolbarRef>(null);
  const mapTopBarRef = useRef<MapTopBarRef>(null);
  const lastSwitchedProjectRef = useRef<string | null>(null);
  // Set while the file picker is open for "new project from upload"; the
  // project is only created once a valid file has been chosen.
  const pendingUploadProjectRef = useRef(false);
  const { user } = useAuth();
  const { user: userData } = useUser();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const isBasicPlan = !userData?.subscription?.planType || userData.subscription.planType === 'basic';

  const mapRef = useRef<mapboxgl.Map | null>(null);
  const [lmMap, setLmMap] = useState<mapboxgl.Map | null>(null);
  const basemapControlRef = useRef<BasemapControl | null>(null);
  const streetViewRef = useRef<GoogleStreetViewOverlayRef | null>(null);
  const [streetViewActive, setStreetViewActive] = useState(false);

  // Recent projects state (for inline dashboard-like panel)
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [isProjectsLoading, setIsProjectsLoading] = useState<boolean>(false);
  const [isLeftPanelCollapsed, setIsLeftPanelCollapsed] = useState<boolean>(false);

  useEffect(() => {
    if (basemapControlRef.current) {
      basemapControlRef.current.currentStyle = currentStyle;
    }
  }, [currentStyle]);
  
  // Persist left panel collapsed state
  useEffect(() => {
    try {
      const stored = localStorage.getItem('mapLeftPanelCollapsed');
      if (stored === '1') setIsLeftPanelCollapsed(true);
    } catch {}
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('mapLeftPanelCollapsed', isLeftPanelCollapsed ? '1' : '0');
    } catch {}
  }, [isLeftPanelCollapsed]);
  
  // Layer manager for handling parcel layers and popups
    // Disable map layer click/popup interactions while draw/measure tools are active
    const interactionsDisabled = activeTool === 'draw' || activeTool === 'measure';
    const { layerStates, handleLayerToggle, restoreVisibleLayers, sentimentPopupData, closeSentimentPopup, incentivesPopupTarget, closeIncentivesPopup, lockedLayer, dismissLockedLayer  } = useLayerManager(lmMap, { disableInteractions: interactionsDisabled });
  
  const layerStatesRef = useRef(layerStates);
    useEffect(() => {
      layerStatesRef.current = layerStates;
    }, [layerStates]);

  const restoreVisibleLayersRef = useRef(restoreVisibleLayers);
  useEffect(() => {
    restoreVisibleLayersRef.current = restoreVisibleLayers;
  }, [restoreVisibleLayers]);

  const [showProjectDialog, setShowProjectDialog] = useState(false);
  const [projectName, setProjectName] = useState("Untitled Project");
  const [projectNameError, setProjectNameError] = useState<string | null>(null);
  // Picker value: a single type or a hybrid combination id.
  const [projectTypeSelection, setProjectTypeSelection] = useState<ProjectTypeSelection>('solar');
  const [projectNotes, setProjectNotes] = useState("");
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const { resetTour } = useMapTour();

  const toggleBookmarkPanel = () => {
    setActiveTool((prev) => (prev === 'bookmarks' ? null : 'bookmarks'));
  };
  
  // Helpers for recent projects display
  const formatDate = (timestamp?: Timestamp | null): string => {
    if (!timestamp || !(timestamp instanceof Timestamp)) return '-';
    try {
      const date = timestamp.toDate();
      return date.toLocaleDateString();
    } catch {
      return '-';
    }
  };

  const formatProjectLocation = (project: RecentProject): string | undefined => {
    if (project.location) return project.location;
    const loc = project.projectLocation;
    if (!loc) return undefined;
    const parts: string[] = [];
    if (loc.county) parts.push(loc.county);
    if (loc.state_code) parts.push(loc.state_code);
    if (parts.length === 0) return undefined;
    return parts.join(', ');
  };

  // Fetch recent projects (owned and shared) similar to Dashboard
  useEffect(() => {
    const fetchRecentProjects = async () => {
      if (!user) return;
      try {
        setIsProjectsLoading(true);
        const db = getFirestore();
        const projectsRef = collection(db, 'projects');
        const ownedQ = query(
          projectsRef,
          where('userId', '==', user.uid),
          orderBy('updatedAt', 'desc'),
          limit(10)
        );
        const sharedQ = query(
          projectsRef,
          where('sharedWith', 'array-contains', user.uid),
          orderBy('updatedAt', 'desc'),
          limit(10)
        );
        const [ownedSnap, sharedSnap] = await Promise.all([getDocs(ownedQ), getDocs(sharedQ)]);
        const projects: RecentProject[] = [];
        ownedSnap.forEach((d: any) => {
          const data = d.data();
          projects.push({
            id: d.id,
            projectName: data.projectName || 'Untitled Project',
            projectType: data.projectType || 'unknown',
            projectComponents: data.projectComponents,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt || data.createdAt,
            location: data.location,
            projectLocation: data.projectLocation,
            pvSystemDesign: data.pvSystemDesign,
            isShared: false
          });
        });
        sharedSnap.forEach((d: any) => {
          const data = d.data();
          projects.push({
            id: d.id,
            projectName: data.projectName || 'Untitled Project',
            projectType: data.projectType || 'unknown',
            projectComponents: data.projectComponents,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt || data.createdAt,
            location: data.location,
            projectLocation: data.projectLocation,
            pvSystemDesign: data.pvSystemDesign,
            isShared: true
          });
        });
        projects.sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
        setRecentProjects(projects.slice(0, 10));
      } catch (err) {
        console.error('Error fetching recent projects:', err);
        toast.error('Could not load recent projects.');
      } finally {
        setIsProjectsLoading(false);
      }
    };

    fetchRecentProjects();
  }, [user]);

  // Helper function to update URL params in specific order
  const updateOrderedUrlParams = (params: { projectId?: string, lat?: number, lng?: number, zoom?: number }) => {
    // Create ordered parameters object
    const orderedParams = new URLSearchParams();
    
    // ALWAYS handle projectId first - use currentProject.id as the source of truth
    const projectId = params.projectId ?? currentProject?.id ?? currentProjectIdRef.current;
    
    if (projectId) {
      orderedParams.append('projectId', projectId);
      // Update our ref
      currentProjectIdRef.current = projectId;
    }
    
    // Then handle map parameters in order
    if (params.lat !== undefined) {
      orderedParams.append('lat', params.lat.toFixed(6));
    }
    if (params.lng !== undefined) {
      orderedParams.append('lng', params.lng.toFixed(6));
    }
    if (params.zoom !== undefined) {
      orderedParams.append('zoom', params.zoom.toFixed(2));
    }
    
    navigate(`?${orderedParams.toString()}`, { replace: true });
  };

  // Update project creation to use ordered params
  const createNewProject = async () => {
    if (!user) {
      toast.error('Please login to create a project');
      navigate('/login');
      return;
    }

    const nameCheck = validateDisplayNameWithMax(
      projectName,
      PROJECT_DISPLAY_NAME_MAX_LEN,
      'Project name'
    );
    if (!nameCheck.ok) {
      setProjectNameError(nameCheck.message);
      return;
    }

    setIsCreatingProject(true);
    try {
      const db = getFirestore();
      const { projectType, projectComponents } = fromTypeSelection(projectTypeSelection);
      const projectData = {
        projectName: nameCheck.trimmed,
        projectType,
        ...(projectComponents.length > 0 && { projectComponents }),
        notes: projectNotes,
        userId: user.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      };

      const docRef = await addDoc(collection(db, 'projects'), projectData);
      
      // Add the document ID as projectId field
      await updateDoc(docRef, {
        projectId: docRef.id
      });
      
      // Update refs and state
      currentProjectIdRef.current = docRef.id;
      setCurrentProject({
        id: docRef.id,
        projectName: projectData.projectName,
        projectType: projectData.projectType,
        projectComponents,
        notes: projectData.notes
      });
      
      // Reset dialog form
      setShowProjectDialog(false);
      setProjectNotes("");

      // Initialize AOI for the new project
      await initializeAOIForProject(docRef.id, mapRef.current || undefined);

      // Fit map to AOI if features exist
      if (mapRef.current) {
        fitMapToAOI(mapRef.current);
        
      }

      // Get current map position after fitting
      const center = mapRef.current?.getCenter();
      const zoom = mapRef.current?.getZoom();

      const params = {
        projectId: docRef.id,
        lat: center?.lat,
        lng: center?.lng,
        zoom: zoom
      };

      updateOrderedUrlParams(params);

      // Track project creation funnel
      const userEmail = user?.email;
      if (userEmail) {
        console.log('[Analytics] Tracking project creation (MapPage):', {
          projectId: docRef.id,
          projectType: projectData.projectType,
          email: userEmail,
          projectName: projectData.projectName
        });
        analyticsService.trackProjectCreatedFunnel(
          docRef.id,
          projectData,
          userEmail,
          projectData.projectName
        );
      } else {
        console.warn('[Analytics] Cannot track project creation - user email not available', {
          userId: user?.uid,
          hasUser: !!user
        });
      }

      toast.success('Project created successfully');
    } catch (error) {
      console.error('Error creating project:', error);
      toast.error('Failed to create project');
    } finally {
      setIsCreatingProject(false);
    }
  };

  // Function to update project details
  const handleProjectUpdate = async (name: string, typeSelection: ProjectTypeSelection, capacity?: { dcCapacityMw?: number; acCapacityMw?: number }, notes?: string) => {
    const { projectType: type, projectComponents } = fromTypeSelection(typeSelection);
    if (!currentProject?.id || !user) return;

    try {
      const db = getFirestore();
      const projectRef = doc(db, 'projects', currentProject.id);
      
      const updateData: any = {
        projectName: name,
        projectType: type,
        projectComponents: projectComponents.length > 0 ? projectComponents : deleteField(),
        notes: notes || '',
        updatedAt: Timestamp.now()
      };

      // Update capacity values if provided (for projects with solar, hybrids included)
      if (type === 'solar' || projectComponents.includes('solar')) {
        // Get existing pvSystemDesign or create new one
        const projectDoc = await getDoc(projectRef);
        const existingData = projectDoc.data();
        const existingPvSystemDesign = existingData?.pvSystemDesign || {};
        
        // Check if user wants to clear capacity (both undefined or empty)
        const hasDcCapacity = capacity?.dcCapacityMw !== undefined && capacity.dcCapacityMw !== null;
        const hasAcCapacity = capacity?.acCapacityMw !== undefined && capacity.acCapacityMw !== null;
        
        if (hasDcCapacity || hasAcCapacity) {
          // User provided capacity values - save them
          const updatedPvSystemDesign = {
            ...existingPvSystemDesign,
            ...(hasDcCapacity && { dc_capacity_mw: capacity.dcCapacityMw }),
            ...(hasAcCapacity && { ac_capacity_mw: capacity.acCapacityMw }),
            // Calculate DC/AC ratio if both are provided
            ...(hasDcCapacity && hasAcCapacity && {
              dc_ac_ratio_achieved: capacity.dcCapacityMw! / capacity.acCapacityMw!
            }),
            // Mark as user-provided
            user_provided_capacity: true,
            updated_at: Timestamp.now()
          };
          
          updateData.pvSystemDesign = updatedPvSystemDesign;
        } else {
          // User cleared capacity values - remove user_provided_capacity flag
          // This allows system to use buildable area calculation
          const updatedPvSystemDesign = { ...existingPvSystemDesign };
          delete updatedPvSystemDesign.dc_capacity_mw;
          delete updatedPvSystemDesign.ac_capacity_mw;
          delete updatedPvSystemDesign.user_provided_capacity;
          delete updatedPvSystemDesign.dc_ac_ratio_achieved;
          
          // Only update if there was a pvSystemDesign object
          if (Object.keys(updatedPvSystemDesign).length > 0) {
            updateData.pvSystemDesign = updatedPvSystemDesign;
          } else {
            // Remove pvSystemDesign entirely if empty
            updateData.pvSystemDesign = deleteField();
          }
        }
      } else if (type === 'bess') {
        // Clear capacity fields for BESS projects
        const projectDoc = await getDoc(projectRef);
        const existingData = projectDoc.data();
        if (existingData?.pvSystemDesign) {
          const updatedPvSystemDesign = { ...existingData.pvSystemDesign };
          delete updatedPvSystemDesign.dc_capacity_mw;
          delete updatedPvSystemDesign.ac_capacity_mw;
          delete updatedPvSystemDesign.user_provided_capacity;
          updateData.pvSystemDesign = updatedPvSystemDesign;
        }
      }
      
      await updateDoc(projectRef, updateData);

      // Fetch updated project data to get pvSystemDesign
      const updatedProjectDoc = await getDoc(projectRef);
      const updatedProjectData = updatedProjectDoc.data();

      setCurrentProject({
        ...currentProject,
        projectName: name,
        projectType: type,
        projectComponents,
        notes: notes || '',
        pvSystemDesign: updatedProjectData?.pvSystemDesign
      });

      // Project switch will be handled by the useEffect hook
      // that watches for project changes

      toast.success('Project updated successfully');
    } catch (error) {
      console.error('Error updating project:', error);
      toast.error('Failed to update project');
    }
  };

  // Load project from URL parameter
  useEffect(() => {
    const loadProject = async () => {
      const projectId = searchParams.get('projectId');

      // Skip if we've already switched to this project
      if (lastSwitchedProjectRef.current === projectId && currentProjectIdRef.current === projectId) {
        return;
      }

      // Update our ref immediately
      currentProjectIdRef.current = projectId;

      if (!projectId) {
        if (currentProject || lastSwitchedProjectRef.current) {
          clearAOIProject();
          setCurrentProject(null);
          lastSwitchedProjectRef.current = null;
          currentProjectIdRef.current = null;
          
          // Reset map to global view when project is cleared
          if (mapRef.current) {
            mapRef.current.flyTo({
              center: [DEFAULT_CENTER[0], DEFAULT_CENTER[1]],
              zoom: DEFAULT_ZOOM,
              duration: 1000
            });
          }
        }
        return;
      }

      if (!user) {
        navigate('/login');
        return;
      }

      try {
        const db = getFirestore();
        const projectRef = doc(db, 'projects', projectId);
        const projectDoc = await getDoc(projectRef);

        if (projectDoc.exists()) {
          const data = projectDoc.data();
          const isOwner = data.userId === user.uid;
          const isSharedUser = Array.isArray(data.sharedWith) && data.sharedWith.includes(user.uid);
          if (isOwner || isSharedUser) {
            const data = projectDoc.data();
            
            // Switch directly to the new project
            await switchAOIProject(projectDoc.id, mapRef.current || undefined);
            lastSwitchedProjectRef.current = projectDoc.id;
            
            setCurrentProject({
              id: projectDoc.id,
              projectName: data.projectName,
              projectType: data.projectType,
              projectComponents: data.projectComponents,
              pvSystemDesign: data.pvSystemDesign
            });
            // Keep selector state in sync with loaded project type
            if (data.projectType === 'solar' || data.projectType === 'bess' || data.projectType === 'datacenter') {
              setProjectTypeSelection(toTypeSelection(data));
            }
            
            // Ensure layers are created after project switch
            if (mapRef.current && !mapRef.current.getSource('aoi-data')) {
              console.log('Creating AOI layers after project load');
              await createAOIMapLayers(mapRef.current);
            }
            
            // Fit map to AOI if features exist
            if (mapRef.current) {
              fitMapToAOI(mapRef.current);
            }
          } else {
            toast.error('You do not have access to this project.');
            navigate('/dashboard');
          }
        }
      } catch (error) {
        console.error('Error loading project:', error);
        toast.error('Could not open this project.');
        navigate('/dashboard');
      }
    };

    if (mapRef.current) {
      loadProject();
    }
  }, [searchParams.get('projectId'), user, mapRef.current]);

  // Get URL parameters or use defaults
  let lat: number, lng: number, zoom: number;
  const projectId = searchParams.get('projectId');
  const latParam = searchParams.get('lat');
  const lngParam = searchParams.get('lng');
  const zoomParam = searchParams.get('zoom');
  
  // If we have a project ID, we'll fit to AOI later, so use global view
  // If no project ID, show global view instead of last visited location
  if (projectId) {
    // When project is loaded, we'll fit to AOI, so use global view as fallback
    lat = DEFAULT_CENTER[1];
    lng = DEFAULT_CENTER[0];
    zoom = DEFAULT_ZOOM;
  } else if (latParam && lngParam && zoomParam) {
    // Only use URL parameters if no project is loaded
    lat = parseFloat(latParam);
    lng = parseFloat(lngParam);
    zoom = parseFloat(zoomParam);
  } else {
    // Show global view when no project is loaded
    lat = DEFAULT_CENTER[1];
    lng = DEFAULT_CENTER[0];
    zoom = DEFAULT_ZOOM;
  }

  // Listen for project creation events
  useEffect(() => {
    const handleProjectCreated = (event: CustomEvent) => {
      const { id, projectName, projectType } = event.detail;
      setCurrentProject({
        id,
        projectName,
        projectType
      });
      currentProjectIdRef.current = id;
      lastSwitchedProjectRef.current = id;
    };

    window.addEventListener('project-created', handleProjectCreated as EventListener);
    return () => {
      window.removeEventListener('project-created', handleProjectCreated as EventListener);
    };
  }, []);

  // Keyboard shortcuts for development
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Ctrl/Cmd + Shift + H to reset tour (for testing)
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === 'H') {
        event.preventDefault();
        resetTour();
        toast.success('Tour reset! Press Ctrl/Cmd + Shift + H again to restart.');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [resetTour]);

  // Update URL when map moves
  const handleMapMoveEnd = () => {
    if (!mapRef.current) return;
    
    const center = mapRef.current.getCenter();
    const currentZoom = mapRef.current.getZoom();
    
    // Note: No longer saving to localStorage as we use global view when no project is active

    // Always include projectId when updating URL - use currentProject as source of truth
    const projectId = currentProject?.id ?? currentProjectIdRef.current;
    const params = {
      projectId: projectId || undefined,  // Convert null to undefined to match type
      lat: center.lat,
      lng: center.lng,
      zoom: currentZoom
    };
    
    updateOrderedUrlParams(params);
  };

  // Initial map setup
  useEffect(() => {
    mapboxgl.accessToken = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN;
    
    // Clear any existing project context when map first loads
    clearAOIProject();
    currentProjectIdRef.current = null;
    lastSwitchedProjectRef.current = null;
    setCurrentProject(null);
    
    const map = new mapboxgl.Map({
      container: 'mapContainer',
      center: [lng, lat],
      zoom: zoom,
      style: currentStyle,
      preserveDrawingBuffer: true, // Required for canvas screenshots
      transformRequest: mapTransformRequest,
    });

    // Store map instance globally for other components to access
    (window as any).mapInstance = map;
    setMapInstance(map);

    // Enhanced loading state tracking
    const startLoading = () => {
      setIsMapLoading(true);
      if (loadingTimeoutRef.current) {
        clearTimeout(loadingTimeoutRef.current);
      }
    };

    const checkLoading = () => {
      if (map.loaded()) {
        loadingTimeoutRef.current = setTimeout(() => {
          setIsMapLoading(false);
        }, 200);
      }
    };

    map.on('dataloading', startLoading);
    map.on('sourcedata', startLoading);
    map.on('styledata', startLoading);
    map.on('load', checkLoading);
    map.on('render', checkLoading);
    map.on('idle', checkLoading);

    // Load custom icons and AOI layers when the style is loaded
    map.on('style.load', async () => {
      try {
        await loadMapIcons(map);
        // Only create AOI layers if we have a project ID and layers don't exist
        const projectId = searchParams.get('projectId');
        if (projectId && !map.getSource('aoi-data') && currentProject?.id === projectId) {
          console.log('Creating AOI layers on style load');
          await createAOIMapLayers(map);
        }
      } catch (error) {
        console.error('Error loading map icons:', error);
      }
    });

    // Update URL when map is loaded
    map.on('load', () => {
      const center = map.getCenter();
      const currentZoom = map.getZoom();
      const projectId = searchParams.get('projectId');
      
      // Note: No longer saving to localStorage as we use global view when no project is active
      
      updateOrderedUrlParams({
        projectId: projectId || undefined,
        lat: center.lat,
        lng: center.lng,
        zoom: currentZoom
      });
    });

    // Add navigation controls to top-left with custom positioning
    const navControl = new mapboxgl.NavigationControl({
      showCompass: true,
      showZoom: true,
      visualizePitch: true
    });
    map.addControl(navControl, 'top-left');
    
    // Adjust the position to be below the top navigation bar
    setTimeout(() => {
      const navElement = map.getContainer().querySelector('.mapboxgl-ctrl-top-left') as HTMLElement;
      if (navElement) {
        navElement.style.top = '50px'; // Position below the top navigation bar
        navElement.style.left = '10px';
      }
    }, 100);
    
    // Add scale control to bottom-left
    map.addControl(new mapboxgl.ScaleControl(), 'bottom-left');

    // Add Street View drag control under nav controls
    const svControl = new StreetViewControl(async ({ lng, lat }) => {
      const success = await streetViewRef.current?.open({ lat, lng });
      if (success) {
        setStreetViewActive(true);
      } else {
        toast.error('Street View not available here');
      }
    });
    map.addControl(svControl as unknown as mapboxgl.IControl, 'top-left');

        // Add basemap control
const basemapControl = new BasemapControl(MAP_STYLES, currentStyle, (styleUrl: string) => {
  const mapObj = mapRef.current;
  if (!mapObj) return;

  const ls = layerStatesRef.current || {};
  const activeKeys = Object.keys(ls).filter((k) => (ls as any)[k]) as any[];

  mapObj.setStyle(styleUrl);

  mapObj.once('style.load', async () => {
    try {
      await loadMapIcons(mapObj);
      await createAOIMapLayers(mapObj);
      restoreVisibleLayersRef.current?.(activeKeys as any);
    } catch (err) {
      // Keep just this one important log
      console.error('[MapPage] Basemap restore failed:', err);
    }
  });

  setCurrentStyle(styleUrl);
  basemapControlRef.current && (basemapControlRef.current.currentStyle = styleUrl);
});
map.addControl(basemapControl, 'bottom-left');
basemapControlRef.current = basemapControl;


    // Track loading progress
    map.on('sourcedataloading', () => {
      totalRequestsRef.current += 1;
      updateProgressBar();
    });

    map.on('data', (_e) => {
  // This includes style, source, tile, etc. So we just track everything and estimate.
  completedRequestsRef.current += 1;
  updateProgressBar();
});

    // Reset counts after map has fully loaded
    map.on('idle', () => {
      totalRequestsRef.current = 0;
      completedRequestsRef.current = 0;
      setLoadProgress(100);  // completed
    });
    
    // Add CSS class to basemap control for tour targeting
    setTimeout(() => {
      const basemapElement = map.getContainer().querySelector('.mapboxgl-ctrl-bottom-left');
      if (basemapElement) {
        basemapElement.classList.add('basemap-control');
      }
    }, 100);

    // Save map instance to ref
    mapRef.current = map;
    setLmMap(map);

    // Progress update helper
    const updateProgressBar = () => {
      const total = totalRequestsRef.current;
      const completed = completedRequestsRef.current;
    
      if (total === 0) {
        setLoadProgress(0);
        return;
      }
    
      const progress = Math.min((completed / total) * 100, 100);
      setLoadProgress(progress);
    };

    // Update URL when map moves - use the new handler
    map.on('moveend', handleMapMoveEnd);
  
    return () => {
      if (loadingTimeoutRef.current) {
        clearTimeout(loadingTimeoutRef.current);
      }
      // Clean up global map instance
      (window as any).mapInstance = null;
      setMapInstance(null);
      // Don't clear AOI project context on unmount - let the project loading effect handle it
      map.remove();
      mapRef.current = null;
      basemapControlRef.current = null;
    };
  }, []);

  const handleQuickToolToggle = (toolName: string) => {
    console.log('Tool toggle requested:', toolName, 'current active tool:', activeTool);
    
    // If no tool name is provided or it matches current active tool, deactivate all tools
    if (!toolName || toolName === activeTool) {
      console.log('Deactivating current tool');
      setActiveTool(null);
      if (mapRef.current) {
        mapRef.current.getCanvas().style.cursor = 'grab';
      }
      // no-op for street view; controlled via Pegman or overlay close
      return;
    }
    
    // If switching from one tool to another, first deactivate the current tool
    if (activeTool && activeTool !== toolName) {
      console.log('Switching from', activeTool, 'to', toolName);
      setActiveTool(null);
      
      // Give a small delay to allow current tool to cleanup
      setTimeout(() => {
        setActiveTool(toolName);
        configureToolCursor(toolName);
      }, 50);
    } else {
      // Set the active tool immediately
      setActiveTool(toolName);
      configureToolCursor(toolName);
    }
  };

  const configureToolCursor = (toolName: string) => {
    // Configure map cursor and tool-specific setup
    if (mapRef.current) {
      switch (toolName) {
        case 'upload':
          mapRef.current.getCanvas().style.cursor = 'pointer';
          // Toolbar upload goes into the open project, never a new one.
          pendingUploadProjectRef.current = false;
          // Trigger the MapQuickToolbar's file input
          if (quickToolbarRef.current?.fileInputRef.current) {
            quickToolbarRef.current.fileInputRef.current.click();
          }
          break;
        case 'placemark':
          mapRef.current.getCanvas().style.cursor = 'crosshair';
          break;
        case 'select':
          mapRef.current.getCanvas().style.cursor = 'grab';
          break;
        // streetview tool removed from toolbar; Pegman drag handles entry
        case 'measure':
          mapRef.current.getCanvas().style.cursor = 'crosshair';
          setMeasureMode('length');
          break;
        case 'draw':
          mapRef.current.getCanvas().style.cursor = 'crosshair';
          break;
        default:
          mapRef.current.getCanvas().style.cursor = 'grab';
      }
    }
  };
  // Removed click-to-open Street View via toolbar; Pegman handles activation


  const handleMeasureModeChange = (mode: 'area' | 'length' | 'delete') => {
    console.log(`Measure mode changed to: ${mode}`);
    setMeasureMode(mode);
  };

  const handleDrawModeChange = (mode: 'aoi' | 'exclusion', properties: { color: string; epsaFeatureType: 'aoi' | 'exclusion' }) => {
    console.log(`Draw mode changed to: ${mode} with properties:`, properties);
    setDrawMode(mode);
    setDrawProperties(properties);
  };

  /**
   * Create an empty "Untitled Project", make it the current project and put it
   * in the URL. Returns the new project id; throws if Firestore rejects it.
   */
  const createUntitledProject = async (): Promise<string> => {
    if (!user) throw new Error('Not signed in');

    // Clear any existing project context first
    await clearAOIProject();
    currentProjectIdRef.current = null;
    lastSwitchedProjectRef.current = null;
    setCurrentProject(null);

    // Create project first before triggering any actions
    const db = getFirestore();
    // Use currently selected project type instead of forcing solar
    const selectedType = fromTypeSelection(projectTypeSelection);
    const projectData = {
      projectName: "Untitled Project",
      projectType: selectedType.projectType,
      ...(selectedType.projectComponents.length > 0 && { projectComponents: selectedType.projectComponents }),
      userId: user.uid,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    };

    const docRef = await addDoc(collection(db, 'projects'), projectData);

    // Add the document ID as projectId field
    await updateDoc(docRef, {
      projectId: docRef.id
    });
    
    // Get current map position
    const center = mapRef.current?.getCenter();
    const zoom = mapRef.current?.getZoom();

    // Update URL with ordered parameters first
    updateOrderedUrlParams({
      projectId: docRef.id,
      lat: center?.lat,
      lng: center?.lng,
      zoom: zoom
    });

    // Switch to the new project
    await switchAOIProject(docRef.id, mapRef.current || undefined);
    lastSwitchedProjectRef.current = docRef.id;
    
    // Update current project state
    setCurrentProject({
      id: docRef.id,
      projectName: projectData.projectName,
      projectType: projectData.projectType,
      projectComponents: selectedType.projectComponents
    });

    // Fit map to AOI if features exist
    if (mapRef.current) {
      const fitted = await fitMapToAOI(mapRef.current);
      if (fitted) {
        console.log('Map fitted to AOI bounds for project action');
      }
    }
    return docRef.id;
  };

  const handleUploadFile = async (file: File) => {
    if (!pendingUploadProjectRef.current) {
      // Uploading into the project that's already open.
      await handleFileUpload(file, currentProject?.id);
      return;
    }
    pendingUploadProjectRef.current = false;

    const loadingToast = toast.loading('Processing file...');
    let parsed;
    try {
      parsed = await parseUploadFile(file);
    } catch (error) {
      toast.dismiss(loadingToast);
      toast.error(error instanceof Error && error.message ? error.message : 'Failed to process file');
      throw error;
    }

    let projectId: string | null = null;
    try {
      projectId = await createUntitledProject();
      await applyUploadedFeatures(parsed);
    } catch (error) {
      console.error('Error creating project from upload:', error);
      toast.dismiss(loadingToast);
      // Don't leave an empty project behind if the areas couldn't be saved.
      if (projectId) {
        try {
          await deleteDoc(doc(getFirestore(), 'projects', projectId));
          await clearAOIProject();
          currentProjectIdRef.current = null;
          lastSwitchedProjectRef.current = null;
          setCurrentProject(null);
        } catch (cleanupError) {
          console.error('Failed to remove the project after a failed upload:', cleanupError);
        }
      }
      toast.error('Failed to create project from the uploaded file');
      throw error;
    }

    toast.dismiss(loadingToast);
    toast.success('Project created from your file');
    mapTopBarRef.current?.openProjectDetails();
  };

  const handleUploadCancel = () => {
    pendingUploadProjectRef.current = false;
  };

  // Update handleProjectAction to ensure we don't use previous projectId
  const handleProjectAction = async (action: 'upload'| 'draw' | 'parcel') => {
    if (!user) {
      toast.error('Please login to create a project');
      navigate('/login');
      return;
    }

    if (action === 'upload') {
      // Pick the file first; the project is created only from a valid file.
      pendingUploadProjectRef.current = true;
      quickToolbarRef.current?.fileInputRef.current?.click();
      return;
    }

    try {
      await createUntitledProject();

      // Now trigger the action after project setup is complete
      switch (action) {
        case 'parcel':
          if (mapTopBarRef.current) {
            mapTopBarRef.current.triggerParcelSearch();
          }
          break;
        case 'draw':
          if (quickToolbarRef.current) {
            quickToolbarRef.current.triggerDrawTool();
          }
          break;
      }

      toast.success('Project created successfully');
    } catch (error) {
      console.error('Error creating project:', error);
      toast.error('Failed to create project');
    }
  };

  return (
    <div className="w-full h-full relative">
      {/* Map container - must be empty for proper interactivity */}
      <div id="mapContainer" className="w-full h-full absolute top-0 left-0"></div>
      
      {/* UI elements overlay */}
      <div className="absolute top-0 left-0 w-full h-full pointer-events-none z-10">
        {/* Note: Loading overlay removed - now handled by FlowExecutionLoader in ParcelFinderPanel */}
        <div className="pointer-events-auto map-top-bar">
          <MapTopBar 
            ref={mapTopBarRef}
            project={currentProject} 
            map={mapRef.current || undefined}
            onProjectUpdate={handleProjectUpdate}
            layerStates={{ parcels: layerStates.parcels }}
            onLayerToggle={handleLayerToggle}
          />
        </div>

        {!searchParams.get('projectId') && (
          <div className="pointer-events-auto absolute top-14 left-20 z-10">
            <div className="mb-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 bg-background/70 backdrop-blur-md border-white/10 shadow-md rounded-full"
                onClick={() => setIsLeftPanelCollapsed((v) => !v)}
                aria-label={isLeftPanelCollapsed ? 'Show project panel' : 'Hide project panel'}
              >
                {isLeftPanelCollapsed ? (
                  <div className="flex items-center gap-1">
                    <ChevronRight className="h-4 w-4" />
                    <span className="text-xs">Show Panel</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <ChevronLeft className="h-4 w-4" />
                    <span className="text-xs">Hide Panel</span>
                  </div>
                )}
              </Button>
            </div>
            {!isLeftPanelCollapsed && (
            <div className="w-[300px] space-y-3">
            <Card className="bg-background/70 backdrop-blur-md border-white/10 w-[300px] shadow-md p-0 new-project-card">
              <CardContent className="p-0">
                <div className="flex items-center justify-between p-3 border-b">
                  <h2 className="text-sm font-medium">Start a New Project</h2>
					<Popover>
						<PopoverTrigger asChild>
							<Button variant="ghost" size="sm" className="h-6 w-6 p-0" aria-label="Panel info">
								<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
							</Button>
						</PopoverTrigger>
						<PopoverContent align="end" className="w-80 text-sm">
							<div className="space-y-2">
								<p className="font-medium">Pick how you'd like to define your project area:</p>
								<ul className="list-disc pl-4 space-y-1">
									<li><span className="font-medium">Upload Boundary</span> — Import your own KML or KMZ file.</li>
									<li><span className="font-medium">Draw Area</span> — Manually draw your project boundary.</li>
									<li><span className="font-medium">Parcel Search</span> — Find and select specific parcels.</li>
								</ul>
							</div>
						</PopoverContent>
					</Popover>
                </div>
                <div className="grid grid-cols-3 divide-x">
                  <button
                    onClick={() => handleProjectAction('upload')}
                    className="flex flex-col items-center gap-1 p-3 hover:bg-accent/50 transition-colors"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="17 8 12 3 7 8" />
                      <line x1="12" y1="3" x2="12" y2="15" />
                    </svg>
                    <span className="text-xs">Upload Boundary</span>
                  </button>
                  
                  <button
                    onClick={() => handleProjectAction('draw')}
                    className="flex flex-col items-center gap-1 p-3 hover:bg-accent/50 transition-colors"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                    </svg>
                    <span className="text-xs">Draw Area</span>
                  </button>
                  {isBasicPlan ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          onClick={() => navigate('/upgrade')}
                          className="relative flex flex-col items-center gap-1 p-3 cursor-pointer transition-colors"
                        >
                          <div className="relative">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 opacity-40 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <rect x="3" y="3" width="7" height="7" />
                              <rect x="14" y="3" width="7" height="7" />
                              <rect x="3" y="14" width="7" height="7" />
                              <rect x="14" y="14" width="7" height="7" />
                            </svg>
                            <Lock className="absolute -top-1 -right-1 h-3 w-3 text-amber-500" />
                          </div>
                          <span className="text-xs text-center text-muted-foreground">Find Parcel</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        Upgrade to Pro or higher to access Find Parcel
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <button
                      onClick={() => setIsParcelFinderOpen(true)}
                      className="flex flex-col items-center gap-1 p-3 hover:bg-accent/50 transition-colors"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="3" y="3" width="7" height="7" />
                        <rect x="14" y="3" width="7" height="7" />
                        <rect x="3" y="14" width="7" height="7" />
                        <rect x="14" y="14" width="7" height="7" />
                      </svg>
                      <span className="text-xs text-center">Find Parcel</span>
                    </button>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Recent Projects - inline dashboard list */}
            <Card className="bg-background/70 backdrop-blur-md border-white/10 w-[300px] shadow-md p-0">
              <CardContent className="p-0">
                <div className="flex items-center justify-between p-3 border-b">
                  <h2 className="text-sm font-medium">Recent Projects</h2>
                  <Button onClick={() => navigate('/projects')} variant="ghost" size="sm" className="h-6 gap-1 px-2">
                    <span className="text-xs">View All</span>
                    <ArrowRight className="h-3 w-3" />
                  </Button>
                </div>
                <div className="p-2">
                  {isProjectsLoading ? (
                    <div className="space-y-2">
                      {[1,2,3].map(i => (
                        <div key={i} className="p-3 rounded border">
                          <Skeleton className="h-4 w-3/4 mb-2" />
                          <Skeleton className="h-3 w-1/2" />
                        </div>
                      ))}
                    </div>
                  ) : recentProjects.length > 0 ? (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {recentProjects.map((project) => (
                        <div
                          key={project.id}
                          className="p-3 rounded hover:bg-muted/50 transition-colors relative group border-l-4"
                          style={{ 
                            borderLeftColor: project.projectType === 'solar' 
                              ? '#f59e0b' 
                              : project.projectType === 'bess' 
                              ? '#10b981' 
                              : project.projectType === 'datacenter'
                              ? '#3b82f6'
                              : '#10b981'
                          }}
                        >
                          <div
                            className="absolute top-2 right-2 flex items-center gap-1 text-[10px] text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer bg-background/80 rounded px-1"
                            onClick={() => navigate(`/map?projectId=${project.id}`)}
                          >
                            <span>Open</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </div>
                          <div onClick={() => navigate(`/map?projectId=${project.id}`)} className="cursor-pointer">
                            <div className="flex items-center gap-2 pr-12">
                                {project.projectType === 'solar' ? (
                                  <SunIcon className="h-4 w-4 text-amber-500" />
                                ) : project.projectType === 'bess' ? (
                                  <BatteryCharging className="h-4 w-4 text-emerald-500" />
                                ) : project.projectType === 'datacenter' ? (
                                  <Server className="h-4 w-4 text-blue-500" />
                                ) : (
                                  <BatteryCharging className="h-4 w-4 text-emerald-500" />
                                )}
                                <h4 className="text-sm font-medium flex items-center gap-2">
                                  {project.projectName}
                                  {project.isShared && (
                                    <span className="text-[9px] px-1 py-0.5 rounded-full bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300 border border-purple-300/50">Shared</span>
                                  )}
                                </h4>
                              </div>
                            </div>
                            <ProjectTypeTag project={project} className="mt-1 text-[10px]" />
                            <div className="mt-1 space-y-1 text-xs">
                              {formatProjectLocation(project) && (
                                <div className="flex items-center gap-1 text-muted-foreground">
                                  <MapPin className="h-3 w-3" />
                                  {formatProjectLocation(project)}
                                </div>
                              )}
                              {(project.pvSystemDesign?.dc_capacity_mw !== undefined || project.pvSystemDesign?.ac_capacity_mw !== undefined) && (
                                <div className="text-muted-foreground">
                                  DC/AC: {project.pvSystemDesign?.dc_capacity_mw ?? '-'} / {project.pvSystemDesign?.ac_capacity_mw ?? '-'} MW
                                </div>
                              )}
                              <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
                                <Calendar className="h-3 w-3" />
                                <span>{formatDate(project.updatedAt)}</span>
                              </div>
                            </div>
                          </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-3">
                      <p className="text-xs text-muted-foreground">No projects yet</p>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
            </div>
            )}
          </div>
        )}

        {/* Project Type Dialog */}
        <Dialog open={showProjectDialog} onOpenChange={setShowProjectDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Project Details</DialogTitle>
              <DialogDescription>
                Enter your project name and select the project type.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Input
                  id="projectName"
                  placeholder="Project name"
                  value={projectName}
                  maxLength={PROJECT_DISPLAY_NAME_MAX_LEN}
                  aria-invalid={!!projectNameError}
                  aria-describedby={projectNameError ? 'project-name-error' : 'project-name-hint'}
                  onChange={(e) => {
                    setProjectName(e.target.value);
                    if (projectNameError) setProjectNameError(null);
                  }}
                />
                {projectNameError ? (
                  <p id="project-name-error" className="text-sm text-destructive" role="alert">
                    {projectNameError}
                  </p>
                ) : (
                  <p id="project-name-hint" className="text-xs text-muted-foreground">
                    {FILENAME_SAFE_DISPLAY_NAME_RULE} Max {PROJECT_DISPLAY_NAME_MAX_LEN} characters.
                  </p>
                )}
              </div>
              <div className="grid gap-2">
                <ProjectTypeSelect value={projectTypeSelection} onValueChange={setProjectTypeSelection} />
              </div>
              <div className="grid gap-2">
                <label htmlFor="projectNotes" className="text-sm font-medium">Notes (optional)</label>
                <Textarea
                  id="projectNotes"
                  placeholder="Add any notes about this project..."
                  value={projectNotes}
                  onChange={(e) => setProjectNotes(e.target.value)}
                  rows={3}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowProjectDialog(false)}>
                Cancel
              </Button>
              <Button onClick={createNewProject} disabled={isCreatingProject}>
                {isCreatingProject ? 'Creating...' : 'Create Project'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Layer Panel */}
        <div className="pointer-events-auto">
          <div
            className={`
              fixed top-16 right-14 z-40
              w-[280px]
              ${isLayerPanelOpen ? 'block' : 'hidden'}
            `}
          >
            {isLayerPanelOpen && mapRef.current && (
              <LayerPanel
                isOpen={isLayerPanelOpen}
                onClose={() => setIsLayerPanelOpen(false)}
                map={mapRef.current}
                layerStates={layerStates}
                handleLayerToggle={handleLayerToggle}
                projectId={currentProject?.id}
              />
            )}
          </div>
        </div>

        {/* Parcel Finder Panel */}
        <div className="pointer-events-auto">
          <div className={`${isParcelFinderOpen ? 'block' : 'hidden'}`}>
            {mapRef.current && (
              <ParcelFinderPanel
                map={mapRef.current}
                open={isParcelFinderOpen}
                onClose={() => setIsParcelFinderOpen(false)}
                onToggleTransmission={(enabled) => {
                  if (enabled !== layerStates.transmissionLines) {
                    handleLayerToggle('transmissionLines');
                  }
                }}
                onToggleSubstation={(enabled) => {
                  if (enabled !== layerStates.substations) {
                    handleLayerToggle('substations');
                  }
                }}
                onToggleDistribution={(enabled) => {
                  if (enabled !== layerStates.distributionLines) {
                    handleLayerToggle('distributionLines');
                  }
                }}
                activeTool={activeTool}
              />
            )}
          </div>
        </div>

        {/* Bookmark Panel */}
        <div className="pointer-events-auto">
          <div
            className={`
              fixed top-16 right-14 z-40
              w-[280px]
              ${activeTool === 'bookmarks' ? 'block' : 'hidden'}
            `}
          >
            {mapRef.current && <BookmarkPanel 
              map={mapRef.current} 
              onClose={() => setActiveTool(null)}
              />
            }
          </div>
        </div>
          
        {/* Layer Toggle and Bookmark Buttons */}
        <div className="absolute top-16 right-3.5 pointer-events-auto flex flex-col gap-2">
          {/* Layer Button */}
          <button
            onClick={() => {
              setIsLayerPanelOpen(prev => !prev);
              if (!isLayerPanelOpen) {
                setActiveTool(null);
              }
            }}
            className={`
              bg-background/70 backdrop-blur-md border-white/10 shadow-md rounded-full p-2 hover:bg-muted layer-panel-button flex items-center gap-2 transition-all
              ${anyPanelActive ? 'w-9 justify-center' : 'w-27'} ${isLayerPanelOpen ? 'bg-muted' : ''}
            `}
            title="Toggle Layers"
          >
            <div className='flex justify-center items-center'>
              <div className='w-7 flex items-center justify-center rounded-full'>
                <Layers2 className="w-4.5 h-4.5" />
              </div>
              <div>
                {!anyPanelActive && <span className="text-sm">Layers</span>}
              </div>
            </div>
            
          </button>
          {/* Bookmark Button */}
          <button
            onClick={() => {
              toggleBookmarkPanel();
              if (activeTool !== 'bookmarks') {
                setIsLayerPanelOpen(false);
              }
            }}
            className={`
              bg-background/70 backdrop-blur-md border-white/10 shadow-md rounded-full p-2 hover:bg-muted bookmark-button flex items-center gap-2 transition-all
              ${anyPanelActive ? 'w-9 justify-center' : 'w-auto'} ${(activeTool === 'bookmarks') ? 'bg-muted' : ''}
            `}
            title="Toggle Bookmarks"
          >
            <div className='flex justify-center items-center'>
              <div className='w-5.5 flex items-center justify-center rounded-full'>
               <Bookmark className="w-4 h-4" />
              </div>
              <div>
                {!anyPanelActive && <span className="text-sm">Bookmarks</span>}
              </div>
            </div>
          </button>
        </div>

        {/* 3D Toggle Button - Bottom Right */}
        <div className="absolute bottom-6 right-4 pointer-events-auto">
          <Map3DToggle map={mapRef.current} />
        </div>

        {/* Google Street View overlay - sits above Mapbox, toggled on demand */}
        <div className="absolute inset-0 z-40 pointer-events-auto" style={{ display: streetViewActive ? 'block' : 'none' }}>
          <GoogleStreetViewOverlay
            ref={streetViewRef as any}
            onClose={() => {
              setStreetViewActive(false);
              // Exit tool if user closes overlay
              setActiveTool(null);
              if (mapRef.current) {
                mapRef.current.getCanvas().style.cursor = 'grab';
              }
            }}
          />
        </div>
        
        <div className="pointer-events-auto">
          <MapQuickToolbar 
            ref={quickToolbarRef}
            mapRef={mapRef as React.RefObject<mapboxgl.Map>}
            onToolToggle={handleQuickToolToggle} 
            onMeasureModeChange={handleMeasureModeChange}
            onMeasureUnitChange={setMeasureUnit}
            onDrawModeChange={handleDrawModeChange}
            projectId={currentProject?.id}
            onUploadFile={handleUploadFile}
            onUploadCancel={handleUploadCancel}
          />
        </div>
        
        {mapRef.current && activeTool === 'select' && (
          <SelectTool 
            map={mapRef.current} 
            isActive={activeTool === 'select'}
          />
        )}

        {mapRef.current && activeTool === 'placemark' && (
          <PlacemarkTool 
            map={mapRef.current}
            isActive={activeTool === 'placemark'}
          />
        )}

        {mapRef.current && activeTool === 'measure' && (
          <MeasureTool 
            map={mapRef.current} 
            isActive={activeTool === 'measure'} 
            mode={measureMode}
            unit={measureUnit}
          />
        )}

        {mapRef.current && activeTool === 'draw' && (
          <DrawTool 
            map={mapRef.current} 
            isActive={activeTool === 'draw'}
            drawMode={drawMode}
            drawProperties={drawProperties}
          />
        )}

        {isMapLoading && (
          <div className="fixed bottom-16 right-8 z-[9999]">
            <div className="relative w-16 h-16">
              {/* Circular background */}
              <svg className="w-full h-full rotate-[-90deg]">
                <circle
                  className="text-gray-200"
                  stroke="currentColor"
                  strokeWidth="6"
                  fill="transparent"
                  r="24"
                  cx="32"
                  cy="32"
                />
                <circle
                  className="text-[#2da9de] opacity-90"
                  stroke="currentColor"
                  strokeWidth="6"
                  fill="transparent"
                  r="24"
                  cx="32"
                  cy="32"
                  strokeDasharray={2 * Math.PI * 24}
                  strokeDashoffset={
                    2 * Math.PI * 24 * (1 - loadProgress / 100)
                  }
                />
              </svg>
                
              {/* Percentage in center */}
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-xs font-semibold text-white">
                  {Math.floor(loadProgress)}%
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Large Sentiment Analysis Popup */}
        {sentimentPopupData.feature && (
          <SentimentAnalysisLargePopup
            isOpen={sentimentPopupData.isOpen}
            onClose={closeSentimentPopup}
            feature={sentimentPopupData.feature}
          />
        )}

        {/* Large State Energy Incentives popup */}
        <StateIncentivesLargePopup target={incentivesPopupTarget} onClose={closeIncentivesPopup} />

        {/* Basic plans: a layer outside the packs they hold prompts instead of toggling */}
        <LayerLockedDialog
          open={lockedLayer !== null}
          onOpenChange={(open) => {
            if (!open) dismissLockedLayer();
          }}
          pack={lockedLayer?.pack ?? null}
          layerLabel={lockedLayer ? layerLabel(lockedLayer.layerKey) : ''}
        />
      </div>
    </div>
  );
}
