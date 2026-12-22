import { Button } from '../ui/button';
import { ProjectTypeSelect } from '@/components/project/ProjectTypeSelect';
import { fromTypeSelection, hasProjectType, projectTypeLabel, toTypeSelection, type ProjectType, type ProjectTypeSelection } from '@/constants/projectTypes';
import { getFirestore, doc, getDoc } from 'firebase/firestore';
import { useEffect, useState, useRef, forwardRef, useImperativeHandle, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {  LayoutDashboard, Search, MapPin, Map, ChevronDown, LandPlot, CheckIcon, Pencil, FileText, Info, Mail,  HelpCircle, Share2, Download, Camera, BookOpen, Eye } from 'lucide-react';
import { useTheme } from '@/contexts/theme-context';
import {
  FILENAME_SAFE_DISPLAY_NAME_RULE,
  PROJECT_DISPLAY_NAME_MAX_LEN,
  isDisplayNameValid,
  validateDisplayNameWithMax,
} from '@/lib/displayNameValidation';
import { emailSchema } from '@/schemas/email';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import mapboxgl from 'mapbox-gl';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { wktToGeoJSON } from '@/utils/wktToGeoJSON';
import { cn } from '@/lib/utils';
import { analyticsService, projectTypeParams } from '@/services/analytics';
import {apiClient } from '@/lib/api';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import GeneratedReportPanel from './GeneratedReportPanel';
import ViewReportsPanel from './ViewReportsPanel';
import MapTour from '../MapTour';
import { useMapTour } from '@/hooks/useMapTour';
import { getAOIFeatures } from '@/utils/fileUploadHandler';
import { getCurrentProjectId } from '@/utils/fileUploadHandler';
import { SupportDialog } from '@/components/SupportDialog';
import { ReportPushDisclaimerModal } from '@/components/map/ReportPushDisclaimerModal';
import { shouldShowReportPushDisclaimer } from '@/utils/reportPushDisclaimer';

interface State {
  value: string; // State abbreviation
  label: string; // Full state name
}

// US States data
const US_STATES: State[] = [
  { value: 'AL', label: 'Alabama' },
  { value: 'AK', label: 'Alaska' },
  { value: 'AZ', label: 'Arizona' },
  { value: 'AR', label: 'Arkansas' },
  { value: 'CA', label: 'California' },
  { value: 'CO', label: 'Colorado' },
  { value: 'CT', label: 'Connecticut' },
  { value: 'DE', label: 'Delaware' },
  { value: 'FL', label: 'Florida' },
  { value: 'GA', label: 'Georgia' },
  { value: 'HI', label: 'Hawaii' },
  { value: 'ID', label: 'Idaho' },
  { value: 'IL', label: 'Illinois' },
  { value: 'IN', label: 'Indiana' },
  { value: 'IA', label: 'Iowa' },
  { value: 'KS', label: 'Kansas' },
  { value: 'KY', label: 'Kentucky' },
  { value: 'LA', label: 'Louisiana' },
  { value: 'ME', label: 'Maine' },
  { value: 'MD', label: 'Maryland' },
  { value: 'MA', label: 'Massachusetts' },
  { value: 'MI', label: 'Michigan' },
  { value: 'MN', label: 'Minnesota' },
  { value: 'MS', label: 'Mississippi' },
  { value: 'MO', label: 'Missouri' },
  { value: 'MT', label: 'Montana' },
  { value: 'NE', label: 'Nebraska' },
  { value: 'NV', label: 'Nevada' },
  { value: 'NH', label: 'New Hampshire' },
  { value: 'NJ', label: 'New Jersey' },
  { value: 'NM', label: 'New Mexico' },
  { value: 'NY', label: 'New York' },
  { value: 'NC', label: 'North Carolina' },
  { value: 'ND', label: 'North Dakota' },
  { value: 'OH', label: 'Ohio' },
  { value: 'OK', label: 'Oklahoma' },
  { value: 'OR', label: 'Oregon' },
  { value: 'PA', label: 'Pennsylvania' },
  { value: 'RI', label: 'Rhode Island' },
  { value: 'SC', label: 'South Carolina' },
  { value: 'SD', label: 'South Dakota' },
  { value: 'TN', label: 'Tennessee' },
  { value: 'TX', label: 'Texas' },
  { value: 'UT', label: 'Utah' },
  { value: 'VT', label: 'Vermont' },
  { value: 'VA', label: 'Virginia' },
  { value: 'WA', label: 'Washington' },
  { value: 'WV', label: 'West Virginia' },
  { value: 'WI', label: 'Wisconsin' },
  { value: 'WY', label: 'Wyoming' }
];

interface Project {
  id: string;
  projectName: string;
  projectType: 'solar' | 'bess' | 'datacenter';
  /** Hybrid projects: the other technologies (see constants/projectTypes). */
  projectComponents?: ProjectType[];
  notes?: string;
  capacity?: {
    mwp?: number;  // For solar projects (DC capacity)
    mwac: number;  // For both solar, bess and bess projects (AC capacity)
  };
  pvSystemDesign?: {
    dc_capacity_mw?: number;
    ac_capacity_mw?: number;
    user_provided_capacity?: boolean;
  };
}

interface MapTopBarProps {
  project?: Project | null;
  map?: mapboxgl.Map;
  onProjectUpdate?: (name: string, type: ProjectTypeSelection, capacity?: { dcCapacityMw?: number; acCapacityMw?: number }, notes?: string) => Promise<void>;
  layerStates?: { parcels: boolean };
  onLayerToggle?: (layerName: 'parcels') => void;
}

export interface MapTopBarRef {
  triggerParcelSearch: () => void;
  /** Open the project name/details dialog, e.g. right after a file upload created the project. */
  openProjectDetails: () => void;
}

const MapTopBar = forwardRef<MapTopBarRef, MapTopBarProps>(({ project, map, onProjectUpdate, layerStates, onLayerToggle }, ref) => {
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [searchMode, setSearchMode] = useState<'address' | 'coordinates' | 'parcel'>('address');
  const [coordinates, setCoordinates] = useState({ lat: '', lng: '' });
  const [coordinateText, setCoordinateText] = useState('');
  const [selectedState, setSelectedState] = useState<State | null>(null);
  const [parcelQuery, setParcelQuery] = useState('');
  const [parcelResults, setParcelResults] = useState<any[]>([]);
  const [isLoadingParcels, setIsLoadingParcels] = useState(false);
  const navigate = useNavigate();
  const { theme } = useTheme();
  const [open, setOpen] = useState(false);
  const stateSelectRef = useRef<HTMLButtonElement>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [editName, setEditName] = useState('');
  const [editNameError, setEditNameError] = useState<string | null>(null);
  // Picker value: a single type or a hybrid combination id.
  const [editType, setEditType] = useState<ProjectTypeSelection>('solar');
  const editIncludesSolar = hasProjectType(fromTypeSelection(editType), 'solar');
  const [editNotes, setEditNotes] = useState('');
  const [editDcCapacity, setEditDcCapacity] = useState<string>('');
  const [editAcCapacity, setEditAcCapacity] = useState<string>('');
  const [dcAcRatio, setDcAcRatio] = useState<number | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isGeneratedReportOpen, setIsGeneratedReportOpen] = useState(false);
  const [isViewReportsOpen, setIsViewReportsOpen] = useState(false);
  /** Why the edit-project dialog was opened (drives post-save: report panel, export, or neither). */
  const [editDialogIntent, setEditDialogIntent] = useState<
    'report' | 'export' | 'general' | 'upload' | null
  >(null);
  const [floodlandSetback, setFloodlandSetback] = useState('');
  const [transmissionSetback, setTransmissionSetback] = useState('');
  const [boundarySetback, setBoundarySetback] = useState('');
  const [buildingSetback, setBuildingSetback] = useState('');
  const [roadSetback, setRoadSetback] = useState('');
  const [currentStep, setCurrentStep] = useState('constraint');
  const [loadingStep] = useState<string | null>(null);
  const [currentMarker, setCurrentMarker] = useState<mapboxgl.Marker | null>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const addressSearchAbortRef = useRef<AbortController | null>(null);
  const addressSearchIdRef = useRef(0);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [shareEmail, setShareEmail] = useState('');
  const [shareEmailError, setShareEmailError] = useState<string | null>(null);
  const [shareLoading, setShareLoading] = useState(false);
  const [sharedUsers, setSharedUsers] = useState<Array<{ id: string; email: string }>>([]);
  const [isLoadingShared, setIsLoadingShared] = useState(false);
  const [isExportingScreenshots, setIsExportingScreenshots] = useState(false);
  const [showReportPushModal, setShowReportPushModal] = useState(false);

  const { isFirstTime, markTourCompleted } = useMapTour();

  const steps = useMemo(() => {
    const items: Array<{ id: string; label: string }> = [
      { id: 'constraint', label: 'Constraint Map' },
    ];
    // Hybrid projects run the step of every technology they include.
    if (hasProjectType(project, 'bess')) {
      items.push({ id: 'bess-layout', label: 'BESS Layout' });
    }
    items.push({ id: 'report', label: 'Report' });
    return items;
  }, [project?.projectType, project?.projectComponents]);

  const openGeneratedReportPanel = useCallback(() => {
    if (!project) return;
    setIsGeneratedReportOpen(true);
    if (isViewReportsOpen) {
      setIsViewReportsOpen(false);
    }
    analyticsService.trackEvent('map_report_generation', {
      ...projectTypeParams(project),
      project_capacity: project.capacity?.mwac || project.capacity?.mwp,
      capacity_type: project.capacity?.mwp ? 'dc' : 'ac',
    });
  }, [project, isViewReportsOpen]);

  const saveDisabledReason = useMemo(() => {
    const check = validateDisplayNameWithMax(
      editName,
      PROJECT_DISPLAY_NAME_MAX_LEN,
      'Project name'
    );
    return check.ok ? null : check.message;
  }, [editName]);

  const handleGenerateReportMenuClick = useCallback(() => {
    if (!project) return;
    if (isGeneratedReportOpen) {
      setIsGeneratedReportOpen(false);
      return;
    }
    if (project.projectName === 'Untitled Project') {
      setEditName(project.projectName);
      setEditType(toTypeSelection(project));
      setEditNotes(project.notes || '');
      setEditDialogIntent('report');
      setShowEditDialog(true);
      toast.error('Please give your project a proper name before generating a report');
      return;
    }
    if(Notification.permission === 'granted') {
      openGeneratedReportPanel();
      return;
    } else {
      if (shouldShowReportPushDisclaimer(Date.now(), localStorage)) {
        setShowReportPushModal(true);
      }
    }
    openGeneratedReportPanel();
  }, [project, openGeneratedReportPanel, isGeneratedReportOpen]);

  useImperativeHandle(ref, () => ({
    triggerParcelSearch: () => {
      setSearchMode('parcel');
      setOpen(true);
      if (stateSelectRef.current) {
        stateSelectRef.current.focus();
      }
    },
    openProjectDetails: () => {
      setEditDialogIntent('upload');
      setShowEditDialog(true);
    }
  }));

  useEffect(() => {
    if (project) {
      setEditName(project.projectName);
      setEditType(toTypeSelection(project));
      setEditNotes(project.notes || '');
      // Initialize capacity values from project if user has provided them
      const pvSystemDesign = project.pvSystemDesign;
      if (pvSystemDesign?.user_provided_capacity) {
        // Only load if user has explicitly provided capacity
        if (pvSystemDesign.dc_capacity_mw !== undefined) {
          setEditDcCapacity(pvSystemDesign.dc_capacity_mw.toString());
        } else {
          setEditDcCapacity('');
        }
        if (pvSystemDesign.ac_capacity_mw !== undefined) {
          setEditAcCapacity(pvSystemDesign.ac_capacity_mw.toString());
        } else {
          setEditAcCapacity('');
        }
      } else {
        // If not user-provided, clear the fields (will use buildable area calculation)
        setEditDcCapacity('');
        setEditAcCapacity('');
      }
    } else {
      setEditDcCapacity('');
      setEditAcCapacity('');
    }
  }, [project]);

  // Calculate DC/AC ratio when either capacity changes
  useEffect(() => {
    const dc = parseFloat(editDcCapacity);
    const ac = parseFloat(editAcCapacity);
    if (dc > 0 && ac > 0) {
      setDcAcRatio(dc / ac);
    } else {
      setDcAcRatio(null);
    }
  }, [editDcCapacity, editAcCapacity]);

  // Cleanup marker on component unmount
  useEffect(() => {
    return () => {
      if (currentMarker) {
        currentMarker.remove();
      }
    };
  }, [currentMarker]);

  const isDarkMode = () => {
    if (theme === "dark") return true;
    if (theme === "light") return false;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  };

  useEffect(() => {
    const fetchProjectDetails = async () => {
      if (!project) {
        setIsLoading(false);
        return;
      }
      
      try {
        const db = getFirestore();
        const projectRef = doc(db, 'projects', project.id);
        const projectDoc = await getDoc(projectRef);

        if (projectDoc.exists()) {
          const data = projectDoc.data();
          setEditName(data.projectName);
          setEditType(toTypeSelection(data));
        }
      } catch (error) {
        console.error('Error fetching project details:', error);
      } finally {
        setIsLoading(false);
      }
    };

    fetchProjectDetails();
  }, [project]);

  const handleDashboardClick = () => {
    navigate('/dashboard');
  };

  const searchAddress = async (query: string) => {
    if (!query.trim() || !map) return;

    addressSearchAbortRef.current?.abort();
    const controller = new AbortController();
    addressSearchAbortRef.current = controller;
    const requestId = ++addressSearchIdRef.current;

    setIsSearching(true);
    try {
      const response = await fetch(
        `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${mapboxgl.accessToken}&limit=5`,
        { signal: controller.signal }
      );

      if (requestId !== addressSearchIdRef.current) return;
      if (!response.ok) throw new Error('Search failed');

      const data = await response.json();
      setSearchResults(data.features || []);
      setSelectedSearchIndex(-1);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error searching:', error);
    } finally {
      if (requestId === addressSearchIdRef.current) {
        setIsSearching(false);
      }
    }
  };

  const handleSearchResultClick = (result: any) => {
    if (!map) return;
    
    // Track search result selection
    analyticsService.trackEvent('map_search_result_selected', {
      search_type: 'address',
      place_type: result.place_type?.[0] || 'unknown',
      has_coordinates: !!result.center
    });
    
    const [lng, lat] = result.center;
    
    // Remove existing marker if present
    if (currentMarker) {
      currentMarker.remove();
    }
    
    // Create a new marker for the search result
    const markerElement = document.createElement('div');
    markerElement.className = 'search-result-marker';
    markerElement.style.cssText = `
      width: 24px;
      height: 36px;
      position: relative;
      cursor: pointer;
    `;
    
    // Create the pin shape
    const pinShape = document.createElement('div');
    pinShape.style.cssText = `
      width: 24px;
      height: 24px;
      background-color: #3b82f6;
      border: 3px solid white;
      border-radius: 50% 50% 50% 0;
      transform: rotate(-45deg);
      box-shadow: 0 3px 10px rgba(0,0,0,0.4);
      position: absolute;
      top: 0;
      left: 0;
    `;
    
    // Create the center dot
    const centerDot = document.createElement('div');
    centerDot.style.cssText = `
      width: 8px;
      height: 8px;
      background-color: white;
      border-radius: 50%;
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
    `;
    pinShape.appendChild(centerDot);
    markerElement.appendChild(pinShape);
    
    // Add a pulse animation
    const pulseElement = document.createElement('div');
    pulseElement.style.cssText = `
      position: absolute;
      top: -8px;
      left: -8px;
      width: 40px;
      height: 40px;
      background-color: rgba(59, 130, 246, 0.2);
      border-radius: 50%;
      animation: pulse 2s infinite;
    `;
    markerElement.appendChild(pulseElement);
    
    // Add CSS animation if not already present
    if (!document.getElementById('marker-pulse-style')) {
      const style = document.createElement('style');
      style.id = 'marker-pulse-style';
      style.textContent = `
        @keyframes pulse {
          0% { transform: scale(0.8); opacity: 1; }
          50% { transform: scale(1.2); opacity: 0.5; }
          100% { transform: scale(0.8); opacity: 1; }
        }
      `;
      document.head.appendChild(style);
    }
    
    const marker = new mapboxgl.Marker(markerElement)
      .setLngLat([lng, lat])
      .addTo(map);
    
    setCurrentMarker(marker);
    
    // Determine optimal zoom level based on result type
    let zoomLevel = 15; // Default for addresses
    if (result.place_type) {
      if (result.place_type.includes('country')) zoomLevel = 4;
      else if (result.place_type.includes('region')) zoomLevel = 6;
      else if (result.place_type.includes('place')) zoomLevel = 10;
      else if (result.place_type.includes('locality')) zoomLevel = 12;
      else if (result.place_type.includes('neighborhood')) zoomLevel = 14;
      else if (result.place_type.includes('address')) zoomLevel = 16;
    }
    
    map.flyTo({
      center: [lng, lat],
      zoom: zoomLevel,
      essential: true,
      duration: 2000,
      curve: 1.42,
    });
    
    setSearchResults([]);
    setSearchQuery('');
    setSelectedSearchIndex(-1);
  };

  const parseLatLngText = (text: string): { lat: number; lng: number } | null => {
    if (!text) return null;
    const cleaned = text.trim().replace(/\s+/g, ' ');
    // Accept formats: "lat,long", "lat, long", "lat long"
    const match = cleaned.match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/);
    if (!match) return null;
    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);
    return { lat, lng };
  };

  const handleCoordinateSearch = () => {
    if (!map) return;
    
    let lat: number | null = null;
    let lng: number | null = null;
    
    // Prefer merged input if provided
    if (coordinateText && coordinateText.trim()) {
      const parsed = parseLatLngText(coordinateText);
      if (parsed) { lat = parsed.lat; lng = parsed.lng; }
    }
    
    if (lat === null || lng === null) {
      lat = parseFloat(coordinates.lat);
      lng = parseFloat(coordinates.lng);
    }
    
    // Track coordinate search attempt
    analyticsService.trackEvent('map_coordinate_search', {
      has_valid_lat: typeof lat === 'number' && !isNaN(lat) && lat >= -90 && lat <= 90,
      has_valid_lng: typeof lng === 'number' && !isNaN(lng) && lng >= -180 && lng <= 180
    });
    
    if (lat === null || lng === null || isNaN(lat) || isNaN(lng)) {
      console.error('Invalid coordinates');
      return;
    }
    
    if (lat < -90 || lat > 90) {
      console.error('Latitude must be between -90 and 90');
      return;
    }
    
    if (lng < -180 || lng > 180) {
      console.error('Longitude must be between -180 and 180');
      return;
    }
    
    // Remove existing marker if present
    if (currentMarker) {
      currentMarker.remove();
    }
    
    // Create a new marker with a custom pin appearance
    const markerElement = document.createElement('div');
    markerElement.className = 'coordinate-marker';
    markerElement.style.cssText = `
      width: 24px;
      height: 36px;
      position: relative;
      cursor: pointer;
    `;
    
    // Create the pin shape
    const pinShape = document.createElement('div');
    pinShape.style.cssText = `
      width: 24px;
      height: 24px;
      background-color: #ef4444;
      border: 3px solid white;
      border-radius: 50% 50% 50% 0;
      transform: rotate(-45deg);
      box-shadow: 0 3px 10px rgba(0,0,0,0.4);
      position: absolute;
      top: 0;
      left: 0;
    `;
    
    // Create the center dot
    const centerDot = document.createElement('div');
    centerDot.style.cssText = `
      width: 8px;
      height: 8px;
      background-color: white;
      border-radius: 50%;
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
    `;
    pinShape.appendChild(centerDot);
    markerElement.appendChild(pinShape);
    
    // Add a pulse animation
    const pulseElement = document.createElement('div');
    pulseElement.style.cssText = `
      position: absolute;
      top: -8px;
      left: -8px;
      width: 40px;
      height: 40px;
      background-color: rgba(239, 68, 68, 0.2);
      border-radius: 50%;
      animation: pulse 2s infinite;
    `;
    markerElement.appendChild(pulseElement);
    
    // Add CSS animation if not already present
    if (!document.getElementById('marker-pulse-style')) {
      const style = document.createElement('style');
      style.id = 'marker-pulse-style';
      style.textContent = `
        @keyframes pulse {
          0% { transform: scale(0.8); opacity: 1; }
          50% { transform: scale(1.2); opacity: 0.5; }
          100% { transform: scale(0.8); opacity: 1; }
        }
      `;
      document.head.appendChild(style);
    }
    
    const marker = new mapboxgl.Marker(markerElement)
      .setLngLat([lng, lat])
      .addTo(map);
    
    setCurrentMarker(marker);
    
    // Fly to location with optimal zoom level (16 for detailed view)
    map.flyTo({
      center: [lng, lat],
      zoom: 16,
      essential: true,
      duration: 2000, // Smoother 2-second animation
      curve: 1.42, // More natural curve
    });
    
    setCoordinates({ lat: '', lng: '' });
    setCoordinateText('');
  };

  useEffect(() => {
    if (searchMode === 'address') {
      const timeoutId = setTimeout(() => {
        if (searchQuery) searchAddress(searchQuery);
        else {
          addressSearchAbortRef.current?.abort();
          setSearchResults([]);
          setIsSearching(false);
        }
      }, 300);

      return () => {
        clearTimeout(timeoutId);
        addressSearchAbortRef.current?.abort();
      };
    }
  }, [searchQuery, searchMode]);

  // Reset selected index when search results change
  useEffect(() => {
    setSelectedSearchIndex(-1);
  }, [searchResults]);

  // Click outside handler to close dropdown
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(event.target as Node)) {
        setSearchResults([]);
        setSelectedSearchIndex(-1);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const searchParcel = async () => {
    if (!parcelQuery.trim() || !selectedState || !map) {
      return;
    }

    setIsLoadingParcels(true);
    try {
      // Use the authenticated request helper
      const response = await apiClient.get(
        `/geoprocessing/secure-parcel-search?region=${encodeURIComponent(selectedState.label)}&parcel_id=${encodeURIComponent(parcelQuery)}`
      );

      if (response.status !== 200) {
        throw new Error('Failed to fetch parcel results');
      }

      const data = await response.data;
      
      if (data.status === 'OK' && data.results && data.results.length > 0) {
        setParcelResults(data.results);
      } else {
        setParcelResults([]);
      }
    } catch (error) {
      console.error('Error searching for parcels:', error);
      setParcelResults([]);
    } finally {
      setIsLoadingParcels(false);
    }
  };

  const handleParcelResultClick = (parcel: any) => {
    if (!map || !parcel.geom_as_wkt) return;
    
    // Track parcel selection
    analyticsService.trackEvent('map_parcel_selected', {
      state: selectedState?.value,
      has_geometry: true,
      has_address: !!parcel.address,
      has_owner: !!parcel.owner,
      has_acres: !!parcel.acres
    });
    
    try {
      const geoJSON = wktToGeoJSON(parcel.geom_as_wkt);
      const bounds = new mapboxgl.LngLatBounds();
      
      if (geoJSON.geometry.type === 'Polygon') {
        geoJSON.geometry.coordinates[0].forEach((coord: number[]) => {
          bounds.extend(coord as [number, number]);
        });
      } else if (geoJSON.geometry.type === 'MultiPolygon') {
        geoJSON.geometry.coordinates.forEach(polygon => {
          polygon[0].forEach((coord: number[]) => {
            bounds.extend(coord as [number, number]);
          });
        });
      }
      
      // 1. Activate parcel layer if not already active
      if (layerStates && !layerStates.parcels && onLayerToggle) {
        onLayerToggle('parcels');
      }
      
      // 2. Fly to the parcel location
      map.fitBounds(bounds, {
        padding: { top: 50, bottom: 50, left: 50, right: 50 },
        maxZoom: 18,
        duration: 1000 // Smooth animation
      });

      // 3. Highlight the parcel polygon after map animation completes
      setTimeout(() => {
        // Try to find and highlight the parcel using robust_id or parcel_id
        const robust_id = parcel.robust_id || parcel.parcel_id || parcel.id;
        if (robust_id && map.getSource('parcels')) {
          // Query for features at the parcel location to find the matching parcel
          const centerPoint = bounds.getCenter();
          const point = map.project(centerPoint);
          const features = map.queryRenderedFeatures(point, { layers: ['parcels-fill'] });
          
          if (features.length > 0) {
            const targetFeature = features.find(f => 
              f.properties?.robust_id === robust_id || 
              f.properties?.parcel_id === robust_id
            ) || features[0]; // Use first feature if exact match not found
            
            if (targetFeature && targetFeature.id) {
              // Set the parcel as selected to highlight it
              map.setFeatureState(
                { source: 'parcels', sourceLayer: 'parcels', id: targetFeature.id },
                { selected: true }
              );
            }
          }
        }
      }, 1200); // Delay to allow map animation and layer loading to complete

      // Clear results after zooming
      setParcelResults([]);
      setParcelQuery('');
    } catch (err) {
      console.error('Error converting WKT to GeoJSON:', err);
    }
  };

  const handleExportScreenshots = async () => {
    if (!project || !map) {
      toast.error('Project or map not available');
      return;
    }

    setIsExportingScreenshots(true);
    const loadingToast = toast.loading('Preparing screenshots export...', { duration: 0 });

    try {
      // Get all AOI features from Firebase
      const projectId = getCurrentProjectId() || project.id;
      const allFeatures = await getAOIFeatures(projectId);
      
      // Filter to only parcel features
      const parcelFeatures = allFeatures.filter(
        (feature: any) => feature.properties?.source === 'parcel'
      );

      if (parcelFeatures.length === 0) {
        toast.dismiss(loadingToast);
        toast.error('No parcels found in project. Please add parcels to the project first.');
        setIsExportingScreenshots(false);
        return;
      }

      toast.dismiss(loadingToast);
      const capturingToast = toast.loading(`Capturing ${parcelFeatures.length} parcel screenshot(s)...`, { duration: 0 });

      // Capture screenshot for each parcel
      const parcelScreenshots: Array<{
        screenshot: string;
        owner: string;
        acres: string | number;
        apn_pin: string;
        address: string;
      }> = [];

      for (let i = 0; i < parcelFeatures.length; i++) {
        const parcel = parcelFeatures[i];
        
        // Extract parcel data from properties
        const owner = parcel.properties?.owner || 'Unknown Owner';
        const acres = parcel.properties?.acreage_calc || parcel.properties?.acres || '-';
        const apn_pin = parcel.properties?.parcel_id || parcel.properties?.apn_pin || '-';
        const address = parcel.properties?.address || '-';

        // Fit map to this parcel
        const bounds = new mapboxgl.LngLatBounds();
        if (parcel.geometry.type === 'Polygon') {
          parcel.geometry.coordinates[0].forEach((coord: number[]) => {
            bounds.extend([coord[0], coord[1]] as [number, number]);
          });
        } else if (parcel.geometry.type === 'MultiPolygon') {
          parcel.geometry.coordinates.forEach((polygon: number[][][]) => {
            polygon[0].forEach((coord: number[]) => {
              bounds.extend([coord[0], coord[1]] as [number, number]);
            });
          });
        }

        if (!bounds.isEmpty()) {
          const tempSourceId = `screenshot-parcel-${i}`;
          const tempFillId = `screenshot-parcel-fill-${i}`;
          const tempLineId = `screenshot-parcel-line-${i}`;
          
          // Clean up any existing layers
          try {
            if (map.getLayer(tempLineId)) map.removeLayer(tempLineId);
            if (map.getLayer(tempFillId)) map.removeLayer(tempFillId);
            if (map.getSource(tempSourceId)) map.removeSource(tempSourceId);
          } catch {}
          
          // Add parcel as GeoJSON source
          map.addSource(tempSourceId, {
            type: 'geojson',
            data: parcel as any
          });
          
          // Add fill and line layers
          map.addLayer({
            id: tempFillId,
            type: 'fill',
            source: tempSourceId,
            paint: {
              'fill-color': '#FF8C00',
              'fill-opacity': 0.2
            }
          });
          
          map.addLayer({
            id: tempLineId,
            type: 'line',
            source: tempSourceId,
            paint: {
              'line-color': '#FF8C00',
              'line-width': 3
            }
          });
          
          // Fit map to bounds
          map.fitBounds(bounds, {
            padding: { top: 100, bottom: 100, left: 100, right: 100 },
            animate: false,
            maxZoom: 18,
            duration: 0
          });
          
          map.triggerRepaint();

          // Wait for map to be ready (optimized timing)
          await new Promise<void>((resolve) => {
            let moveEnded = false;
            let mapIdle = false;
            let tilesLoaded = false;
            let resolved = false;
            
            const checkReady = () => {
              if (!resolved && moveEnded && mapIdle && tilesLoaded) {
                resolved = true;
                setTimeout(() => resolve(), 500);
              }
            };
            
            const onMoveEnd = () => {
              if (!moveEnded) {
                moveEnded = true;
                map.off('moveend', onMoveEnd);
                checkReady();
              }
            };
            
            const onIdle = () => {
              if (!mapIdle) {
                mapIdle = true;
                map.off('idle', onIdle);
                checkReady();
              }
            };
            
            const onSourceData = (e: any) => {
              if (e.isSourceLoaded && !tilesLoaded) {
                tilesLoaded = true;
                map.off('sourcedata', onSourceData);
                checkReady();
              }
            };
            
            map.once('moveend', onMoveEnd);
            map.once('idle', onIdle);
            map.on('sourcedata', onSourceData);
            
            setTimeout(() => {
              if (!resolved) {
                resolved = true;
                map.off('moveend', onMoveEnd);
                map.off('idle', onIdle);
                map.off('sourcedata', onSourceData);
                resolve();
              }
            }, 5000);
          });
        }

        // Capture screenshot
        const screenshot = await new Promise<string>((resolve, reject) => {
          try {
            const mapCanvas = map.getCanvas();
            if (!mapCanvas) {
              reject(new Error('Map canvas not available'));
              return;
            }
            
            const targetWidth = 1280;
            const targetHeight = 720;
            const screenshotCanvas = document.createElement('canvas');
            screenshotCanvas.width = targetWidth;
            screenshotCanvas.height = targetHeight;
            const ctx = screenshotCanvas.getContext('2d');
            
            if (!ctx) {
              reject(new Error('Could not get canvas context'));
              return;
            }
            
            ctx.drawImage(mapCanvas, 0, 0, targetWidth, targetHeight);
            resolve(screenshotCanvas.toDataURL('image/png', 0.95));
          } catch (error: any) {
            reject(error);
          }
        });

        // Clean up temporary layers
        if (!bounds.isEmpty()) {
          try {
            const tempSourceId = `screenshot-parcel-${i}`;
            const tempFillId = `screenshot-parcel-fill-${i}`;
            const tempLineId = `screenshot-parcel-line-${i}`;
            if (map.getLayer(tempLineId)) map.removeLayer(tempLineId);
            if (map.getLayer(tempFillId)) map.removeLayer(tempFillId);
            if (map.getSource(tempSourceId)) map.removeSource(tempSourceId);
          } catch {}
        }
        
        if (!screenshot || screenshot.length < 100) {
          toast.warning(`Warning: Screenshot ${i + 1} may be invalid`);
        }

        parcelScreenshots.push({
          screenshot: screenshot,
          owner: String(owner),
          acres: String(acres),
          apn_pin: String(apn_pin),
          address: String(address)
        });

        toast.dismiss(capturingToast);
        toast.loading(`Captured ${i + 1}/${parcelFeatures.length} screenshot(s)...`, { duration: 0, id: capturingToast });
      }

      toast.dismiss(capturingToast);
      const generatingToast = toast.loading('Generating PDF...', { duration: 0 });

      const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1';
      const { auth } = await import('@/lib/firebase');
      const token = await auth.currentUser?.getIdToken();
      
      try {
        const response = await fetch(`${API_BASE_URL}/reports/generate-screenshots-pdf`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token || ''}`
          },
          body: JSON.stringify({
            projectName: project.projectName,
            projectType: project.projectType,
            parcelScreenshots: parcelScreenshots.map(p => ({
              screenshot: p.screenshot,
              owner: p.owner,
              acres: p.acres,
              apn_pin: p.apn_pin,
              address: p.address
            }))
          })
        });

        if (!response.ok) {
          throw new Error(`Failed to generate PDF: ${response.status} ${response.statusText}`);
        }

        const blob = await response.blob();
        if (!blob || blob.size === 0) {
          throw new Error('Received empty PDF from server');
        }
        
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${project.projectName}-Screenshots.pdf`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);

        toast.dismiss(generatingToast);
        toast.success(`Successfully exported ${parcelScreenshots.length} parcel screenshot(s)`);
      } catch (fetchError: any) {
        toast.dismiss(generatingToast);
        throw fetchError;
      }
    } catch (error: any) {
      toast.error(error.message || 'Failed to export screenshots');
    } finally {
      setIsExportingScreenshots(false);
    }
  };

  const handleEditSave = async () => {
    if (!onProjectUpdate) return;
    const nameCheck = validateDisplayNameWithMax(
      editName,
      PROJECT_DISPLAY_NAME_MAX_LEN,
      'Project name'
    );
    if (!nameCheck.ok) {
      setEditNameError(nameCheck.message);
      return;
    }
    setEditNameError(null);
    
    // Parse capacity values if provided
    const dcCapacityMw = editDcCapacity.trim() ? parseFloat(editDcCapacity) : undefined;
    const acCapacityMw = editAcCapacity.trim() ? parseFloat(editAcCapacity) : undefined;
    
    // Validate capacity values if provided
    if (editDcCapacity.trim() && (isNaN(dcCapacityMw!) || dcCapacityMw! <= 0)) {
      toast.error('DC capacity must be a positive number');
      return;
    }
    if (editAcCapacity.trim() && (isNaN(acCapacityMw!) || acCapacityMw! <= 0)) {
      toast.error('AC capacity must be a positive number');
      return;
    }
    
    const intentAtSave = editDialogIntent;

    // Track project edit attempt
    analyticsService.trackEvent('map_project_edit', {
      is_name_change: project?.projectName !== nameCheck.trimmed,
      is_type_change: toTypeSelection(project) !== editType,
      ...projectTypeParams(fromTypeSelection(editType)),
      from_report_button: intentAtSave === 'report',
      has_capacity: !!(dcCapacityMw || acCapacityMw)
    });
    
    setIsUpdating(true);
    try {
      // For solar projects, always pass capacity (even if empty) to allow clearing
      // For BESS projects, pass undefined
      const capacity = editIncludesSolar
        ? { dcCapacityMw, acCapacityMw } 
        : undefined;
      await onProjectUpdate(nameCheck.trimmed, editType, capacity, editNotes);
      setShowEditDialog(false);
      setEditDialogIntent(null);

      // Report flow only: user hit Generate Report with an unnamed project and is fixing the title here.
      if (intentAtSave === 'report') {
        if (
          Notification.permission !== 'granted' &&
          shouldShowReportPushDisclaimer(Date.now(), localStorage)
        ) {
          setShowReportPushModal(true);
        }
        setIsGeneratedReportOpen(true);
      } else if (intentAtSave === 'export') {
        setTimeout(() => {
          handleExportScreenshots();
        }, 500);
      }
    } catch (error) {
      console.error('Error updating project:', error);
    } finally {
      setIsUpdating(false);
    }
  };


  const handleNext = () => {
    const currentIndex = steps.findIndex(step => step.id === currentStep);
    if (currentIndex < steps.length - 1) {
      const nextStep = steps[currentIndex + 1].id;
      setCurrentStep(nextStep);
    }
  };

  const handleBack = () => {
    const currentIndex = steps.findIndex(step => step.id === currentStep);
    if (currentIndex > 0 && !loadingStep) {
      setCurrentStep(steps[currentIndex - 1].id);
    }
  };

  const [supportDialogOpen, setSupportDialogOpen] = useState(false);

  if (isLoading) {
    return (
      <div className="w-full h-12 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b flex items-center px-2 sm:px-4">
        <div className="animate-pulse h-4 w-48 max-w-full bg-muted rounded"></div>
      </div>
    );
  }

  const handleGetHelp = () => {
    setSupportDialogOpen(true);
  };

  return (
    <>
      <div className="w-full min-h-12 sm:h-12 min-w-0 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b flex flex-wrap sm:flex-nowrap items-center content-center gap-1.5 sm:gap-2 lg:gap-3 px-2 sm:px-3 lg:px-4 py-1 sm:py-0">
          {/* EPSA Logo */}
          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          <img
            src={isDarkMode() ? "/img/epsa_icon_white.png" : "/img/epsa_icon_dark.png"}
            alt="EPSA Logo"
            className="h-10 w-auto shrink-0"
          />
            <span className="text-xl lg:text-2xl leading-none hidden lg:inline">EPSA</span>
            <Button
              variant="ghost"
              size="sm"
              className="gap-2 px-2 lg:px-3"
              title="Dashboard"
              aria-label="Dashboard"
              onClick={handleDashboardClick}
            >
              <LayoutDashboard className="h-4 w-4" />
              <span className="hidden lg:inline">Dashboard</span>
            </Button>
          </div>

          {/* Search Section — width tracks the viewport, then shrinks if the bar is still tight */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 shrink-0 px-1.5 sm:px-2.5"
                  aria-label={searchMode === 'address' ? 'Address search' : searchMode === 'coordinates' ? 'Coordinate search' : 'Parcel search'}
                >
                  <span className="hidden sm:inline">
                    {searchMode === 'address' ? 'Address' : searchMode === 'coordinates' ? 'Coordinates' : 'Parcel'}
                  </span>
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem onClick={() => setSearchMode('address')}>
                  Address Search
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSearchMode('coordinates')}>
                  Coordinate Search
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSearchMode('parcel')}>
                  Parcel Search
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {searchMode === 'address' ? (
              <div className="relative w-[clamp(7rem,18vw,20rem)] shrink-0" ref={searchContainerRef}>
                <Input
                  type="text"
                  placeholder="Search location..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (!e.target.value.trim()) {
                      setSearchResults([]);
                      setSelectedSearchIndex(-1);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setSelectedSearchIndex(prev => 
                        prev < searchResults.length - 1 ? prev + 1 : prev
                      );
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSelectedSearchIndex(prev => prev > 0 ? prev - 1 : prev);
                    } else if (e.key === 'Enter' && selectedSearchIndex >= 0 && searchResults[selectedSearchIndex]) {
                      e.preventDefault();
                      handleSearchResultClick(searchResults[selectedSearchIndex]);
                    } else if (e.key === 'Escape') {
                      setSearchResults([]);
                      setSelectedSearchIndex(-1);
                    }
                  }}
                  onFocus={() => {
                    if (searchResults.length > 0) {
                      setSelectedSearchIndex(0);
                    }
                  }}
                  className="pl-8 w-full"
                />
                <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                {(isSearching || searchResults.length > 0) && searchQuery.trim() && (
                  <div className="absolute top-full left-0 right-0 mt-1 bg-background/95 backdrop-blur-md border rounded-md shadow-lg max-h-60 overflow-y-auto z-50">
                    {isSearching ? (
                      <div className="p-3 text-sm text-muted-foreground">Searching...</div>
                    ) : (
                      searchResults.map((result, index) => (
                        <div
                          key={index}
                          className={`flex items-start gap-2 p-2 cursor-pointer transition-colors ${
                            index === selectedSearchIndex 
                              ? 'bg-accent/70 text-accent-foreground' 
                              : 'hover:bg-accent/50'
                          }`}
                          onClick={() => handleSearchResultClick(result)}
                          onMouseEnter={() => setSelectedSearchIndex(index)}
                        >
                          <MapPin className="h-4 w-4 mt-1 text-muted-foreground" />
                          <div>
                            <div className="font-medium">{result.text}</div>
                            <div className="text-xs text-muted-foreground">{result.place_name}</div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ) : searchMode === 'coordinates' ? (
              <div className="flex items-center gap-2 min-w-0 w-[clamp(8rem,22vw,24rem)] max-w-full shrink">
                <Input
                  type="text"
                  placeholder="Latitude, Longitude"
                  value={coordinateText}
                  onChange={(e) => setCoordinateText(e.target.value)}
                  className="min-w-0 flex-1"
                  onKeyDown={(e) => { if (e.key === 'Enter') handleCoordinateSearch(); }}
                />
                <Button size="sm" className="shrink-0" onClick={handleCoordinateSearch}>
                  Search
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 sm:gap-2 relative min-w-0 w-[clamp(12rem,34vw,36rem)] max-w-full shrink">
                {/* State Selection */}
                <Popover open={open} onOpenChange={setOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      ref={stateSelectRef}
                      variant="outline"
                      role="combobox"
                      aria-expanded={open}
                      className="w-[7.5rem] sm:w-[10rem] lg:w-[200px] max-w-[42%] justify-between bg-background/70 backdrop-blur-sm supports-[backdrop-filter]:bg-background/40 border-white/10 min-w-0 shrink px-2"
                    >
                      <span className="truncate">
                        {selectedState ? selectedState.label : "Select state..."}
                      </span>
                      <ChevronDown className="ml-1 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[200px] p-0 bg-background/95 backdrop-blur-sm supports-[backdrop-filter]:bg-background/80 border-white/20">
                    <Command className="bg-transparent">
                      <CommandInput placeholder="Search state..." className="bg-transparent" />
                      <CommandList className="bg-transparent">
                        <CommandEmpty>No state found.</CommandEmpty>
                        <CommandGroup>
                          {US_STATES.map((state) => (
                            <CommandItem
                              key={state.value}
                              value={state.value}
                              onSelect={() => {
                                setSelectedState(state);
                                setOpen(false);
                              }}
                              className="hover:bg-white/10"
                            >
                              <CheckIcon
                                className={cn(
                                  "mr-2 h-4 w-4",
                                  selectedState?.value === state.value ? "opacity-100" : "opacity-0"
                                )}
                              />
                              {state.label}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>

                <Input
                  type="text"
                  placeholder="Enter parcel ID..."
                  value={parcelQuery}
                  onChange={(e) => setParcelQuery(e.target.value)}
                  className="min-w-0 flex-1 max-w-48 bg-background/70 backdrop-blur-sm supports-[backdrop-filter]:bg-background/40 border-white/10"
                  disabled={!selectedState}
                />
                <Button 
                  size="sm"
                  className="shrink-0 px-2 sm:px-3"
                  onClick={searchParcel}
                  disabled={!selectedState || !parcelQuery || isLoadingParcels}
                >
                  {isLoadingParcels ? 'Searching...' : 'Search'}
                </Button>

                {parcelResults.length > 0 && (
                  <div className="absolute top-full left-0 mt-1 bg-background/95 backdrop-blur-md border rounded-md shadow-lg max-h-[400px] overflow-y-auto z-50 w-[min(500px,calc(100vw-2rem))]">
                    <div className="sticky top-0 bg-muted/50 backdrop-blur-sm p-2 border-b">
                      <div className="text-sm font-medium">
                        Found {parcelResults.length} parcels
                      </div>
                    </div>
                    <div className="divide-y">
                      {parcelResults.map((parcel, index) => (
                        <div
                          key={index}
                          className="flex items-start gap-3 p-3 hover:bg-accent/50 cursor-pointer transition-colors group"
                          onClick={() => handleParcelResultClick(parcel)}
                        >
                          <div className="mt-1 shrink-0">
                            <LandPlot className="h-5 w-5 text-primary" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <div className="font-medium truncate">
                                {parcel.address || 'Parcel ' + parcel.parcel_id}
                              </div>
                              <div className="text-xs px-1.5 py-0.5 rounded-full bg-muted shrink-0">
                                {parcel.parcel_id}
                              </div>
                            </div>
                            <div className="text-sm text-muted-foreground mt-0.5">
                              {parcel.county_name}, {parcel.state_abbr}
                            </div>
                            {parcel.owner && (
                              <div className="text-sm text-muted-foreground mt-1 flex items-center gap-1">
                                <span className="text-xs">Owner:</span>
                                <span className="font-medium truncate">{parcel.owner}</span>
                              </div>
                            )}
                            {parcel.acres && (
                              <div className="text-xs text-muted-foreground mt-1">
                                {parcel.acres} acres
                              </div>
                            )}
                          </div>
                          <Button 
                            variant="ghost" 
                            size="sm"
                            className="ml-2 h-8 w-8 p-0 opacity-0 group-hover:opacity-100 shrink-0"
                          >
                            <ChevronDown className="h-4 w-4" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {project && (
            <>
              {/* Project Details */}
              <div className="h-8 border-l hidden md:block shrink-0" />
              <div className="hidden md:flex items-center gap-1.5 min-w-[5.5rem] max-w-[7.5rem] lg:max-w-[11rem] xl:max-w-[18rem] shrink">
                <div className="flex items-center gap-0.5 min-w-[4.5rem] flex-1">
                  <h2 className="text-sm font-semibold truncate min-w-0" title={project.projectName}>{project.projectName}</h2>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 w-6 p-0 shrink-0"
                    title="Edit project"
                    aria-label="Edit project"
                    onClick={() => {
                      setEditDialogIntent('general');
                      setShowEditDialog(true);
                    }}
                  >
                    <Pencil className="h-3 w-3" />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground whitespace-nowrap hidden min-[1440px]:block shrink-0">
                  {projectTypeLabel(project)} Project
                </p>
              </div>
            </>
          )}
        
        <div className="flex items-center gap-1 sm:gap-2 shrink-0 ml-auto">
          {project &&(
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="px-2 xl:px-3" title="Report" aria-label="Report">
                  <FileText className="h-4 w-4" />
                  <span className="hidden xl:inline">Report</span>
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => {
                    void handleGenerateReportMenuClick();
                  }}
                >
                  <FileText className="h-4 w-4 mr-2" />
                  Generate Report
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setIsViewReportsOpen(!isViewReportsOpen);
                    if(isGeneratedReportOpen) {
                      setIsGeneratedReportOpen(false);
                    }
                  }}
                >
                  <Eye className="h-4 w-4 mr-2" />
                  View Reports
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {project && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="px-2 xl:px-3" title="Export" aria-label="Export" disabled={isExportingScreenshots}>
                  <Download className="h-4 w-4" />
                  <span className="hidden xl:inline">Export</span>
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={async () => {
                    // Check if project name is default "Untitled Project"
                    if (!project.projectName || project.projectName === "Untitled Project") {
                      // Show edit dialog to prompt user to give a proper name
                      setEditName(project.projectName || "Untitled Project");
                      setEditType(toTypeSelection(project));
                      setEditNotes(project.notes || '');
                      setEditDialogIntent('export');
                      setShowEditDialog(true);
                      toast.error("Please give your project a proper name before exporting screenshots");
                    } else {
                      // Project has a proper name, proceed with screenshots export
                      await handleExportScreenshots();
                    }
                  }}
                  disabled={isExportingScreenshots}
                >
                  <Camera className="h-4 w-4 mr-2" />
                  Screenshots
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {project && (
            <Button
              variant="outline"
              size="sm"
              className="px-2 xl:px-3"
              title="Share"
              aria-label="Share"
              onClick={() => setShareDialogOpen(true)}
            >
              <Share2 className="h-4 w-4" />
              <span className="hidden xl:inline">Share</span>
            </Button>
          )}
          
          <Button
            variant="outline"
            size="sm"
            className="px-2 2xl:px-3"
            title="County Sentiment"
            aria-label="County Sentiment"
            onClick={() => navigate('/sentiment-map')}
          >
            <Map className="h-4 w-4" />
            <span className="hidden xl:inline 2xl:hidden">Sentiment</span>
            <span className="hidden 2xl:inline">County Sentiment</span>
          </Button>

          {/* Help & Tour Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="px-2 xl:px-3" title="Help" aria-label="Help">
                <Info className="h-4 w-4" />
                <span className="hidden xl:inline">Help</span>
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={handleGetHelp}>
                <Mail className="h-4 w-4 mr-2" />
                Contact Support
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => {
                // Start the tour by triggering the tour button click
                const tourButton = document.querySelector('[data-testid="map-tour-button"]');
                if (tourButton) {
                  (tourButton as HTMLElement).click();
                }
              }}>
                <HelpCircle className="h-4 w-4 mr-2" />
                Start Tour
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => window.open('/user-guide', '_blank', 'noopener,noreferrer')}>
                <BookOpen className="h-4 w-4 mr-2" />
                User Guide
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          
          {/* Map Tour Component (hidden but functional) */}
          <div className="hidden">
            <MapTour 
              isFirstTime={isFirstTime}
              onComplete={() => {
                markTourCompleted();
                // Track tour completion
                analyticsService.trackEvent('map_tour_completed', {
                  is_first_time: isFirstTime
                });
              }}
            />
          </div>
        </div>
        
      </div>

      <ReportPushDisclaimerModal
        open={showReportPushModal}
        onOpenChange={setShowReportPushModal}
        onProceedToReport={openGeneratedReportPanel}
      />

      {/* Generated Report Panel */}
      <GeneratedReportPanel
        projectId={project?.id || ''}
        projectType={project?.projectType}
        projectComponents={project?.projectComponents}
        projectName={project?.projectName}
        open={isGeneratedReportOpen}
        onClose={() => setIsGeneratedReportOpen(false)}
        floodlandSetback={floodlandSetback}
        setFloodlandSetback={setFloodlandSetback}
        transmissionSetback={transmissionSetback}
        setTransmissionSetback={setTransmissionSetback}
        boundarySetback={boundarySetback}
        setBoundarySetback={setBoundarySetback}
        buildingSetback={buildingSetback}
        setBuildingSetback={setBuildingSetback}
        roadSetback={roadSetback}
        setRoadSetback={setRoadSetback}
        currentStep={currentStep}
        setCurrentStep={setCurrentStep}
        loadingStep={loadingStep}
        handleNext={handleNext}
        handleBack={handleBack}
        steps={steps}
      />

      {/* View Reports Panel */}
      <ViewReportsPanel
        projectId={project?.id || ''}
        projectName={project?.projectName}
        open={isViewReportsOpen}
        onClose={() => setIsViewReportsOpen(false)}
      />
       

      {/* Edit Project Dialog */}
      <Dialog open={showEditDialog} onOpenChange={(open) => {
        setShowEditDialog(open);
        if (!open) {
          setEditDialogIntent(null);
          // Reset fields to saved values if dialog is cancelled
          if (project) {
            setEditNotes(project.notes || '');
            const pvSystemDesign = project.pvSystemDesign;
            if (pvSystemDesign?.user_provided_capacity) {
              if (pvSystemDesign.dc_capacity_mw !== undefined) {
                setEditDcCapacity(pvSystemDesign.dc_capacity_mw.toString());
              } else {
                setEditDcCapacity('');
              }
              if (pvSystemDesign.ac_capacity_mw !== undefined) {
                setEditAcCapacity(pvSystemDesign.ac_capacity_mw.toString());
              } else {
                setEditAcCapacity('');
              }
            } else {
              setEditDcCapacity('');
              setEditAcCapacity('');
            }
          }
        }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editDialogIntent === 'report' || editDialogIntent === 'export' || editDialogIntent === 'upload'
                ? 'Name Your Project'
                : 'Edit Project Details'}
            </DialogTitle>
            <DialogDescription>
              {editDialogIntent === 'upload'
                ? 'Your file is uploaded. Give your project a name and add its details.'
                : editDialogIntent === 'export'
                ? 'Please give your project a proper name before exporting screenshots.'
                : editDialogIntent === 'report'
                  ? 'Please give your project a proper name before generating a report.'
                  : 'Update your project name and type.'}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <div className="space-y-1">
                <Input
                  id="projectName"
                  placeholder="Project name"
                  value={editName}
                  maxLength={PROJECT_DISPLAY_NAME_MAX_LEN}
                  aria-invalid={!!editNameError}
                  aria-describedby={editNameError ? 'edit-project-name-error' : 'edit-project-name-hint'}
                  onChange={(e) => {
                    const value = e.target.value;
                    setEditName(value);
                    const check = validateDisplayNameWithMax(
                      value,
                      PROJECT_DISPLAY_NAME_MAX_LEN,
                      'Project name'
                    );
                    setEditNameError(check.ok ? null : check.message);
                  }}
                />
                {editNameError ? (
                  <p id="edit-project-name-error" className="text-sm text-destructive" role="alert">
                    {editNameError}
                  </p>
                ) : (
                  <>
                    {editName.length > 0 && (
                      <p
                        className={`text-xs ${editName.length > PROJECT_DISPLAY_NAME_MAX_LEN ? 'text-destructive' : 'text-muted-foreground'}`}
                      >
                        {editName.length}/{PROJECT_DISPLAY_NAME_MAX_LEN} characters
                      </p>
                    )}
                    <p id="edit-project-name-hint" className="text-xs text-muted-foreground">
                      {FILENAME_SAFE_DISPLAY_NAME_RULE} Max {PROJECT_DISPLAY_NAME_MAX_LEN} characters.
                    </p>
                  </>
                )}
              </div>
            </div>
            <div className="grid gap-2">
              <ProjectTypeSelect value={editType} onValueChange={(value) => {
                setEditType(value);
                // Clear capacity fields when the new type has no solar
                if (!hasProjectType(fromTypeSelection(value), 'solar')) {
                  setEditDcCapacity('');
                  setEditAcCapacity('');
                }
              }} />
            </div>
            {editIncludesSolar && (
              <>
                <div className="grid gap-2">
                  <label htmlFor="dcCapacity" className="text-sm font-medium">
                    DC Capacity (MW) <span className="text-muted-foreground font-normal">(Optional)</span>
                  </label>
                  <Input
                    id="dcCapacity"
                    type="number"
                    placeholder="Enter DC capacity"
                    value={editDcCapacity}
                    min="0"
                    step="0.001"
                    onChange={(e) => setEditDcCapacity(e.target.value)}
                  />
                </div>
                <div className="grid gap-2">
                  <label htmlFor="acCapacity" className="text-sm font-medium">
                    AC Capacity (MW) <span className="text-muted-foreground font-normal">(Optional)</span>
                  </label>
                  <Input
                    id="acCapacity"
                    type="number"
                    placeholder="Enter AC capacity"
                    value={editAcCapacity}
                    min="0"
                    step="0.001"
                    onChange={(e) => setEditAcCapacity(e.target.value)}
                  />
                </div>
                {dcAcRatio !== null && (
                  <div className="text-xs text-muted-foreground">
                    DC/AC Ratio: {dcAcRatio.toFixed(2)}
                  </div>
                )}
              </>
            )}
            <div className="grid gap-2">
              <label htmlFor="editNotes" className="text-sm font-medium">
                Notes <span className="text-muted-foreground font-normal">(Optional)</span>
              </label>
              <Textarea
                id="editNotes"
                placeholder="Add any notes about this project..."
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter className="flex-col items-stretch gap-2 sm:flex-col sm:space-x-0">
            {saveDisabledReason && !isUpdating ? (
              <p className="text-sm text-destructive text-left" role="status">
                {saveDisabledReason}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => {
              setShowEditDialog(false);
              setEditDialogIntent(null);
            }}>
              Cancel
            </Button>
            <Button 
              onClick={handleEditSave} 
              disabled={isUpdating || !isDisplayNameValid(editName, PROJECT_DISPLAY_NAME_MAX_LEN)}
            >
              {isUpdating ? 'Saving...' : 'Save Changes'}
            </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Share Project Dialog */}
      <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share Project</DialogTitle>
            <DialogDescription>
              Enter the email address of a member of your organization to share this project with.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  if (!project) return;
                  setIsLoadingShared(true);
                  try {
                    const resp = await apiClient.get(`/projects/${project.id}/shared-users`);
                    const users: Array<{ id: string; email: string }> = (resp.data || []).map(
                      (u: any) => ({ id: u.userId, email: (u.email || '').toLowerCase() })
                    );
                    setSharedUsers(users);
                  } catch (e) {
                    toast.error('Failed to load access list');
                  } finally {
                    setIsLoadingShared(false);
                  }
                }}
              >
                {isLoadingShared ? 'Loading access...' : 'Refresh access list'}
              </Button>
              {sharedUsers.length > 0 ? (
                <div className="border rounded-md p-2 space-y-2">
                  {sharedUsers.map(u => (
                    <div key={u.id} className="flex items-center justify-between text-sm">
                      <span>{u.email}</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          if (!project) return;
                          try {
                            await apiClient.delete(`/projects/${project.id}/shared-users/${u.id}`);
                            setSharedUsers(prev => prev.filter(x => x.id !== u.id));
                            toast.success('Removed access');
                          } catch (e) {
                            toast.error('Failed to remove access');
                          }
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-muted-foreground">No shared users yet.</div>
              )}
            </div>
            <div className="grid gap-2">
              <Input
                type="email"
                placeholder="user@example.com"
                value={shareEmail}
                aria-invalid={!!shareEmailError}
                aria-describedby={shareEmailError ? 'share-email-error' : undefined}
                onChange={(e) => {
                  setShareEmail(e.target.value);
                  if (shareEmailError) setShareEmailError(null);
                }}
              />
              {shareEmailError ? (
                <p id="share-email-error" className="text-sm text-destructive" role="alert">
                  {shareEmailError}
                </p>
              ) : null}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShareDialogOpen(false)}>Cancel</Button>
            <Button
              disabled={!shareEmail.trim() || shareLoading}
              onClick={async () => {
                if (!project || !shareEmail.trim()) return;
                const emailCheck = emailSchema.safeParse(shareEmail.trim());
                if (!emailCheck.success) {
                  setShareEmailError(
                    emailCheck.error.issues[0]?.message ?? 'Please enter a valid email address.'
                  );
                  return;
                }
                setShareEmailError(null);
                setShareLoading(true);
                try {
                  // Resolve the target user and update sharing on the backend,
                  // so the browser never reads the users collection directly.
                  let targetUserId: string | undefined;
                  try {
                    const resp = await apiClient.post(`/projects/${project.id}/share`, {
                      email: shareEmail.trim().toLowerCase(),
                    });
                    targetUserId = resp.data?.userId;
                  } catch (err: any) {
                    // 400/403/404 carry a fixed, user-facing reason from the server
                    // (not in your organization, no organization, sharing with yourself).
                    const status = err?.response?.status;
                    const detail = err?.response?.data?.detail;
                    toast.error(
                      [400, 403, 404].includes(status) && typeof detail === 'string'
                        ? detail
                        : 'Failed to share project'
                    );
                    return;
                  }
                  if (!targetUserId) {
                    toast.error('Invalid user record');
                    return;
                  }
                  // The backend share call also emails the recipient.
                  toast.success('Project shared successfully');
                  setShareDialogOpen(false);
                  setShareEmail('');
                } catch (err) {
                  console.error('Share project error', err);
                  toast.error('Failed to share project');
                } finally {
                  setShareLoading(false);
                }
              }}
            >
              {shareLoading ? 'Sharing...' : 'Share'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SupportDialog
        open={supportDialogOpen}
        onOpenChange={setSupportDialogOpen}
        defaultMessage="Please help me with:"
      />
    </>
  );
});

export default MapTopBar; 