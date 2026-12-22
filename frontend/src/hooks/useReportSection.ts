import { useState, useEffect, useRef } from 'react';
import { getCachedSection, setCachedSection } from '@/lib/reportSectionCache';
import type { ReportManifest } from './useReportManifest';

export interface SectionPayload {
  data: Record<string, unknown>;
  timing?: { time_taken: number; status: string; priority?: number };
}

interface UseReportSectionResult {
  section: SectionPayload | null;
  screenshotUrl: string | null;
  screenshots: Record<string, string>;
  isLoading: boolean;
  error: string | null;
  loadedSectionId: string | null;
}

/**
 * Fetches a single report section — either directly from GCS via signed URL (fast path)
 * or from the backend legacy endpoint (fallback for old reports).
 * Results are cached in IndexedDB for instant repeat access.
 *
 * If `preloadedSections` is provided (from useAllSections), data is available instantly
 * without any shimmer — no null state between section switches.
 */
export function useReportSection(
  jobId: string | null,
  sectionId: string | null,
  manifest: ReportManifest | null,
  preloadedSections?: Record<string, SectionPayload>,
): UseReportSectionResult {
  const [section, setSection] = useState<SectionPayload | null>(null);
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
  const [screenshots, setScreenshots] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedSectionId, setLoadedSectionId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fetchIdRef = useRef(0);
  // Keep a ref so the effect reads latest preloaded data without re-triggering
  const preloadedRef = useRef(preloadedSections);
  preloadedRef.current = preloadedSections;

  useEffect(() => {
    if (!jobId || !sectionId || !manifest) {
      setSection(null);
      setScreenshotUrl(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const fetchId = ++fetchIdRef.current;

    // If data is already available from preloaded sections, use it instantly (no shimmer)
    const preloaded = preloadedRef.current?.[sectionId];
    if (preloaded?.data) {
      setSection(preloaded);
      setLoadedSectionId(sectionId);
      setError(null);
    } else {
      setSection(null);
      setLoadedSectionId(null);
    }
    setScreenshotUrl(null);
    setScreenshots({});

    const load = async () => {
      if (!preloaded?.data) {
        setIsLoading(true);
      }
      setError(null);

      // Check IndexedDB cache first (for screenshots or if no preloaded data)
      try {
        const cached = await getCachedSection(jobId, sectionId);
        if (cached && fetchId === fetchIdRef.current && !controller.signal.aborted) {
          const payload = cached as { section: SectionPayload; screenshotUrl: string | null; screenshots?: Record<string, string>; cachedAt?: number };
          if (payload.section?.data && typeof payload.section.data === 'object') {
            const cacheAge = Date.now() - (payload.cachedAt || 0);
            const urlsExpired = cacheAge > 50 * 60 * 1000; // 50 min (signed URLs expire at 60 min)

            setSection(payload.section);
            setLoadedSectionId(sectionId);

            const fromManifest = manifest.section_screenshots?.[sectionId];
            if (!urlsExpired && (fromManifest || payload.screenshotUrl || payload.screenshots)) {
              setScreenshotUrl(fromManifest?.screenshot_url ?? payload.screenshotUrl ?? null);
              setScreenshots(fromManifest?.screenshots ?? payload.screenshots ?? {});
              setIsLoading(false);
              return;
            }
          }
        }
      } catch {
        // Cache miss — proceed to fetch
      }

      try {
        let sectionData: SectionPayload;
        const fromManifest = manifest.section_screenshots?.[sectionId];
        let ssUrl: string | null = fromManifest?.screenshot_url ?? manifest.screenshot_urls?.[sectionId] ?? null;
        let ssDict: Record<string, string> = fromManifest?.screenshots ?? {};

        const { api } = await import('@/lib/api');
        const { data } = await api.get(`/reports/jobs/${jobId}/sections/${sectionId}`, {
          signal: controller.signal,
        });
        const resp = data as { data: unknown; screenshot_url: string | null; screenshots?: Record<string, string> };

        if (resp.data && typeof resp.data === 'object' && 'data' in (resp.data as any) && 'timing' in (resp.data as any)) {
          sectionData = resp.data as SectionPayload;
        } else {
          sectionData = { data: resp.data as Record<string, unknown>, timing: { time_taken: 0, status: 'completed' } };
        }
        if (!fromManifest) {
          if (resp.screenshot_url) ssUrl = resp.screenshot_url;
          if (resp.screenshots && Object.keys(resp.screenshots).length > 0) ssDict = resp.screenshots;
        }

        if (fetchId !== fetchIdRef.current || controller.signal.aborted) return;

        setSection(sectionData);
        setScreenshotUrl(ssUrl);
        setScreenshots(ssDict);
        setLoadedSectionId(sectionId);

        setCachedSection(jobId, sectionId, { section: sectionData, screenshotUrl: ssUrl, screenshots: ssDict, cachedAt: Date.now() }).catch(() => {});
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        if (fetchId !== fetchIdRef.current) return;
        const msg = err?.response?.data?.detail ?? err?.message ?? 'Failed to load section';
        setError(typeof msg === 'string' ? msg : JSON.stringify(msg));
        if (!preloaded?.data) setSection(null);
      } finally {
        if (fetchId === fetchIdRef.current) {
          setIsLoading(false);
        }
      }
    };

    load();
    return () => {
      controller.abort();
    };
  }, [jobId, sectionId, manifest]);

  return { section, screenshotUrl, screenshots, isLoading, error, loadedSectionId };
}

/**
 * Prefetch a section into IndexedDB without rendering.
 * Designed to be called imperatively (not as a hook).
 */
export async function prefetchSection(
  jobId: string,
  sectionId: string,
  manifest: ReportManifest,
): Promise<void> {
  // Skip if already cached
  const cached = await getCachedSection(jobId, sectionId);
  if (cached) return;

  // Skip if section not in manifest
  if (!manifest.sections_available.includes(sectionId)) return;

  try {
    const { api } = await import('@/lib/api');
    const { data } = await api.get(`/reports/jobs/${jobId}/sections/${sectionId}`);
    const resp = data as { data: unknown; screenshot_url: string | null };

    let sectionData: SectionPayload;
    if (resp.data && typeof resp.data === 'object' && 'data' in (resp.data as any) && 'timing' in (resp.data as any)) {
      sectionData = resp.data as SectionPayload;
    } else {
      sectionData = { data: resp.data as Record<string, unknown>, timing: { time_taken: 0, status: 'completed' } };
    }

    const fromManifest = manifest.section_screenshots?.[sectionId];
    const ssUrl = fromManifest?.screenshot_url ?? resp.screenshot_url ?? manifest.screenshot_urls?.[sectionId] ?? null;
    const ssDict = fromManifest?.screenshots ?? {};
    await setCachedSection(jobId, sectionId, {
      section: sectionData,
      screenshotUrl: ssUrl,
      screenshots: ssDict,
      cachedAt: Date.now(),
    });
  } catch {
    // Non-critical — prefetch failures are silently ignored
  }
}
