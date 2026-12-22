import { useState, useEffect, useRef, useCallback } from 'react';
import { getCachedSection, setCachedSection } from '@/lib/reportSectionCache';
import type { ReportManifest } from './useReportManifest';
import type { SectionPayload } from './useReportSection';

export interface SectionEntry {
  section: SectionPayload;
  screenshotUrl: string | null;
  screenshots: Record<string, string>;
}

interface UseAllSectionsResult {
  allSections: Record<string, SectionEntry>;
  isLoadingAll: boolean;
  loadedCount: number;
  totalCount: number;
  isSectionReady: (sectionId: string) => boolean;
}

const SIGNED_URL_TTL_MS = 50 * 60 * 1000; // 50 min (signed URLs expire at 60)

/**
 * Chunked reports deliver every section screenshot, including the BESS
 * distribution tab, on the manifest. Fall back to the section response or
 * cache only when the manifest omitted that section.
 */
function resolveSectionScreenshots(
  manifest: ReportManifest,
  sectionId: string,
  fallbackUrl: string | null | undefined,
  fallbackScreenshots: Record<string, string> | undefined,
): { screenshotUrl: string | null; screenshots: Record<string, string> } {
  const fromManifest = manifest.section_screenshots?.[sectionId];
  if (fromManifest) {
    return {
      screenshotUrl: fromManifest.screenshot_url ?? null,
      screenshots: fromManifest.screenshots ?? {},
    };
  }
  return {
    screenshotUrl: fallbackUrl ?? null,
    screenshots: fallbackScreenshots ?? {},
  };
}

/**
 * Single source of truth for all report sections.
 * Fires ALL section requests in parallel via Promise.all — each one updates
 * state independently as it resolves (progressive rendering).
 * Only makes API calls when IndexedDB cache is expired or missing.
 */
export function useAllSections(
  jobId: string | null,
  manifest: ReportManifest | null,
): UseAllSectionsResult {
  const [allSections, setAllSections] = useState<Record<string, SectionEntry>>({});
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [loadedCount, setLoadedCount] = useState(0);
  const completedForRef = useRef<string | null>(null);
  const runningRef = useRef(false);

  useEffect(() => {
    if (!jobId || !manifest || manifest.legacy) return;
    if (completedForRef.current === jobId) return;
    if (runningRef.current) return;

    const sections = manifest.sections_available;
    if (!sections.length) return;

    runningRef.current = true;
    setIsLoadingAll(true);
    setLoadedCount(0);

    let cancelled = false;
    const accumulated: Record<string, SectionEntry> = {};
    let completed = 0;

    const updateState = () => {
      if (cancelled) return;
      completed++;
      setLoadedCount(completed);
      setAllSections({ ...accumulated });
    };

    const fetchOne = async (sectionId: string): Promise<void> => {
      if (cancelled) return;

      // Check IndexedDB cache — skip API call entirely if fresh
      try {
        const cached = await getCachedSection(jobId, sectionId);
        if (cached) {
          const payload = cached as {
            section: SectionPayload;
            screenshotUrl: string | null;
            screenshots?: Record<string, string>;
            cachedAt?: number;
          };
          if (payload.section?.data && typeof payload.section.data === 'object') {
            const cacheAge = Date.now() - (payload.cachedAt || 0);
            const urlsExpired = cacheAge > SIGNED_URL_TTL_MS;

            if (!urlsExpired) {
              const shots = resolveSectionScreenshots(
                manifest,
                sectionId,
                payload.screenshotUrl,
                payload.screenshots,
              );
              accumulated[sectionId] = {
                section: payload.section,
                screenshotUrl: shots.screenshotUrl,
                screenshots: shots.screenshots,
              };
              updateState();
              return;
            }
            // Data valid but cached URLs expired — show data and manifest screenshots
            // now. The section endpoint no longer returns signed screenshot URLs.
            const shots = resolveSectionScreenshots(manifest, sectionId, null, undefined);
            accumulated[sectionId] = {
              section: payload.section,
              screenshotUrl: shots.screenshotUrl,
              screenshots: shots.screenshots,
            };
            updateState();
          }
        }
      } catch { /* cache miss */ }

      if (cancelled) return;

      // Fetch from API
      try {
        const { api } = await import('@/lib/api');
        const { data } = await api.get(`/reports/jobs/${jobId}/sections/${sectionId}`);
        const resp = data as { data: unknown; screenshot_url: string | null; screenshots?: Record<string, string> };

        let sectionData: SectionPayload;
        if (resp.data && typeof resp.data === 'object' && 'data' in (resp.data as any) && 'timing' in (resp.data as any)) {
          sectionData = resp.data as SectionPayload;
        } else {
          sectionData = { data: resp.data as Record<string, unknown>, timing: { time_taken: 0, status: 'completed' } };
        }

        const shots = resolveSectionScreenshots(
          manifest,
          sectionId,
          resp.screenshot_url,
          resp.screenshots,
        );
        const ssUrl = shots.screenshotUrl;
        const ssDict = shots.screenshots;

        accumulated[sectionId] = { section: sectionData, screenshotUrl: ssUrl, screenshots: ssDict };
        if (!cancelled) updateState();

        setCachedSection(jobId, sectionId, {
          section: sectionData,
          screenshotUrl: ssUrl,
          screenshots: ssDict,
          cachedAt: Date.now(),
        }).catch(() => {});
      } catch {
        if (!accumulated[sectionId] && !cancelled) {
          updateState();
        }
      }
    };

    // Fire ALL requests in parallel — each resolves independently and updates state
    Promise.all(sections.map((sectionId) => fetchOne(sectionId))).then(() => {
      if (!cancelled) {
        setIsLoadingAll(false);
        completedForRef.current = jobId;
        runningRef.current = false;
      }
    });

    return () => {
      cancelled = true;
      runningRef.current = false;
    };
  }, [jobId, manifest]);

  const totalCount = manifest?.sections_available?.length ?? 0;

  const isSectionReady = useCallback(
    (sectionId: string) => !!allSections[sectionId]?.section?.data,
    [allSections],
  );

  return { allSections, isLoadingAll, loadedCount, totalCount, isSectionReady };
}
