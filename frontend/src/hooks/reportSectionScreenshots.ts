export const STATE_OPPORTUNITY_ZONE_SCREENSHOT_KEY = "state-opportunity-zones";

export function shouldRefreshStateOpportunityZoneScreenshot(
  sectionId: string,
  screenshots: Record<string, string> | undefined,
): boolean {
  return (
    sectionId === "financial_incentives" &&
    !screenshots?.[STATE_OPPORTUNITY_ZONE_SCREENSHOT_KEY]
  );
}

export function mergeSectionScreenshots(
  existing: Record<string, string> | undefined,
  latest: Record<string, string> | undefined,
): Record<string, string> {
  return { ...(existing ?? {}), ...(latest ?? {}) };
}
