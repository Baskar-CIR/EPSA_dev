import { describe, expect, it } from "vitest";
import {
  mergeSectionScreenshots,
  shouldRefreshStateOpportunityZoneScreenshot,
} from "@/hooks/reportSectionScreenshots";

describe("report section screenshot refresh", () => {
  it("refreshes financial incentives when the state-zone image is missing", () => {
    expect(shouldRefreshStateOpportunityZoneScreenshot("financial_incentives", {})).toBe(true);
    expect(shouldRefreshStateOpportunityZoneScreenshot("financial_incentives", {
      "state-opportunity-zones": "signed-state-zone-image",
    })).toBe(false);
    expect(shouldRefreshStateOpportunityZoneScreenshot("zoning", {})).toBe(false);
  });

  it("merges freshly resolved tab images over cached manifest images", () => {
    expect(mergeSectionScreenshots(
      { "opportunity-zones": "cached-cdfi-image" },
      { "state-opportunity-zones": "fresh-state-image" },
    )).toEqual({
      "opportunity-zones": "cached-cdfi-image",
      "state-opportunity-zones": "fresh-state-image",
    });
  });
});
